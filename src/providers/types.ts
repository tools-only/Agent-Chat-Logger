// ============================================================
// types.ts — Shared type definitions for Chat Logger
// ============================================================

/** A unified conversation / session representation */
export interface Conversation {
  /** Unique identifier */
  id: string;
  /** Where this conversation came from */
  source: 'cursor' | 'claude-code' | 'codex';
  /** Human-readable title (first user message or metadata) */
  title: string;
  /** When the conversation started */
  createdAt?: Date;
  /** When the last message was sent */
  updatedAt?: Date;
  /** Ordered list of messages */
  messages: Message[];
  /** Original project / workspace path (if known) */
  projectPath?: string;
  /** Token usage stats (if available) */
  tokenUsage?: TokenUsage;
  /** Raw metadata for debugging */
  rawMeta?: Record<string, unknown>;
}

export interface Message {
  role: 'user' | 'assistant' | 'system' | 'tool';
  /** Main text content */
  text: string;
  /** Timestamp */
  timestamp?: Date;
  /** Code blocks extracted from the message */
  codeBlocks?: CodeBlock[];
  /** Thinking / reasoning content */
  thinkingContent?: string;
  /** Tool calls (for Claude Code) */
  toolCalls?: ToolCall[];
  /** Tool results */
  toolResults?: ToolResult[];
}

export interface CodeBlock {
  language: string;
  code: string;
  filePath?: string;
}

export interface ToolCall {
  toolName: string;
  input: Record<string, unknown>;
}

export interface ToolResult {
  toolCallId: string;
  output: string;
  isError?: boolean;
}

export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens?: number;
  cacheCreationTokens?: number;
}
