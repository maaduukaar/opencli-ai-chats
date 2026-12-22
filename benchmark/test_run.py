import contextlib
import io
import json
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch

import run

EXAMPLES = Path(__file__).resolve().parents[1] / "examples"
CONFIG = str(EXAMPLES / "benchmark.json")


class BenchmarkTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.out = self.root / "run"
        self.log = io.StringIO()

    def call(self, *args, config=CONFIG):
        with contextlib.redirect_stdout(self.log), contextlib.redirect_stderr(self.log):
            return run.main([config, "--out", str(self.out), *args])

    def results(self):
        return json.loads((self.out / "results.json").read_text(encoding="utf-8"))

    def test_concurrent_matrices_cannot_share_profile(self):
        with patch.object(run.tempfile, "gettempdir", return_value=str(self.root)):
            with run.profile_lock("a"):
                with self.assertRaises(ValueError), run.profile_lock("a"):
                    self.fail("same profile lock unexpectedly acquired")
                with run.profile_lock("b"):
                    pass
            with run.profile_lock("a"):
                pass

    def test_preview_is_local_and_inert(self):
        with patch.object(run, "executable", side_effect=AssertionError):
            self.assertEqual(self.call(), 0)
        self.assertFalse(self.out.exists())
        self.assertIn("schedule.md", self.log.getvalue())
        self.assertIn("Pine", self.log.getvalue())

    def test_local_replay_and_overwrite_protection(self):
        with patch.object(run, "executable", side_effect=AssertionError):
            self.assertEqual(self.call("--replay", str(EXAMPLES / "replay"), "--jobs", "2"), 0)
            rows = self.results()
            self.assertEqual(len(rows), 4)
            for row in rows:
                self.assertEqual(row["status"], "OK")
                self.assertEqual(row["source"], "replay")
                self.assertIsNone(row["responseTimeSec"])
                self.assertTrue(all(row["checks"].values()))
                self.assertTrue((self.out / row["file"]).is_file())
            with self.assertRaises(SystemExit):
                self.call("--replay", str(EXAMPLES / "replay"))
            self.assertEqual(rows, self.results())

    def test_missing_or_mismatched_reply_is_not_a_pass(self):
        folder = self.root / "replay" / "giga"
        folder.mkdir(parents=True)
        (folder / "count.md").write_text("48", encoding="utf-8")
        self.assertEqual(self.call("--replay", str(folder.parent), "--target", "giga"), 1)
        count, missing = self.results()
        self.assertFalse(count["checks"]["exact"])
        self.assertEqual(missing["status"], "LOCAL_ERROR")

    def test_rejects_unknown_sites_unsafe_ids_unknown_controls_and_duplicate_targets(self):
        data = json.loads(Path(CONFIG).read_text(encoding="utf-8"))
        for target in [{"id": "../x"}, {"id": "con"}, {"site": "bad"}, {"site": []},
                       {"id": "giga"}, {"thinking": "fast"}, {"model": "--out"}]:
            cfg = self.root / "invalid.json"
            cfg.write_text(json.dumps({**data, "targets": [data["targets"][0] | target, data["targets"][1]]}))
            with self.assertRaises(ValueError):
                run.load_config(cfg)

    def test_uncertain_send_is_not_repeated_and_other_sites_still_run(self):
        def fake(cmd, timeout):
            self.assertEqual(timeout, 900)
            if "alice-ai" in cmd:
                return {"status": "SUBMIT_UNCONFIRMED", "url": "https://alice.yandex.ru/chat/a1?secret=value"}
            return {"status": "OK", "text": "47" if "--files" not in cmd else '{"train":"Cedar","departure":"08:40"}',
                    "filesCount": int("--files" in cmd), "responseTimeSec": 2}
        with patch.object(run, "executable", return_value=["opencli"]), patch.object(run, "invoke", side_effect=fake) as invoke:
            self.assertEqual(self.call("--run", "--cooldown", "0"), 1)
        self.assertEqual(invoke.call_count, 3)
        self.assertEqual([r["status"] for r in self.results()], ["SUBMIT_UNCONFIRMED", "SKIPPED", "OK", "OK"])
        log = (self.out / "events.jsonl").read_text(encoding="utf-8")
        self.assertIn("https://alice.yandex.ru/chat/a1", log)
        self.assertNotIn("secret", log)
        self.assertNotIn("Pine", log)

    def test_live_request_uses_argument_array_and_no_shell_or_prompt_on_command_line(self):
        with patch.object(run, "executable", return_value=["node", "opencli.js"]), \
             patch.object(run.subprocess, "run") as call:
            call.return_value = subprocess.CompletedProcess([], 0, json.dumps({"ok": True, "data": [
                {"status": "OK", "text": '{"train":"Cedar","departure":"08:40"}', "filesCount": 1}
            ]}), "")
            self.assertEqual(self.call("--run", "--target", "giga", "--case", "schedule", "--max-continues", "1"), 0)
            cmd = call.call_args.args[0]
            self.assertFalse(call.call_args.kwargs.get("shell"))
            self.assertEqual(cmd[:4], ["node", "opencli.js", "gigachat", "ask"])
            self.assertEqual(json.loads(cmd[cmd.index("--files") + 1]), [str(EXAMPLES / "schedule.md")])
            self.assertNotIn("Pine", " ".join(cmd))
            self.assertIn("--auto-continue", cmd)
            self.assertIn("Pine", Path(cmd[cmd.index("--prompt-file") + 1]).read_text(encoding="utf-8"))

    def test_comparison_target_overrides_environment_and_invalid_modes_are_rejected(self):
        cfg = self.root / "qwen.json"
        target = {"id": "web", "site": "qwen-ai"}
        with patch.dict(run.os.environ, {"OPENCLI_QWEN_COMPARISON": "first"}):
            for mode in (None, "manual", "agent", "invalid"):
                if mode:
                    target["comparison"] = mode
                cfg.write_text(json.dumps({"targets": [target], "cases": [{"id": "x", "prompt": "hi"}]}))
                if mode == "invalid":
                    with self.assertRaises(ValueError):
                        run.load_config(cfg)
                else:
                    self.assertEqual(run.load_config(cfg)[0][0]["comparison"], mode or "first")

    def test_agent_handoff_is_private_unscored_and_blocks_only_qwen(self):
        cfg = self.root / "qwen.json"
        cfg.write_text(json.dumps({
            "targets": [{"id": "web", "site": "qwen-ai", "comparison": "agent"},
                        {"id": "other", "site": "alice-ai"}],
            "cases": [{"id": "x", "prompt": "hi"}, {"id": "y", "prompt": "next"}]
        }))
        pending = {"status": "COMPARISON_PENDING", "answers": ["private one", "private two"], "pair": "a" * 64}
        with patch.object(run, "executable", return_value=["opencli"]), patch.object(run.subprocess, "run") as call:
            call.side_effect = [subprocess.CompletedProcess([], 0, json.dumps({"data": [row]}), "")
                                for row in [pending, *[{"status": "OK", "text": "hello", "filesCount": 0}] * 2]]
            self.assertEqual(self.call("--run", "--cooldown", "0", config=str(cfg)), 1)
            cmd = call.call_args_list[0].args[0]
            self.assertEqual(cmd[cmd.index("--comparison") + 1], "agent")
            self.assertEqual(call.call_count, 3)
        self.assertEqual([r["status"] for r in self.results()], ["COMPARISON_PENDING", "SKIPPED", "OK", "OK"])
        self.assertNotIn("checks", self.results()[0])
        self.assertEqual(json.loads((self.out / "web/x/comparison.json").read_text())["answers"], pending["answers"])
        for name in ["events.jsonl", "summary.md", "results.json"]:
            self.assertNotIn("private one", (self.out / name).read_text(encoding="utf-8"))

    def test_status_is_distinct_from_literal_quality_checks(self):
        self.assertEqual(run.evaluate("aBc", {"contains": ["aB"], "excludes": ["c"]}),
                         {"contains:1": True, "excludes:1": False})
        self.assertFalse(run.evaluate("true", {"jsonEquals": 1})["jsonEquals"])
        self.assertFalse(run.evaluate("```json\n{}\n```", {"jsonEquals": {}})["jsonEquals"])

    def test_process_timeout_and_nonzero_cli_exit(self):
        with patch.object(run.subprocess, "run", side_effect=subprocess.TimeoutExpired("opencli", 5)):
            self.assertEqual(run.invoke([], 1)["status"], "TIMEOUT")
        with patch.object(run.subprocess, "run", return_value=subprocess.CompletedProcess([], 1, "",
                '{"ok":false,"error":{"message":"[CONSENT_REQUIRED] file agreement"}}')):
            self.assertEqual(run.invoke([], 1)["status"], "CONSENT_REQUIRED")


if __name__ == "__main__":
    unittest.main()
