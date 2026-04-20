// ============================================================
// markdownExporter.ts — Export Conversation → Markdown file
// ============================================================

import * as fs from 'fs';
import * as path from 'path';
import type { Conversation, Message } from '../providers/types';

export interface ExportOptions {
  includeCodeBlocks: boolean;
  includeThinking: boolean;
  fileNamePattern: string;
}

export const DEFAULT_EXPORT_OPTIONS: ExportOptions = {
  includeCodeBlocks: true,
  includeThinking: false,
  fileNamePattern: '{source}-{date}-{title}',
};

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

  const fileName = buildFileName(conv, options.fileNamePattern) + '.md';
  const filePath = path.join(outputDir, fileName);
  const content = renderMarkdown(conv, options);

  fs.writeFileSync(filePath, content, 'utf-8');
  return filePath;
}

/**
 * Render conversation as a Markdown string (for sync-to-file use).
 */
export function renderConversationMarkdown(
  conv: Conversation,
  options: ExportOptions = DEFAULT_EXPORT_OPTIONS,
): string {
  return renderMarkdown(conv, options);
}

// ─── Rendering ─────────────────────────────────────────────────

function renderMarkdown(conv: Conversation, options: ExportOptions): string {
  const lines: string[] = [];

  // Header
  const sourceLabel = conv.source === 'cursor' ? 'Cursor' : conv.source === 'codex' ? 'OpenAI Codex' : 'Claude Code';
  const mode = (conv.rawMeta as any)?.unifiedMode;
  const modeLabel = conv.source === 'cursor' && mode
    ? ` (${mode === 'agent' ? '🤖 Agent' : mode === 'edit' ? '✏️ Edit' : '💬 Chat'})`
    : '';

  lines.push(`# ${conv.title}`);
  lines.push('');
  lines.push(`> **来源**: ${sourceLabel}${modeLabel}`);
  if (conv.projectPath) {
    lines.push(`> **项目**: ${conv.projectPath}`);
  }
  if (conv.createdAt) {
    lines.push(`> **创建时间**: ${formatDate(conv.createdAt)}`);
  }
  if (conv.updatedAt) {
    lines.push(`> **更新时间**: ${formatDate(conv.updatedAt)}`);
  }
  if (conv.tokenUsage) {
    lines.push(`> **Token 用量**: 输入 ${conv.tokenUsage.inputTokens.toLocaleString()} / 输出 ${conv.tokenUsage.outputTokens.toLocaleString()}`);
  }
  lines.push('');
  lines.push('---');
  lines.push('');

  // Messages
  for (const msg of conv.messages) {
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

// ─── Helpers ───────────────────────────────────────────────────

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
