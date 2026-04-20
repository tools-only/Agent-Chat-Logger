// ============================================================
// claudeCodeProvider.ts — Parse Claude Code JSONL session files
// ============================================================

import * as fs from 'fs';
import * as path from 'path';
import type { Conversation, Message, ToolCall, ToolResult } from './types';
import { findClaudeCodeSessionFiles, getClaudeCodeProjectsDir } from '../utils/paths';

interface JsonlEvent {
  type: string;
  [key: string]: any;
}

/**
 * Scan all Claude Code session files and return parsed conversations.
 * @param limit Max number of sessions to return (default 50)
 */
export async function loadClaudeCodeSessions(limit = 50): Promise<Conversation[]> {
  const files = findClaudeCodeSessionFiles();
  if (files.length === 0) {
    const dir = getClaudeCodeProjectsDir();
    throw new Error(`Claude Code 会话文件未找到。请确认路径: ${dir}`);
  }

  const conversations: Conversation[] = [];
  const toProcess = files.slice(0, limit);

  for (const filePath of toProcess) {
    try {
      const conv = parseSessionFile(filePath);
      if (conv && conv.messages.length > 0) {
        conversations.push(conv);
      }
    } catch {
      // Skip malformed files
    }
  }

  return conversations;
}

/**
 * Parse a single .jsonl session file.
 */
function parseSessionFile(filePath: string): Conversation | null {
  const content = fs.readFileSync(filePath, 'utf-8');
  const lines = content.split('\n').filter(l => l.trim());
  if (lines.length === 0) return null;

  const events: JsonlEvent[] = [];
  for (const line of lines) {
    try {
      events.push(JSON.parse(line));
    } catch {
      // skip bad lines
    }
  }

  if (events.length === 0) return null;

  // Extract metadata from first event
  const first = events[0];
  const sessionId = first.sessionId || path.basename(filePath, '.jsonl');

  // Extract project path from directory structure
  // ~/.claude/projects/{encoded-path}/{session}.jsonl
  const projectsDir = getClaudeCodeProjectsDir();
  const relativePath = path.relative(projectsDir, filePath);
  const projectDir = path.dirname(relativePath);
  const decodedProject = decodeProjectPath(projectDir);

  const messages: Message[] = [];
  let title = 'Untitled';
  let createdAt: Date | undefined;
  let updatedAt: Date | undefined;
  let totalInputTokens = 0;
  let totalOutputTokens = 0;

  for (const event of events) {
    // Track timestamps
    const ts = event.timestamp ? new Date(event.timestamp) : undefined;
    if (ts) {
      if (!createdAt) createdAt = ts;
      updatedAt = ts;
    }

    switch (event.type) {
      case 'user': {
        const text = extractTextFromContent(event.message?.content);
        if (text) {
          if (title === 'Untitled') {
            title = text.split('\n')[0].slice(0, 60) || 'Untitled';
          }
          messages.push({
            role: 'user',
            text,
            timestamp: ts,
          });
        }
        break;
      }

      case 'assistant': {
        const content = event.message?.content;
        if (!content) break;

        let text = '';
        let thinkingContent: string | undefined;
        const toolCalls: ToolCall[] = [];

        // Content can be a string or array of content blocks
        if (typeof content === 'string') {
          text = content;
        } else if (Array.isArray(content)) {
          for (const block of content) {
            if (block.type === 'text') {
              text += block.text || '';
            } else if (block.type === 'thinking') {
              thinkingContent = block.thinking || '';
            } else if (block.type === 'tool_use') {
              toolCalls.push({
                toolName: block.name || 'unknown',
                input: block.input || {},
              });
            }
          }
        }

        if (text.trim() || toolCalls.length > 0) {
          messages.push({
            role: 'assistant',
            text: text.trim(),
            timestamp: ts,
            thinkingContent,
            toolCalls: toolCalls.length > 0 ? toolCalls : undefined,
          });
        }

        // Track token usage
        if (event.message?.usage) {
          totalInputTokens += event.message.usage.input_tokens || 0;
          totalOutputTokens += event.message.usage.output_tokens || 0;
        }
        break;
      }

      case 'tool_result': {
        // Try to match with previous tool call
        const output = typeof event.content === 'string'
          ? event.content
          : extractTextFromContent(event.content);
        if (output) {
          messages.push({
            role: 'tool',
            text: output.slice(0, 5000), // Truncate very long tool outputs
            timestamp: ts,
          });
        }
        break;
      }

      // Skip other event types (system, summary, etc.)
    }
  }

  return {
    id: sessionId,
    source: 'claude-code',
    title,
    createdAt,
    updatedAt,
    messages,
    projectPath: decodedProject,
    tokenUsage: {
      inputTokens: totalInputTokens,
      outputTokens: totalOutputTokens,
    },
  };
}

/** Decode Claude Code's project path encoding.
 *  Claude encodes path separators: / → -slash-
 */
function decodeProjectPath(encoded: string): string {
  return encoded
    .replace(/-slash-/g, '/')
    .replace(/-dash-/g, '-');
}

/** Extract plain text from Claude's content blocks */
function extractTextFromContent(content: any): string {
  if (!content) return '';
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((block: any) => {
        if (typeof block === 'string') return block;
        if (block.type === 'text') return block.text || '';
        return '';
      })
      .join('\n');
  }
  return '';
}
