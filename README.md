# OpenCLI AI Chats

[English](README.md) · [Русский](README.ru.md) · [简体中文](README.zh-CN.md)

Send a prompt and files to **Alice, DeepSeek, GigaChat, Kimi or Qwen** from a terminal. Save the final reply as Markdown, return to an interrupted chat, or compare several web interfaces using the same inputs.

The five plugins use [OpenCLI](https://github.com/jackwener/OpenCLI) and a Chrome session you control. No provider API keys are required. This is an independent project, not an official integration. Each service's terms, account requirements, quotas and prices still apply.

```sh
# Preview the request without uploading the file or sending a message.
opencli qwen-ai ask --new --prompt-file examples/prompt.txt --files "examples/schedule.md" --review -f json
```

## Try it without a browser

From a checkout, run the two prompts against **synthetic fixtures**. The first command only prints the plan; the second scores four saved replies. Python 3.11+ is the only dependency for these offline commands.

```sh
python benchmark/run.py examples/benchmark.json
python benchmark/run.py examples/benchmark.json --replay examples/replay
```

The [benchmark](benchmark/README.md) writes a Markdown comparison, JSON results, replies and a streaming event log into a new folder under `runs/`. Replay does not contact providers or claim to measure live latency.

## Install the web chat plugins

1. Use Node.js 22+ and [OpenCLI 2.1.0 or newer with Browser Bridge](https://github.com/jackwener/OpenCLI#readme). Install the Chrome extension, then run `opencli doctor`.
2. Install the bundle from the **absolute path** of this checkout. Keep the checkout: a local plugin is linked, not copied.
3. Sign in manually at the sites you intend to use. Prefer a dedicated browser profile with no unsaved drafts.

```sh
npm install -g @jackwener/opencli
# From the repository root in Bash or zsh:
opencli plugin install "$PWD"
opencli list --site qwen-ai -f json
```

PowerShell: `opencli plugin install $PWD.Path`. To install only one adapter from a checkout, pass its absolute directory instead, for example `opencli plugin install "$PWD/plugins/alice-ai"`. Keep the sibling `plugins/_shared` directory.

For a published GitHub fork, replace `OWNER` with its account name and choose **one** installation style:

```sh
opencli plugin install github:OWNER/opencli-ai-chats
# Or only one provider:
opencli plugin install github:OWNER/opencli-ai-chats/gigachat
```

Local root installs appear as `opencli-ai-chats`; Git monorepo installs appear as individual sites. Avoid installing both or keeping user adapters with the same site names. See [OpenCLI plugin management](https://github.com/jackwener/OpenCLI/blob/main/docs/guide/plugins.md).

## Choose a provider

| Site command | Web interface | Model and mode controls |
| --- | --- | --- |
| `alice-ai` | [Yandex Alice](https://alice.yandex.ru/) | `--model auto` or `expert` |
| `deepseek-ai` | [DeepSeek](https://chat.deepseek.com/) | `--model standard` or `deepthink`; optional `--search on` or `off` |
| `gigachat` | [GigaChat](https://giga.chat/) | `--model fast` or `reasoning`; two attachments maximum |
| `kimi-ai` | [Kimi](https://www.kimi.ai/) | Exact model label; `--reasoning` verifies the displayed level |
| `qwen-ai` | [Qwen International](https://chat.qwen.ai/) | Exact model and `--thinking` labels |

These are UI controls, not guarantees about underlying model versions. Alice and DeepSeek need foreground focus to send. Some controls are localized, notably the Russian mode labels. Kimi and Qwen target the domains above, not OpenCLI's built-in `kimi.com` and `qianwen.com` adapters.

## Ask, read, continue

Every plugin provides `status`, `models`, `new`, `ask`, `read` and `continue`. JSON is best for agents. To choose a profile, place `--profile ALIAS` immediately after `opencli`.

```sh
opencli gigachat status -f json
opencli gigachat models -f json

# Live request: the prompt and file leave your machine.
opencli gigachat ask --new --model fast --prompt-file examples/prompt.txt --files "examples/schedule.md" --out runs/answer.md -f json

# Replace CHAT_URL with the returned conversation URL. Reading never sends.
opencli gigachat read --conv "CHAT_URL" --out runs/recovered.md -f json
```

- `--review` previews a write without uploading or submitting. OpenCLI may still open a browser session. **`--prepare-only` uploads files** and fills the live composer without clicking Send.
- Omit `--new` to use the active session. Use `ask "Follow-up" --conv "CHAT_URL"` for text-only follow-ups. `new` resets the composer in the adapter's tab.
- Pass multiple files as `--files "brief.md;source.docx"` or a JSON array of paths. Supported formats and size limits depend on the service.
- `--out` writes a new UTF-8 file. `continue --out FILE --append` explicitly merges into an existing file. Copy buttons provide Markdown when available; `copyMethod` identifies DOM fallbacks that may lose formatting.
- `continue` can send a follow-up message. `ask --auto-continue --max-continues 1` permits one extra turn. Automatic continuation is **off** by default.
- For `SUBMIT_UNCONFIRMED` or a timeout, inspect the chat and use `read --conv` before considering a resend. Handle sign-in, CAPTCHA and file agreements manually. See [command details](docs/commands.md).

## When Qwen offers two answers

`--comparison manual` leaves the choice to you (default). `--comparison first` submits a preference for answer 1. `--comparison agent` asks the calling agent to compare the answers against the task, or uses a configured judge. **A selection records a preference on Qwen**, not just a local filter. `read` never votes.

```sh
opencli qwen-ai ask "Explain how tides work in two sentences." --new --comparison agent -f json
```

Set `OPENCLI_QWEN_COMPARISON` for a session default. An explicit flag takes precedence. See [agent handoff, unattended judging and safety checks](docs/commands.md#qwen-answer-selection).

## Agent Skills

The [six skills](skills/) include one per provider and [compare-ai-chats](skills/compare-ai-chats/SKILL.md). They teach agents how to use the plugins; **installing skills alone does not install OpenCLI or the adapters**.

```sh
# Inspect first, then select skills and agents interactively.
npx skills add . --list
npx skills add .
# From a published fork: npx skills add OWNER/opencli-ai-chats
```

The repository also includes local marketplace manifests for Codex and Claude Code. Example request: “Compare these two approved public notes in Alice and GigaChat, save both replies and report missing dates. Don't send any other files.”

## Privacy and development

Browser sessions can access private conversations. Review inputs, protect output folders and do not execute model-generated code blindly. The plugins do not export your cookies or store API keys. Offline tests do not verify today's live site layout. See [Security](SECURITY.md), [Contributing](CONTRIBUTING.md) and [Apache-2.0](LICENSE).
