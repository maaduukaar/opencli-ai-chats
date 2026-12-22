"""Run a matrix of prompts against OpenCLI browser chats, or score saved Markdown offline."""

import argparse
from collections import defaultdict
from contextlib import contextmanager, nullcontext
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import statistics
import subprocess
import sys
import tempfile
import threading
import time

OPTIONS = {
    "alice-ai": {"model"},
    "deepseek-ai": {"model", "search"},
    "gigachat": {"model"},
    "kimi-ai": {"model", "reasoning"},
    "qwen-ai": {"model", "thinking", "comparison"},
}
CHAT_ROUTES = {
    "alice-ai": r"alice\.yandex\.ru/chats?",
    "deepseek-ai": r"chat\.deepseek\.com/a/chat/s",
    "gigachat": r"giga\.chat/sessions",
    "kimi-ai": r"(?:www\.)?kimi\.ai/chat",
    "qwen-ai": r"chat\.qwen\.ai/c",
}
BARRIERS = {"CAPTCHA_BLOCKED", "CONSENT_REQUIRED", "COMPARISON_REQUIRED",
            "COMPARISON_PENDING", "COMPARISON_UNCONFIRMED", "COMPARISON_CHANGED",
            "SUBMIT_UNCONFIRMED", "QUOTA_LIMIT", "QUEUE_EXCLUDED", "FOCUS_REQUIRED",
            "TIMEOUT", "OVERLOAD", "GENERATING", "CONNECTOR_ERROR", "EXTRACTION_ERROR"}


def require(condition, message):
    if not condition:
        raise ValueError(message)


def valid_text(value):
    return isinstance(value, str) and bool(value.strip())


def string_list(value):
    return isinstance(value, list) and all(map(valid_text, value))


def sha256(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def objects(data, name):
    rows = data.get(name)
    require(isinstance(rows, list) and rows, f"Expected a nonempty {name} array")
    seen = set()
    for row in rows:
        require(isinstance(row, dict), f"Invalid {name} entry")
        key = row.get("id")
        require(valid_text(key) and re.fullmatch(r"[a-z0-9][a-z0-9_-]{0,63}", key)
                and not re.fullmatch(r"con|prn|aux|nul|com\d|lpt\d", key), f"Invalid {name} id: {key}")
        require(key not in seen, f"Duplicate {name} id: {key}")
        seen.add(key)
    return rows


def load_config(path):
    data = json.loads(path.read_text(encoding="utf-8-sig"))
    require(isinstance(data, dict) and not data.keys() - {"targets", "cases"}, "Expected targets and cases")
    targets = objects(data, "targets")
    cases = objects(data, "cases")
    for target in targets:
        site = target.get("site")
        require(valid_text(site) and site in OPTIONS, f"Unsupported site: {site}")
        require(not target.keys() - {"id", "site"} - OPTIONS[site], f"Unsupported option for {site}")
        for key in target.keys() & OPTIONS[site]:
            require(valid_text(target[key]) and not target[key].startswith("-"), f"Invalid {key}")
        if site == "qwen-ai":
            target.setdefault("comparison", os.environ.get("OPENCLI_QWEN_COMPARISON", "manual"))
            require(target["comparison"] in ("manual", "first", "agent"), "Invalid Qwen comparison mode")
        require(target.get("search", "off") in ("on", "off"), "search must be on or off")
    for case in cases:
        require(not case.keys() - {"id", "prompt", "promptFile", "files", "expect"}, "Unknown case field")
        require(("prompt" in case) != ("promptFile" in case), "Choose one of prompt or promptFile")
        if "promptFile" in case:
            require(valid_text(case["promptFile"]), "Invalid promptFile")
            case["prompt"] = (path.parent / case["promptFile"]).read_text(encoding="utf-8-sig")
        require(valid_text(case["prompt"]), "Empty prompt")
        case["prompt"] = case["prompt"].strip()
        files = case.get("files", [])
        require(string_list(files), "files must be an array of paths")
        case["files"] = [(path.parent / f).resolve(strict=True) for f in files]
        require(all(f.is_file() for f in case["files"]), "Only regular files can be attached")
        require(len(set(case["files"])) == len(files), "Duplicate attachment")
        checks = case.get("expect", {})
        require(isinstance(checks, dict) and not checks.keys() - {"contains", "excludes", "exact", "jsonEquals"},
                "Unsupported expect field")
        for key in ("contains", "excludes"):
            require(string_list(checks.get(key, [])), f"{key} must be an array of strings")
        if "exact" in checks:
            require(valid_text(checks["exact"]), "Invalid exact text")
    return targets, cases


def evaluate(text, checks):
    """Score literal constraints only. No execution of generated content."""
    results = {}
    for field in ("contains", "excludes"):
        for i, needle in enumerate(checks.get(field, []), 1):
            results[f"{field}:{i}"] = (needle in text) == (field == "contains")
    if "exact" in checks:
        results["exact"] = text.strip() == checks["exact"].strip()
    if "jsonEquals" in checks:
        try:
            actual = json.loads(text)
            results["jsonEquals"] = json.dumps(actual, sort_keys=True) == json.dumps(checks["jsonEquals"], sort_keys=True)
        except (ValueError, RecursionError):
            results["jsonEquals"] = False
    return results


@contextmanager
def profile_lock(profile):
    """Do not let two live matrices operate on the same persistent browser tabs."""
    key = hashlib.sha256((profile or "default").encode()).hexdigest()[:20]
    path = Path(tempfile.gettempdir()) / f"opencli-chats-{key}.lock"
    with path.open("a+b") as stream:
        if not stream.tell():
            stream.write(b"0")
            stream.flush()
        stream.seek(0)
        try:
            if sys.platform == "win32":
                import msvcrt
                msvcrt.locking(stream.fileno(), msvcrt.LK_NBLCK, 1)
            else:
                import fcntl
                fcntl.flock(stream.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError as exc:
            raise ValueError("Another live benchmark may be using this profile") from exc
        yield  # Closing the file also releases the OS lock after an interruption.


def executable():
    shim = shutil.which("opencli")
    if not shim:
        raise ValueError("Install @jackwener/opencli and put opencli on PATH")
    if sys.platform != "win32" or shim.lower().endswith(".exe"):
        return [shim]
    # Avoid cmd.exe parsing user-supplied filenames and options.
    package = Path(shim).parent / "node_modules/@jackwener/opencli"
    entry = json.loads((package / "package.json").read_text(encoding="utf-8"))["bin"]["opencli"]
    return ["node", str(package / entry)]


def conversation(site, value):
    match = re.search(r"https://" + CHAT_ROUTES[site] + r"/[\w-]+(?=[/?#\s]|$)", str(value))
    return match.group() if match else None


def invoke(command, seconds):
    try:
        result = subprocess.run(command, capture_output=True, encoding="utf-8", errors="replace",
                                timeout=seconds + 30, check=False)
    except subprocess.TimeoutExpired:
        return {"status": "TIMEOUT"}
    try:
        payload = json.loads(result.stdout or result.stderr)
        rows = payload.get("data") if isinstance(payload, dict) else payload
        if (result.returncode == 0 and isinstance(rows, list) and len(rows) == 1
                and isinstance(rows[0], dict) and rows[0].get("status") in ("OK", "INCOMPLETE", "COMPARISON_PENDING")):
            return rows[0]
        message = payload.get("error", {}).get("message", "") if isinstance(payload, dict) else ""
    except (ValueError, AttributeError):
        message = ""
    # Keep raw CLI/DOM error text, credentials and prompt snippets out of reports.
    message = message or result.stderr or result.stdout
    match = re.search(r"\[([A-Z_]{3,40})\]", message)
    return {"status": match[1] if match else "CONNECTOR_ERROR", "url": message}


def request(cli, args, target, case, folder):
    prefix = [*cli]
    if args.profile:
        prefix.extend(["--profile", args.profile])
    command = [*prefix, target["site"], "ask", "--new", "true", "--prompt-file", str(folder / "prompt.txt"),
               "--timeout", str(args.timeout), "-f", "json"]
    for key in sorted(target.keys() & OPTIONS[target["site"]]):
        command.extend(["--" + key, target[key]])
    if case["files"]:
        command.extend(["--files", json.dumps([str(f) for f in case["files"]], ensure_ascii=False)])
    if args.max_continues:
        command.extend(["--auto-continue", "true", "--max-continues", str(args.max_continues)])
    return invoke(command, args.timeout)


def summarize(rows, out):
    source = "Offline replay — not a live measurement" if rows[0]["source"] == "replay" else "Browser sessions"
    lines = ["# Chat benchmark", "", source, "", "Checks are literal constraints, not a general quality score.", "",
             "| Target | OK / total | Checks passed / run | Median response (s) |",
             "|---|---:|---:|---:|"]
    for name in sorted({row["target"] for row in rows}):
        group = [r for r in rows if r["target"] == name]
        ok = [r for r in group if r["status"] == "OK"]
        checks = [v for r in group for v in r.get("checks", {}).values()]
        times = [r["responseTimeSec"] for r in ok if isinstance(r.get("responseTimeSec"), (int, float))]
        median = statistics.median(times) if times else "—"
        score = f"{sum(checks)}/{len(checks)}" if checks else "—"
        lines.append(f"| {name} | {len(ok)}/{len(group)} | {score} | {median} |")
    lines += ["", "| Target | Case | Status | Failed checks | Reply |", "|---|---|---|---|---|"]
    for row in sorted(rows, key=lambda r: (r["target"], r["case"])):
        failed = ", ".join(k for k, v in row.get("checks", {}).items() if not v) or "—"
        link = f"[Markdown]({row['file']})" if "file" in row else "—"
        lines.append(f"| {row['target']} | {row['case']} | {row['status']} | {failed} | {link} |")
    (out / "summary.md").write_text("\n".join(lines) + "\n", encoding="utf-8")
    (out / "results.json").write_text(json.dumps(rows, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def run_matrix(args, targets, cases, cli):
    out = args.out.resolve()
    # Never replay an uncertain write or overwrite a previous run, even after a crash.
    out.mkdir(mode=0o700, parents=True, exist_ok=False)
    log = out / "events.jsonl"
    groups = defaultdict(list)
    for target in targets:
        groups[target["site"]].append(target)
    rows = []
    lock = threading.Lock()
    with log.open("x", encoding="utf-8") as stream:
        print("Log:", log.as_uri(), flush=True)

        def emit(row):
            with lock:
                record = {"time": datetime.now(timezone.utc).isoformat(), **row}
                print(json.dumps(record, ensure_ascii=False), file=stream, flush=True)
                print(row["target"], row["case"], row["status"], flush=True)
                if row["status"] != "STARTED":
                    rows.append(row)

        def run_site(group):
            blocked = None
            for target in group:
                for case in cases:
                    site, name, key = target["site"], target["id"], case["id"]
                    row = {"target": name, "case": key, "site": site, "requested": target,
                           "source": "replay" if args.replay else "browser"}
                    if blocked:
                        emit({**row, "status": "SKIPPED", "reason": blocked})
                        continue
                    folder = out / name / key
                    folder.mkdir(parents=True)
                    start = time.monotonic()
                    try:
                        prompt = case["prompt"].encode()
                        row.update(promptSha256=hashlib.sha256(prompt).hexdigest(),
                                   fileSha256=[sha256(f) for f in case["files"]])
                        emit({**row, "status": "STARTED"})
                        if args.replay:
                            reply = {"status": "OK", "text": (args.replay / name / (key + ".md")).read_text(encoding="utf-8")}
                        else:
                            (folder / "prompt.txt").write_bytes(prompt)
                            reply = request(cli, args, target, case, folder)
                        text = reply.get("text") or ""
                        row.update(status=reply["status"], url=conversation(site, reply.get("url")),
                                   observed={k: reply[k] for k in ("model", "mode", "thinking", "reasoning", "search") if k in reply},
                                   responseTimeSec=reply.get("responseTimeSec"), continueCount=reply.get("continueCount", 0),
                                   submittedAt=reply.get("submittedAt"), completedAt=reply.get("completedAt"))
                        if site == "qwen-ai" and not args.replay:
                            row["decisions"] = reply.get("decisions", [])
                            if row["status"] == "COMPARISON_PENDING":
                                # Keep candidate text out of the streaming log and public summary.
                                private = {k: reply[k] for k in ("pair", "question", "answers", "partialText") if k in reply}
                                (folder / "comparison.json").write_text(json.dumps(private, ensure_ascii=False, indent=2), encoding="utf-8")
                        if row["status"] == "OK" and not text.strip():
                            row["status"] = "EXTRACTION_ERROR"
                        if row["status"] == "OK" and not args.replay and reply.get("filesCount") != len(case["files"]):
                            row["status"] = "UPLOAD_ERROR"
                        if text:
                            file = folder / "reply.md"
                            file.write_bytes(text.encode())
                            row.update(file=file.relative_to(out).as_posix(), chars=len(text), responseSha256=sha256(file))
                        if row["status"] == "OK":
                            row["checks"] = evaluate(text, case.get("expect", {}))
                    except (OSError, ValueError, TypeError) as exc:
                        row.update(status="LOCAL_ERROR", reason=type(exc).__name__)
                    row["elapsedSec"] = round(time.monotonic() - start, 3)
                    emit(row)
                    if not args.replay and row["status"] in BARRIERS:
                        blocked = row["status"]
                    elif not args.replay and args.cooldown and (target is not group[-1] or case is not cases[-1]):
                        time.sleep(args.cooldown)

        with ThreadPoolExecutor(max_workers=args.jobs) as pool:
            list(pool.map(run_site, groups.values()))
    summarize(rows, out)
    print("Report:", (out / "summary.md").as_uri())
    return int(any(r["status"] != "OK" or not all(r.get("checks", {}).values()) for r in rows))


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("config", type=Path)
    action = parser.add_mutually_exclusive_group()
    action.add_argument("--run", action="store_true", help="Send prompts and files to the selected providers")
    action.add_argument("--replay", type=Path, help="Score local TARGET/CASE.md files instead of sending")
    parser.add_argument("--out", type=Path, help="New run directory (default: runs/<UTC timestamp>)")
    parser.add_argument("--target", action="append", help="Select target ID; repeatable")
    parser.add_argument("--case", action="append", help="Select case ID; repeatable")
    parser.add_argument("--jobs", type=int, choices=range(1, 6), default=1, help="Parallel sites, one turn per site")
    parser.add_argument("--timeout", type=int, default=900, help="OpenCLI budget per turn in seconds")
    parser.add_argument("--cooldown", type=int, default=15, help="Seconds between turns on the same site")
    parser.add_argument("--max-continues", type=int, default=0, help="Maximum extra turns per prompt (default: none)")
    parser.add_argument("--profile", help="OpenCLI browser profile alias")
    args = parser.parse_args(argv)
    try:
        require(args.timeout > 0 and args.cooldown >= 0 and args.max_continues >= 0, "Invalid timing or continuation limit")
        targets, cases = load_config(args.config.resolve())
        for selected, group in ((args.target, targets), (args.case, cases)):
            if selected:
                require(set(selected) <= {r["id"] for r in group}, "Unknown target or case")
                group[:] = [r for r in group if r["id"] in selected]
        if any(t["site"] == "gigachat" for t in targets):
            require(all(len(c["files"]) <= 2 for c in cases), "GigaChat accepts at most two files")
        if args.profile:
            require(not args.profile.startswith("-") and args.profile.strip(), "Invalid profile alias")
        if not args.out:
            args.out = Path("runs") / datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S.%fZ")
        print(f"{len(targets) * len(cases)} turns; at most {args.max_continues} extra turn(s) per case.")
        for target in targets:
            print("Target:", json.dumps(target, ensure_ascii=False))
        for case in cases:
            print("Case:", case["id"], "files:", [str(f) for f in case["files"]])
            if not args.run and not args.replay:
                print(case["prompt"])
        if not args.run and not args.replay:
            print("Preview only. No browser, uploads, or output files. Use --run for live requests.")
            return 0
        with profile_lock(args.profile) if args.run else nullcontext():
            return run_matrix(args, targets, cases, executable() if args.run else None)
    except (OSError, ValueError) as exc:
        parser.error(str(exc))


if __name__ == "__main__":
    sys.exit(main())
