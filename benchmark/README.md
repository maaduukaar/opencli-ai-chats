# Compare web chats

This runner measures **browser turns**, not raw model inference. It uses Python 3.11+ with the standard library. Run commands from the [repository root](../README.md).

## Three ways to run

```sh
# No browser, uploads or output files. Prints prompts and attachment paths.
python benchmark/run.py examples/benchmark.json

# No browser. Score synthetic fixtures and write a new report.
python benchmark/run.py examples/benchmark.json --replay examples/replay --out runs/demo

# Live: send one task to one service, only after inspecting the plan.
python benchmark/run.py examples/benchmark.json --target alice --case count --run
```

The [example matrix](../examples/benchmark.json) pairs two targets with two cases. The sample answers are **handwritten**, not model results. The schedule and names are fictional. The two JSON replies differ in key order but pass the same structural check.

## Define your own matrix

Save your private config as `my.local.json` and keep prompts and attachments in `.local/`. Paths in the config are relative to the config file, not the terminal. Use a separate configuration if a subset of providers needs different documents.

```json
{
  "targets": [
    { "id": "ds-reason", "site": "deepseek-ai", "model": "deepthink", "search": "off" },
    { "id": "qwen-current", "site": "qwen-ai" }
  ],
  "cases": [
    {
      "id": "train",
      "prompt": "Use the timetable. Return only the name of the train departing at 08:40.",
      "files": ["examples/schedule.md"],
      "expect": { "contains": ["Cedar"], "excludes": ["Willow", "Elm"] }
    }
  ]
}
```

- IDs must be unique within each list. Use 1–64 lowercase ASCII letters, digits, hyphens or underscores, starting with a letter or digit. Windows device names are reserved.
- Each target has a `site` and optionally `model`. Omission uses the current site setting. Additional options: `search` for DeepSeek (string `"on"` or `"off"`), `thinking` for Qwen, `reasoning` for Kimi. Use [supported modes](../README.md#choose-a-provider) and inspect actual availability with `models`.
- Each case needs **either** inline `prompt` **or** a UTF-8 `promptFile`. The optional `files` array is uploaded to **each** selected target in live mode. Review the printed plan before using untrusted configs. GigaChat accepts at most two files.
- `expect` is optional. `contains` and `excludes` are lists of case-sensitive substrings. `exact` ignores outer whitespace. `jsonEquals` requires the whole answer to be JSON (no code fences); object key order is immaterial. Each substring is a separate check. No model-generated code runs.

## Controls

| Option | Behavior |
| --- | --- |
| `--target ID` / `--case ID` | Repeat to select specific targets or cases. Otherwise all combinations run. |
| `--run` | Send to the selected providers. Cannot be used with replay. |
| `--replay DIR` | Read `DIR/TARGET/CASE.md` instead. Does not validate the live provider or measure its latency. |
| `--out DIR` | Must not exist. Default: a new UTC timestamp under `runs/`. |
| `--jobs 1` | Up to five sites in parallel. Modes on the same site stay serial. Start with one when focus matters. |
| `--cooldown 15` | Minimum seconds between cases on the same site. |
| `--timeout 900` | Seconds per command. The process guard allows 30 seconds for teardown. |
| `--max-continues 0` | Extra turns permitted for a truncated response, none by default. |
| `--profile ALIAS` | Select an OpenCLI Chrome profile. Never put cookies in the config. |

## Qwen comparisons

A Qwen target can set `"comparison": "manual"` (default), `"first"` or `"agent"`. For example: `{"id":"qwen-auto","site":"qwen-ai","comparison":"first"}`. A target setting overrides `OPENCLI_QWEN_COMPARISON`. Inspect the plan: automatic preferences submit feedback to Qwen. The selected policy and completed `decisions` appear in live result records. Selection can bias quality and latency measurements; use comparable settings and disclose them.

For unattended agent selection, [configure a trusted judge](../docs/commands.md#qwen-answer-selection) in the environment, not in the benchmark file. Without it, `agent` writes a private `TARGET/CASE/comparison.json` with both answers and the pair ID. This is a pending turn, not a scored answer: subsequent Qwen tasks stop, other sites continue. Resolve with `choose` and `read` in the same profile. Do not rerun the original prompt. Offline replay never runs a judge or votes.

## Read the results

- `events.jsonl` is flushed on start and completion of each case. The runner prints a local log link. A `STARTED` record without a final record does not mean the prompt was never sent.
- `summary.md` compares completed turns, literal checks and median response time. `results.json` contains per-case input hashes, requested and observed modes, status, timings, check results and available conversation URLs.
- `TARGET/CASE/reply.md` is the extracted text. Live runs also store `prompt.txt` there. Treat the **entire run folder as private**.
- `OK` means extraction completed, not that an answer is correct. Check failures are reported separately. Exit code 0 means all selected cases completed and all configured checks passed; 1 means incomplete results or a failed check; 2 indicates input/setup errors.
- Response time starts at submission and ends at the first stable final sample, including allowed continuations. Upload time is excluded. `elapsedSec` includes setup and extraction. A replay has no live response time. Compare providers with the same settings and review the raw answers before making qualitative claims.

A local OS lock prevents two live runners with the same profile alias from sharing persistent tabs. Do not use a second alias for the same profile during a run.

On a quota, queue, consent, comparison, verification or uncertain send, the runner skips remaining work for that site; other sites can continue. There is no automatic resend. Check the saved URL with `opencli SITE read --conv "URL" --out runs/recovered.md -f json`. Do not overwrite previous results; use a new output directory for an intentional new run.
