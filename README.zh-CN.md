# OpenCLI AI Chats

[English](README.md) · [Русский](README.ru.md) · [简体中文](README.zh-CN.md)

[skills.sh 上的六个技能](https://skills.sh/maaduukaar/opencli-ai-chats) · [`compare-ai-chats` 已收录至 Agentic Awesome Skills v23.1.0](https://github.com/sickn33/agentic-awesome-skills/tree/v23.1.0/skills/compare-ai-chats)

在终端中使用 **Alice、DeepSeek、GigaChat、Kimi 和 Qwen** 的网页版：发送提示词和附件，将最终回复保存为 Markdown，继续未完成的对话，或用相同的输入比较多个服务。

这是一组独立开发的 [OpenCLI](https://github.com/jackwener/OpenCLI) 适配器，使用你已登录的 Chrome 会话。无需模型提供商的 API 密钥。各服务的使用条款、账号限制、配额和费用仍然适用。

## 离线体验

在仓库根目录运行以下命令。只需要 Python 3.11+，无需第三方 Python 包或浏览器。

```sh
python benchmark/run.py examples/benchmark.json
python benchmark/run.py examples/benchmark.json --replay examples/replay
```

第一条命令仅预览任务和附件。第二条命令使用四份**模拟回复**，在 `runs/` 下创建新目录，保存 Markdown 报告、JSON 结果及事件日志。离线回放不会访问聊天网站，也不会计算模型响应时间。详见[基准测试说明](benchmark/README.md)。

## 安装

需要 Node.js 22+、Git、Chrome 和 [Browser Bridge 扩展](https://github.com/jackwener/OpenCLI#readme)。OpenCLI 2.2 移除了旧版插件安装命令。以下[本地 JS 适配器](https://github.com/jackwener/OpenCLI/blob/main/docs/guide/extending-opencli.md)安装方式已在 2.2.0 和 2.1.0 上验证，适用于 PowerShell、Bash 和 zsh。如果已有仓库，请直接进入仓库根目录，无需重复克隆。

```sh
npm install -g @jackwener/opencli
git clone https://github.com/maaduukaar/opencli-ai-chats.git
cd opencli-ai-chats
node scripts/adapters.mjs link --review
node scripts/adapters.mjs link
opencli adapter check qwen-ai
opencli doctor
```

请手动登录所需的网站。建议使用独立的浏览器配置文件，以免影响未发送的草稿。

- **单个站点：** 如果只需要 Qwen，请改用 `node scripts/adapters.mjs link qwen-ai`。无需在仓库内安装 npm 依赖。
- **工作方式：** 脚本将[各站点目录](clis/)链接到 `~/.opencli/clis/`（Windows 使用目录联接，其他平台使用符号链接）。若要隔离配置，请为脚本和 OpenCLI 设置同一个 `OPENCLI_CONFIG_DIR`。脚本不会覆盖已有文件、目录或其他链接。请保留仓库位置。本地适配器优先于同名内置命令。
- **更新或移除：** 审查变更后执行 `git pull --ff-only`。使用 `node scripts/adapters.mjs unlink qwen-ai` 仅移除本仓库的 Qwen 链接，省略站点名则移除全部五个链接。两种操作均可用 `--review` 预览。
- **从 2.1 迁移：** 升级到 2.2 后，请按上面的步骤链接本地仓库。仅在 2.1 上仍可选择旧命令 `opencli plugin install github:maaduukaar/opencli-ai-chats`。不要在同一配置中混用两种方式。请先备份本地修改。

## 服务和参数

| 命令 | 网页 | 模型与模式 |
| --- | --- | --- |
| `alice-ai` | [Yandex Alice](https://alice.yandex.ru/) | `--model auto` 或 `expert` |
| `deepseek-ai` | [DeepSeek](https://chat.deepseek.com/) | `--model standard` 或 `deepthink`；`--search on` 或 `off` |
| `gigachat` | [GigaChat](https://giga.chat/) | `--model fast` 或 `reasoning`；最多两个附件 |
| `kimi-ai` | [Kimi](https://www.kimi.ai/) | 使用完整的模型名称；`--reasoning` 仅核对当前推理级别 |
| `qwen-ai` | [Qwen 国际版](https://chat.qwen.ai/) | `--model` 和 `--thinking` 使用界面显示的名称 |

界面模式不能证明后端模型版本。Alice 和 DeepSeek 发送时需要浏览器前台焦点。部分选择器依赖俄语界面。这里的 Qwen 和 Kimi 面向上表中的域名，与内置的 `qianwen.com` 和 `kimi.com` 适配器不同。

## 使用

五个适配器均提供 `status`、`models`、`new`、`ask`、`read` 和 `continue`。指定浏览器配置时，在 `opencli` 后面加上 `--profile ALIAS`。

```sh
opencli qwen-ai status -f json
opencli qwen-ai models -f json

# 预览，不上传也不发送
opencli qwen-ai ask --new --prompt-file examples/prompt.txt --files "examples/schedule.md" --review -f json

# 实际上传附件并发送
opencli qwen-ai ask --new --prompt-file examples/prompt.txt --files "examples/schedule.md" --out runs/answer.md -f json

# 将 CHAT_URL 替换为返回的对话地址。只读取，不发送。
opencli qwen-ai read --conv "CHAT_URL" --out runs/recovered.md -f json
```

- `--review` 可能打开浏览器，但不会上传或提交。**`--prepare-only` 会上传文件**并填写输入框，只是不点击发送按钮。
- `--new` 开启新会话，可能重置草稿。用 `ask "追问内容" --conv "CHAT_URL"` 追问时不要附加文件或更改模式。
- 多个附件使用 `--files "brief.md;source.docx"`。输出请指定新文件。`copyMethod` 表示提取方式，回退到 DOM 时可能丢失部分格式。
- `continue` 可能发送额外消息。自动续写默认关闭；`--auto-continue --max-continues 1` 允许额外续写一次。
- 超时或出现 `SUBMIT_UNCONFIRMED` 时，先用 `read --conv` 核对原对话，不要盲目重发。验证码和协议确认由用户自行处理。

## Qwen 显示两个回答时

`--comparison manual` 默认由用户手动选择；`--comparison first` 自动选择回答 1；`--comparison agent` 让当前智能体根据原始任务比较两份回答，也可配置独立评估器。选择会向 Qwen 提交偏好，而不仅仅是关闭窗口。`read` 始终只读。

```sh
opencli qwen-ai ask "用两句话解释潮汐。" --new --comparison agent -f json
```

用 `OPENCLI_QWEN_COMPARISON` 设置默认模式，命令行参数优先。未配置评估器时，智能体会收到 `COMPARISON_PENDING`、两个回答及对应的标识符。用 `choose --pair ID --choice 1` 或 `2` 提交决定，再用 `read` 读取结果。详见[操作说明](docs/commands.md#qwen-answer-selection)。

## Agent Skills

[六个技能](skills/)包含五个单站技能和一个[跨站比较技能](skills/compare-ai-chats/SKILL.md)。在仓库根目录使用 `npx skills add . --list` 查看，使用 `npx skills add .` 安装。已发布的仓库可用 `npx skills add maaduukaar/opencli-ai-chats`。项目也提供 Codex 和 Claude Code 的插件清单。安装技能不会自动安装 OpenCLI 和站点适配器。

只上传获准分享的数据。日志、私人对话地址和回复可能包含敏感信息。离线测试无法验证网站的最新界面。

[命令参考](docs/commands.md) · [安全说明](SECURITY.md) · [参与贡献](CONTRIBUTING.md) · [Apache-2.0](LICENSE)
