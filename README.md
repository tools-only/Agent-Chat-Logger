# Agent Chat Logger — AI 对话记录导出

> 将 Cursor Agent、Claude Code、OpenAI Codex 的交互记录导出为 Markdown 文件
> 支持智能摘要、自动同步、Token 预算控制

## 功能

- 📝 **多源导出**：支持 Cursor Agent/Chat/Edit、Claude Code、OpenAI Codex 三种来源
- 🎯 **智能摘要**：提取任务目标、关键进展、当前状态，适合任务上下文迁移
- 📄 **完整导出**：保留全部对话内容，包含代码块和思考过程
- 🔄 **自动同步**：指定文件路径，Codex 会话变化自动同步（watch + 10s debounce）
- 📏 **Token 预算控制**：可选 2K/4K/8K/16K/32K 上限，超限自动裁剪中间对话
- 🧙 **首次引导**：首次激活自动弹出3步设置向导（导出目录、模式、同步路径）
- 👀 **自动监听**：开启后自动检测 Cursor DB 变化并导出
- 🏷️ **模式识别**：自动识别 Cursor Agent/Chat/Edit 模式并标注

## 使用场景

**核心场景**：从 Codex/Claude Code 切换到其他 Agent 时，将交互记录精简同步，通过手机或其他终端继续任务。

## 安装

### 方式一：从 VSIX 安装（推荐）

1. 从 [Releases](https://github.com/tools-only/Agent-Chat-Logger/releases) 下载最新 `.vsix`
2. 在 VS Code / Cursor 中：`Ctrl+Shift+P` → `Extensions: Install from VSIX...`
3. 选择下载的 `.vsix` 文件

### 方式二：从源码编译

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

首次激活会自动弹出引导向导：

1. **导出目录** — 指定 log 文件输出位置
2. **导出模式** — 智能摘要（推荐）或完整导出
3. **自动同步路径**（可选）— 填写后自动同步到指定文件

随时可通过命令面板重新运行：`Chat Logger: 重新运行初始设置`

### 命令面板 (Ctrl+Shift+P / Cmd+Shift+P)

| 命令 | 说明 |
|------|------|
| 导出 Cursor Agent 对话 | 选对话 → 选模式 → 选预算 → 导出 |
| 导出 Claude Code 会话 | 同上 |
| 导出 Codex 会话 | 同上 |
| 快速导出最近一次对话 | 自动取最新，选模式+预算 |
| 开启/关闭自动监听 | 监听 Cursor DB 变化自动导出 |
| 同步最新上下文到文件 | 手动触发同步到 syncFilePath |
| 重新运行初始设置 | 重跑3步引导向导 |

### 配置项

| 配置 | 默认值 | 说明 |
|------|--------|------|
| `exportDir` | `~/chat-logs` | 导出 Markdown 文件的目录 |
| `syncFilePath` | 空 | 自动同步目标文件路径 |
| `defaultExportMode` | `summary` | 默认导出模式：`full` 或 `summary` |
| `tokenBudget` | `4000` | Token 预算上限（自动同步时使用），0=不限制 |
| `includeCodeBlocks` | `true` | 完整导出中是否包含代码块 |
| `includeThinking` | `false` | 完整导出中是否包含 AI 思考过程 |
| `fileNamePattern` | `{source}-{date}-{title}` | 文名模式 |
| `setupDone` | `false` | 是否已完成初始设置 |

## 智能摘要输出示例

```markdown
# Fix authentication bug

> **来源**: OpenAI Codex
> **项目**: d:\my-project
> **更新时间**: 2026/04/20 14:00:00

## 📊 会话概览

| 指标 | 值 |
|------|-----|
| 用户消息 | 3 |
| 助手回复 | 3 |
| 预估 Token | ~2,400 |

## 🎯 任务目标

Fix the JWT token refresh logic in auth.ts — tokens expire but the refresh endpoint returns 500...

## 💡 关键进展

1. Found root cause: clock skew between server and client...
2. Added 5s buffer to token expiry check...
3. All tests passing, ready for review...

## 📍 当前状态

**最后用户指令:** run the full test suite
**最后助手回复:** All 47 tests passed. The fix is in `auth.ts:142-158`...
```

## 完整导出输出示例

```markdown
# Fix authentication bug

> **来源**: Cursor (🤖 Agent)
> **项目**: /home/user/my-project

---

### 👤 User (2026/04/20 13:30:15)

请帮我修复 JWT token 刷新的问题

### 🤖 Assistant (2026/04/20 13:30:20)

好的，我来检查 auth.ts 中的刷新逻辑...

*[中间 2 条消息已省略以适应 Token 预算 (4000 tokens)]*

### 🤖 Assistant (2026/04/20 13:45:00)

所有测试通过，修复在 `auth.ts:142-158`
```

## 技术实现

| 来源 | 数据位置 | 解析方式 |
|------|----------|----------|
| Cursor | `globalStorage/state.vscdb` (SQLite) | sql.js (WASM)，读取 `cursorDiskKV` 表 |
| Claude Code | `~/.claude/projects/**/*.jsonl` | 逐行解析 JSON 事件流 |
| Codex | `~/.codex/sessions/**/rollout-*.jsonl` | 仅提取 `response_item`，全局去重 |

- **Token 估算**：CJK 1.5 char/token，英文 4 char/token
- **预算裁剪**：保留首条用户消息 + 最后 N 轮对话，中间标注省略

## 兼容性

- VS Code ≥ 1.85.0 / Cursor（所有版本）
- Linux / macOS / Windows

## License

MIT
