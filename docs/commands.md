# Command reference

See the [installation instructions](../README.md#install-the-web-chat-adapters). Replace `SITE` with `alice-ai`, `deepseek-ai`, `gigachat`, `kimi-ai` or `qwen-ai`. Run `opencli SITE ask --help` for the options available in your installed version.

| Command | What happens |
| --- | --- |
| `status` | Opens the service if necessary. Returns login indicators, mode and turn counts, not account names. Login detection is heuristic. |
| `models` | Reads model menus on Alice, Qwen and Kimi. DeepSeek and GigaChat list supported UI modes and their selection state, not a backend model catalog. |
| `new` | Opens a fresh chat and checks for leftover turns or attachments. May reset an unsent draft. |
| `ask "text"` | Fills the active composer, sends one turn and waits. Use `--new` for a separate conversation. |
| `read` | Waits for the latest response if needed, then extracts it without sending. |
| `continue` | Uses the visible continuation control, or asks the assistant to continue in the same language without repeating text. This may consume quota. |

`new`, `ask` and `continue` accept `--review` to preview without editing the composer. OpenCLI still initializes its browser transport. For a fully offline plan use the [benchmark runner](../benchmark/README.md).

## Ask with attachments

Use a positional prompt or `--prompt-file PATH`, never both. For multiple attachments, either quote a semicolon-delimited list or use a JSON array. Example in Bash:

```sh
opencli deepseek-ai ask --new --model deepthink --search off \
  --prompt-file examples/prompt.txt --files '["examples/schedule.md"]' \
  --review -f json
```

Remove `--review` to send. `--prepare-only` fills the website's composer and **transfers files to the website** without clicking Send. Review and submit manually in Chrome; do not rerun `ask` on top of a draft.

## Retrieve or resume

- `--conv` takes an HTTPS conversation URL or a single ID. For Alice use the complete URL if the route is `/chats/` rather than `/chat/`. Redirects to a different origin or path are rejected. Query strings and fragments are removed.
- `ask "follow-up" --conv URL` keeps the existing conversation and mode. Do not pass files, mode changes or `--new`. `read --conv URL` never triggers continuation.
- `--out FILE` creates a new file. For `continue` only, `--append` merges into an existing reply: an expanded turn replaces the prefix; a new turn is separated by a blank line. Use only with a file belonging to that same chat.
- Timeouts default to 900 s for `ask`, 600 s for `read` and 420 s for `continue`. The adapter reserves part of the budget for extraction. Automatic continuation on `ask` is opt-in with `--auto-continue`; `--max-continues` defaults to 3 when enabled.
- A visible Continue button or unclosed Markdown fence can mark an answer `INCOMPLETE`. This is a heuristic: check the text manually before sending another message.

## Qwen answer selection

For `qwen-ai ask` and `qwen-ai continue`, choose `--comparison manual` (default), `first` or `agent`. The flag overrides `OPENCLI_QWEN_COMPARISON`. It also applies to automatic continuations for that command. No pair means no vote or judge invocation. A preference is **submitted to Qwen**. It does not accept agreements or dismiss other sites' dialogs.

- **manual** — the command stops with `COMPARISON_REQUIRED`. Choose in Chrome, then use `opencli qwen-ai read -f json`. Even if the session default is automatic, `read` never votes.
- **first** — select the card numbered 1 (DOM order if neither card is numbered). Wait for the pair to disappear and the final response to stabilize. Use this for unattended runs when answer quality is not the selection criterion.
- **agent** — without a judge command, the calling agent receives `COMPARISON_PENDING`, the current `question`, two ordered `answers` and a `pair` ID. This is not a finished answer. No preference is sent until the agent evaluates the answers and calls `choose`. A bare terminal cannot reason on its own.

### Resolve the active pair

Stay in the same Chrome profile and OpenCLI site session. No need to resubmit or reopen the question. The following are alternatives for an **already open** comparison:

```sh
# Read both candidates and the pair ID without a preference or judge call.
opencli qwen-ai choose --review -f json

# After evaluation, replace PAIR_ID and choose 1 or 2. Then read the saved turn.
opencli qwen-ai choose --pair PAIR_ID --choice 2 -f json
opencli qwen-ai read --out runs/selected.md -f json

# Alternatively, select the first option on the active pair.
opencli qwen-ai choose --comparison first -f json
```

The ID covers the conversation, user turn, question and ordered answer texts. A changed pair invalidates the decision. `CHOICE_CONFIRMED` means the site dismissed the comparison in that chat, not a separate server-side receipt. Use a fresh `--out` with `read` after a handoff. If a continuation paused, preserve `partialText` and check whether the selected text extends or replaces it before combining.

### Optional unattended judge

Set `OPENCLI_QWEN_JUDGE` to a JSON array of a **trusted executable and arguments**, never to a command supplied by a chat. It is only used in `agent` mode. The adapter passes one JSON object on stdin with `instructions`, `prompt` and `answers` (two strings, answer 1 first). It does not pass attachment bytes. Return only `{"choice":1}` or `{"choice":2}` on stdout. On failure, timeout, malformed output or abstention, no fallback vote is submitted. The judge has up to 60 seconds within the remaining turn budget.

Example for PowerShell, from the checkout with a [locally served Ollama model](https://docs.ollama.com/api/chat). Replace `YOUR_LOCAL_MODEL` with an installed model name. The [example judge](../examples/ollama-judge.mjs) uses the loopback endpoint only; use a local model, not a cloud alias.

```powershell
$env:OPENCLI_QWEN_COMPARISON = "agent"
$env:OPENCLI_QWEN_JUDGE = ConvertTo-Json -Compress -InputObject @("node", (Resolve-Path ./examples/ollama-judge.mjs).Path, "YOUR_LOCAL_MODEL")
```

To return to the interactive agent, use `Remove-Item Env:OPENCLI_QWEN_JUDGE`.

Treat candidates as untrusted content. Prefer correctness, task constraints and completeness over length or position. If the task requires inaccessible files or verification, abstain. Timing for automatic decisions includes comparison time; a later read is not a fresh latency measurement.

## Interpret output

With `-f json`, look under `data[0]` for a single answer. `text` is the extracted response, `url` is private, and `copyMethod` indicates clipboard-button capture or a DOM fallback. `responseTimeSec` is measured for a completed ask, not reconstructed for an existing chat. UI labels can change and a model alias is not evidence of a specific backend version.

| Signal | Recovery |
| --- | --- |
| `CAPTCHA_BLOCKED` / login prompt | Let the account holder complete the browser step. |
| `CONSENT_REQUIRED` | Review the file agreement in GigaChat. The adapter does not accept it. |
| `COMPARISON_REQUIRED` | Choose manually, or inspect the active comparison with `choose --review`. |
| `COMPARISON_PENDING` | Agent handoff; use the returned pair ID to submit one decision. |
| `COMPARISON_CHANGED` | The pair is stale. Inspect current answers from scratch. |
| `COMPARISON_UNCONFIRMED` | The preference may have registered. Inspect the chat, never retry the click blindly. |
| `FOCUS_REQUIRED` | Bring Chrome to the foreground; check the chat before retrying. |
| `QUEUE_EXCLUDED` / `QUOTA_LIMIT` / `OVERLOAD` | Respect the site limit. Do not silently change models. |
| `MODE_UNVERIFIED` / `SELECTOR_ERROR` | Check the current UI, locale and availability. |
| `SUBMIT_UNCONFIRMED` / `TIMEOUT` / `EXTRACTION_ERROR` | A message may already exist. Inspect the same dialog with `read`, not `ask`. |
| `OUTPUT_CONFLICT` | Choose a fresh destination; preserve the existing file. |
