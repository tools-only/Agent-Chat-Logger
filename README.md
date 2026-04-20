# Agent Chat Logger — AI 对话记录导出

> 将 Cursor Agent、Claude Code、OpenAI Codex 的交互记录导出为 Markdown 文件

## 功能

- 📝 **多源导出**：Cursor Agent/Chat/Edit、Claude Code、OpenAI Codex
- 📄 **完整导出**：保留全部对话内容，包含代码块和思考过程
- 🔄 **自动同步**：指定文件路径，Codex 会话变化自动同步（watch + 10s debounce）
- 🧙 **首次引导**：首次激活自动弹出2步设置向导（导出目录、同步路径）
- 👀 **自动监听**：开启后自动检测 Cursor DB 变化并导出
- 🏷️ **模式识别**：自动识别 Cursor Agent/Chat/Edit 模式并标注

## 安装

### 从 VSIX 安装（推荐）

1. 从 [Releases](https://github.com/tools-only/Agent-Chat-Logger/releases) 下载最新 `.vsix`
2. 在 VS Code / Cursor 中：`Ctrl+Shift+P` → `Extensions: Install from VSIX...`
3. 选择下载的文件

### 从源码编译

```bash
git clone https://github.com/tools-only/Agent-Chat-Logger.git
cd Agent-Chat-Logger
npm install
npm run build
npx vsce package
# 安装生成的 .vsix
```

## 使用方法

### 首次设置

首次激活自动弹出引导向导：

1. **导出目录** — 指定 log 文件输出位置
2. **自动同步路径**（可选）— 填写后自动同步 Codex 会话到指定文件

随时重新运行：`Chat Logger: 重新运行初始设置`

### 命令面板 (Ctrl+Shift+P / Cmd+Shift+P)

| 命令 | 说明 |
|------|------|
| 导出 Cursor Agent 对话 | 选对话 → 导出 |
| 导出 Claude Code 会话 | 同上 |
| 导出 Codex 会话 | 同上 |
| 快速导出最近一次对话 | 自动取最新，一键导出 |
| 开启/关闭自动监听 | 监听 Cursor DB 变化自动导出 |
| 同步最新上下文到文件 | 手动触发同步到 syncFilePath |
| 重新运行初始设置 | 重跑引导向导 |

### 配置项

| 配置 | 默认值 | 说明 |
|------|--------|------|
| `exportDir` | `~/chat-logs` | 导出 Markdown 文件的目录 |
| `syncFilePath` | 空 | 自动同步目标文件路径 |
| `includeCodeBlocks` | `true` | 是否包含代码块 |
| `includeThinking` | `false` | 是否包含 AI 思考过程 |
| `fileNamePattern` | `{source}-{date}-{title}` | 文件名模式 |
| `setupDone` | `false` | 是否已完成初始设置 |

## 技术实现

| 来源 | 数据位置 | 解析方式 |
|------|----------|----------|
| Cursor | `globalStorage/state.vscdb` (SQLite) | sql.js (WASM) |
| Claude Code | `~/.claude/projects/**/*.jsonl` | 逐行解析 JSON |
| Codex | `~/.codex/sessions/**/rollout-*.jsonl` | 仅提取 response_item |

## 兼容性

- VS Code ≥ 1.85.0 / Cursor（所有版本）
- Linux / macOS / Windows

## License

MIT
