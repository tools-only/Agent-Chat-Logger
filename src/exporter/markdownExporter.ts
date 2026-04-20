// ============================================================
// markdownExporter.ts — Export Conversation → Markdown file
// Supports: full export, summary export, token budget control
// ============================================================

import * as fs from 'fs';
import * as path from 'path';
import type { Conversation, Message } from '../providers/types';

export type ExportMode = 'full' | 'summary';

export interface ExportOptions {
  includeCodeBlocks: boolean;
  includeThinking: boolean;
  fileNamePattern: string;
  /** 'full' = all messages, 'summary' = structured snapshot */
  mode: ExportMode;
  /** Max token budget (approx). 0 = unlimited. 1 token ≈ 4 chars (English) or 1.5 chars (CJK) */
  tokenBudget: number;
}

export const DEFAULT_EXPORT_OPTIONS: ExportOptions = {
  includeCodeBlocks: true,
  includeThinking: false,
  fileNamePattern: '{source}-{date}-{title}',
  mode: 'full',
  tokenBudget: 0,
};

// ─── Public API ────────────────────────────────────────────────

/**
 * Export a conversation to a Markdown file.
 * @returns The path of the written file.
 */
export function exportToMarkdown(
  conv: Conversation,
  outputDir: string,
  options: ExportOptions = DEFAULT_EXPORT_OPTIONS,
): string {
  fs.mkdirSync(outputDir, { recursive: true });

  const suffix = options.mode === 'summary' ? '-summary' : '';
  const fileName = buildFileName(conv, options.fileNamePattern) + suffix + '.md';
  const filePath = path.join(outputDir, fileName);

  const content = options.mode === 'summary'
    ? renderSummary(conv, options)
    : renderFull(conv, options);

  fs.writeFileSync(filePath, content, 'utf-8');
  return filePath;
}

/**
 * Render conversation as a Markdown string (for sync-to-file use).
 * Does NOT write to disk — caller handles that.
 */
export function renderConversationMarkdown(
  conv: Conversation,
  options: ExportOptions = DEFAULT_EXPORT_OPTIONS,
): string {
  return options.mode === 'summary'
    ? renderSummary(conv, options)
    : renderFull(conv, options);
}

/**
 * Estimate token count for a string.
 * Rough heuristic: 1 token ≈ 4 chars English, 1 token ≈ 1.5 chars CJK.
 */
export function estimateTokens(text: string): number {
  let tokens = 0;
  for (const ch of text) {
    const code = ch.codePointAt(0)!;
    if (code > 0x2E80) {
      // CJK and other wide chars
      tokens += 0.67; // 1.5 chars per token
    } else {
      tokens += 0.25; // 4 chars per token
    }
  }
  return Math.ceil(tokens);
}

// ─── Full rendering ────────────────────────────────────────────

function renderFull(conv: Conversation, options: ExportOptions): string {
  const lines: string[] = [];

  // Header
  lines.push(...renderHeader(conv));
  lines.push('');

  // Token budget → decide which messages to include
  const messages = budgetTrim(conv.messages, options.tokenBudget);
  const totalTokens = estimateTokens(messages.map(m => m.text).join('\n'));
  lines.push(`> **预估 Token**: ~${totalTokens.toLocaleString()}`);
  lines.push('');
  lines.push('---');
  lines.push('');

  // Messages
  for (const msg of messages) {
    const rendered = renderMessage(msg, options);
    if (rendered) {
      lines.push(rendered);
      lines.push('');
    }
  }

  // Footer
  lines.push('---');
  lines.push(`*导出时间: ${formatDate(new Date())} | Chat Logger*`);

  return lines.join('\n');
}

// ─── Summary rendering ─────────────────────────────────────────

function renderSummary(conv: Conversation, options: ExportOptions): string {
  const lines: string[] = [];

  // Header
  lines.push(...renderHeader(conv));
  lines.push('');

  // Stats
  const userMsgs = conv.messages.filter(m => m.role === 'user');
  const asstMsgs = conv.messages.filter(m => m.role === 'assistant');
  const toolMsgs = conv.messages.filter(m => m.role === 'tool');
  const totalTokens = estimateTokens(conv.messages.map(m => m.text).join('\n'));

  lines.push('## 📊 会话概览');
  lines.push('');
  lines.push(`| 指标 | 值 |`);
  lines.push(`|------|-----|`);
  lines.push(`| 用户消息 | ${userMsgs.length} |`);
  lines.push(`| 助手回复 | ${asstMsgs.length} |`);
  lines.push(`| 工具调用 | ${toolMsgs.length} |`);
  lines.push(`| 预估 Token | ~${totalTokens.toLocaleString()} |`);
  lines.push('');

  // Goal — from first user message
  const firstUser = conv.messages.find(m => m.role === 'user');
  if (firstUser) {
    lines.push('## 🎯 任务目标');
    lines.push('');
    // Take first 500 chars of first user message
    lines.push(firstUser.text.slice(0, 500));
    lines.push('');
  }

  // Key decisions / conclusions — extract from assistant messages
  const asstTexts = asstMsgs.map(m => m.text).filter(t => t.length > 50);
  if (asstTexts.length > 0) {
    lines.push('## 💡 关键进展');
    lines.push('');
    // Take significant assistant messages (first + last few)
    const significant = pickSignificant(asstTexts, 5);
    for (let i = 0; i < significant.length; i++) {
      const snippet = significant[i].slice(0, 300).replace(/\n+/g, ' ').trim();
      lines.push(`${i + 1}. ${snippet}...`);
      lines.push('');
    }
  }

  // Current state — last user + assistant exchange
  const lastUser = findLast(conv.messages, 'user');
  const lastAsst = findLast(conv.messages, 'assistant');
  if (lastUser || lastAsst) {
    lines.push('## 📍 当前状态');
    lines.push('');
    if (lastUser) {
      lines.push('**最后用户指令:**');
      lines.push(lastUser.text.slice(0, 500));
      lines.push('');
    }
    if (lastAsst) {
      lines.push('**最后助手回复:**');
      lines.push(lastAsst.text.slice(0, 500));
      lines.push('');
    }
  }

  // Footer
  lines.push('---');
  lines.push(`*摘要导出: ${formatDate(new Date())} | Chat Logger*`);

  // Apply token budget
  const result = lines.join('\n');
  if (options.tokenBudget > 0) {
    const budgetChars = options.tokenBudget * 2; // conservative
    if (result.length > budgetChars) {
      return result.slice(0, budgetChars) + '\n\n*[已截断以适应 Token 预算]*';
    }
  }
  return result;
}

// ─── Header (shared) ───────────────────────────────────────────

function* renderHeader(conv: Conversation): Generator<string> {
  const sourceLabel = conv.source === 'cursor' ? 'Cursor' : conv.source === 'codex' ? 'OpenAI Codex' : 'Claude Code';
  const mode = (conv.rawMeta as any)?.unifiedMode;
  const modeLabel = conv.source === 'cursor' && mode
    ? ` (${mode === 'agent' ? '🤖 Agent' : mode === 'edit' ? '✏️ Edit' : '💬 Chat'})`
    : '';

  yield `# ${conv.title}`;
  yield '';
  yield `> **来源**: ${sourceLabel}${modeLabel}`;
  if (conv.projectPath) {
    yield `> **项目**: ${conv.projectPath}`;
  }
  if (conv.createdAt) {
    yield `> **创建时间**: ${formatDate(conv.createdAt)}`;
  }
  if (conv.updatedAt) {
    yield `> **更新时间**: ${formatDate(conv.updatedAt)}`;
  }
}

// ─── Message rendering ─────────────────────────────────────────

function renderMessage(msg: Message, options: ExportOptions): string {
  const lines: string[] = [];
  const roleEmoji = msg.role === 'user' ? '👤' : msg.role === 'assistant' ? '🤖' : msg.role === 'tool' ? '🔧' : '⚙️';
  const roleLabel = msg.role === 'user' ? 'User' : msg.role === 'assistant' ? 'Assistant' : msg.role === 'tool' ? 'Tool' : 'System';
  const timeStr = msg.timestamp ? ` (${formatDate(msg.timestamp)})` : '';

  lines.push(`### ${roleEmoji} ${roleLabel}${timeStr}`);
  lines.push('');

  if (options.includeThinking && msg.thinkingContent) {
    lines.push('<details>');
    lines.push('<summary>💭 思考过程</summary>');
    lines.push('');
    lines.push(msg.thinkingContent);
    lines.push('');
    lines.push('</details>');
    lines.push('');
  }

  if (msg.toolCalls && msg.toolCalls.length > 0) {
    for (const tc of msg.toolCalls) {
      lines.push(`**🔧 调用工具: \`${tc.toolName}\`**`);
      if (tc.input && Object.keys(tc.input).length > 0) {
        lines.push('```json');
        lines.push(JSON.stringify(tc.input, null, 2).slice(0, 2000));
        lines.push('```');
      }
      lines.push('');
    }
  }

  if (msg.text) {
    lines.push(msg.text);
  }

  if (options.includeCodeBlocks && msg.codeBlocks && msg.codeBlocks.length > 0) {
    for (const cb of msg.codeBlocks) {
      const lang = cb.language || '';
      const fileHint = cb.filePath ? ` // ${cb.filePath}` : '';
      lines.push('');
      lines.push('```' + lang + fileHint);
      lines.push(cb.code);
      lines.push('```');
    }
  }

  return lines.join('\n');
}

// ─── Token budget trimming ─────────────────────────────────────

/**
 * Trim messages to fit within token budget.
 * Strategy: always keep first user message + last N exchanges,
 * drop middle assistant messages first, then middle user messages.
 */
function budgetTrim(messages: Message[], budget: number): Message[] {
  if (budget <= 0 || messages.length <= 2) return messages;

  // Check if already within budget
  const totalChars = messages.reduce((sum, m) => sum + m.text.length, 0);
  const estimatedTokens = estimateTokens(messages.map(m => m.text).join('\n'));
  if (estimatedTokens <= budget) return messages;

  // Must trim. Strategy:
  // 1. Keep first user message
  // 2. Keep last K messages (last exchange)
  // 3. Drop middle messages, preferring to drop longer ones

  const firstUserIdx = messages.findIndex(m => m.role === 'user');
  const firstUser = firstUserIdx >= 0 ? messages[firstUserIdx] : null;

  // Try decreasing last-K from end
  for (let k = 2; k <= messages.length; k++) {
    const tail = messages.slice(-k);
    const kept = firstUser && tail[0] !== firstUser ? [firstUser, ...tail] : tail;

    const tokens = estimateTokens(kept.map(m => m.text).join('\n'));
    if (tokens <= budget) {
      // Add a note about trimmed content
      const result: Message[] = [];
      if (firstUser && tail[0] !== firstUser) {
        result.push(firstUser);
        result.push({
          role: 'system',
          text: `*[中间 ${messages.length - k - 1} 条消息已省略以适应 Token 预算 (${budget} tokens)]*`,
          timestamp: undefined,
        });
      }
      result.push(...tail);
      return result;
    }
  }

  // Even last message exceeds budget — truncate it
  return messages.slice(-1);
}

// ─── Helpers ───────────────────────────────────────────────────

function pickSignificant(texts: string[], maxCount: number): string[] {
  if (texts.length <= maxCount) return texts;

  // Always include first and last, pick evenly spaced middle ones
  const result: string[] = [texts[0]];
  const step = (texts.length - 2) / (maxCount - 2);
  for (let i = 1; i < maxCount - 1; i++) {
    const idx = Math.round(1 + step * (i - 1));
    result.push(texts[idx]);
  }
  result.push(texts[texts.length - 1]);
  return result;
}

function buildFileName(conv: Conversation, pattern: string): string {
  const dateStr = conv.updatedAt
    ? conv.updatedAt.toISOString().slice(0, 10)
    : new Date().toISOString().slice(0, 10);

  const titleSlug = slugify(conv.title);

  return pattern
    .replace('{source}', conv.source)
    .replace('{date}', dateStr)
    .replace('{title}', titleSlug)
    .replace('{id}', conv.id.slice(0, 8));
}

function slugify(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\w\s-]/g, '')
    .replace(/[\s_]+/g, '-')
    .replace(/-+/g, '-')
    .slice(0, 50)
    .replace(/-$/, '');
}

function formatDate(d: Date): string {
  return d.toLocaleString('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
}

function findLast(msgs: Message[], role: string): Message | undefined {
  for (let i = msgs.length - 1; i >= 0; i--) {
    if (msgs[i].role === role) return msgs[i];
  }
  return undefined;
}
