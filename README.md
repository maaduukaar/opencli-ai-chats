# OpenCLI AI Chats

[English](README.md) · [Русский](README.ru.md) · [简体中文](README.zh-CN.md)

[Six skills on skills.sh](https://skills.sh/maaduukaar/opencli-ai-chats) · [`compare-ai-chats` included in Agentic Awesome Skills v23.1.0](https://github.com/sickn33/agentic-awesome-skills/tree/v23.1.0/skills/compare-ai-chats)

Send a prompt and files to **Alice, DeepSeek, GigaChat, Kimi or Qwen** from a terminal. Save the final reply as Markdown, return to an interrupted chat, or compare several web interfaces using the same inputs.

The five adapters use [OpenCLI](https://github.com/jackwener/OpenCLI) and a Chrome session you control. No provider API keys are required. This is an independent project, not an official integration. Each service's terms, account requirements, quotas and prices still apply.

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

## Install the web chat adapters

Use Node.js 22+, Git and Chrome with [Browser Bridge](https://github.com/jackwener/OpenCLI#readme). OpenCLI 2.2 removed its plugin installer. This project uses [local JS adapters](https://github.com/jackwener/OpenCLI/blob/main/docs/guide/extending-opencli.md), tested with both 2.2.0 and 2.1.0. Run these commands in PowerShell, Bash or zsh; skip the clone and change into your checkout if you already have it.

```sh
npm install -g @jackwener/opencli
git clone https://github.com/maaduukaar/opencli-ai-chats.git
cd opencli-ai-chats
node scripts/adapters.mjs link --review
node scripts/adapters.mjs link
opencli adapter check qwen-ai
opencli doctor
```

Sign in manually at the sites you intend to use. Prefer a dedicated profile without unsaved drafts.

- **One site:** use `node scripts/adapters.mjs link qwen-ai` instead of linking all five. No local npm install is needed.
- **How it works:** the script links each selected [site directory](clis/) into `~/.opencli/clis/` (Windows junctions, symlinks elsewhere). Set `OPENCLI_CONFIG_DIR` to use another configuration for both the script and the CLI. Existing files and unrelated links are never replaced. Keep the checkout in place. Local adapters take precedence over built-ins of the same name.
- **Update or remove:** review upstream changes, then `git pull --ff-only`. Run `node scripts/adapters.mjs unlink qwen-ai` to remove only this checkout's Qwen link, or omit the site to unlink all five. Both actions accept `--review`.
- **Migration:** with 2.2 link a checkout as above, even if you used the old installer. On 2.1 only, `opencli plugin install github:maaduukaar/opencli-ai-chats` remains supported as an alternative. Do not combine both methods in one configuration. Back up local customizations before changing an existing installation.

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

Every adapter provides `status`, `models`, `new`, `ask`, `read` and `continue`. JSON is best for agents. To choose a profile, place `--profile ALIAS` immediately after `opencli`.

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

The [six skills](skills/) include one per provider and [compare-ai-chats](skills/compare-ai-chats/SKILL.md). They teach agents how to use the adapters; **installing skills alone does not install OpenCLI or the adapters**.

```sh
# Inspect first, then select skills and agents interactively.
npx skills add . --list
npx skills add .
# From GitHub: npx skills add maaduukaar/opencli-ai-chats
```

The repository also includes local marketplace manifests for Codex and Claude Code. Example request: “Compare these two approved public notes in Alice and GigaChat, save both replies and report missing dates. Don't send any other files.”

## Privacy and development

Browser sessions can access private conversations. Review inputs, protect output folders and do not execute model-generated code blindly. The adapters do not export your cookies or store API keys. Offline tests do not verify today's live site layout. See [Security](SECURITY.md), [Contributing](CONTRIBUTING.md) and [Apache-2.0](LICENSE).
