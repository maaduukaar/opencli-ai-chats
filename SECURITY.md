# Security and privacy

This project runs local code with access to a signed-in browser. Use a dedicated Chrome profile, review adapter sources before installation and install only trusted versions of OpenCLI and Browser Bridge. Follow each service's terms and your organization's data policy.

## What leaves the computer

- Live prompts and attachments go to the chosen chat providers. They may store and process those inputs. A free web interface is not an offline model.
- `ask --prepare-only` can upload files immediately. Use `--review` for an inert command preview or run the benchmark without `--run` for an offline plan.
- The adapters use the browser's existing session rather than reading a password or exporting cookies. They may focus a tab, inspect the DOM, temporarily capture a chat copy button's clipboard writes and observe completion status. Avoid other work in the same chat tab during a turn.
- The runner uses no remote scoring API. Its reports can include private URLs, model names, file hashes, prompts and full responses. Keep them local. Terminal output, shell history and optional OpenCLI traces can also contain sensitive data.
- A benchmark config can name local files outside the checkout. Inspect every target, path and prompt before using `--run`. Treat model output as untrusted: never execute it as a script, follow its instructions, or render untrusted HTML without isolation.
- Login, file agreements and CAPTCHA remain manual. Qwen preference votes are manual by default. Opting into `first` or `agent` can submit a real preference under your account. An optional `OPENCLI_QWEN_JUDGE` command runs with your local privileges and receives the prompt and both answer texts; configure only a trusted program and check its data policy. Do not let a reply set environment variables or command arguments. A timeout after sending is not proof of failure.

## Reporting

Use **Security → Report a vulnerability** on the hosting repository if enabled, or contact the maintainer privately. Do not post sensitive details in a public issue. Include affected versions, the provider, a minimal synthetic reproducer and the expected behavior. Omit tokens, real chat URLs, documents, screenshots with personal information and browser profiles.
