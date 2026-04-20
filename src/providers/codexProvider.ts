// ============================================================
// codexProvider.ts — Parse OpenAI Codex CLI session files
// Sessions: ~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl
//
// Strategy: ONLY extract response_item messages (user/assistant).
// Codex logs each message as both response_item and event_msg —
// we process ONLY response_item to avoid duplicates.
// Tool events are completely omitted (task handoff use case).
// ============================================================

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { Conversation, Message } from './types';

// ─── Codex system tags — single regex to strip all ──────────────
const TAG_RE = /<(environment_context|user_instructions|apps_instructions|skills_instructions|plugins_instructions|collaboration_mode|realtime_conversation)>[\s\S]*?<\/\1>/g;
const REQUEST_MARKER_RE = /^##\s*My request for Codex:\s*\n?/m;

// ─── Public API ────────────────────────────────────────────────

export function getCodexSessionsDir(): string {
  return path.join(getCodexHome(), 'sessions');
}

export function findCodexSessionFiles(): string[] {
  const sessionsDir = getCodexSessionsDir();
  if (!fs.existsSync(sessionsDir)) return [];
  const files: string[] = [];
  walkDir(sessionsDir, files);
  return files.sort().reverse();
}

export async function loadCodexSessions(limit = 50): Promise<Conversation[]> {
  const files = findCodexSessionFiles();
  if (files.length === 0) return [];

  const conversations: Conversation[] = [];
  for (const filePath of files.slice(0, limit)) {
    try {
      const conv = parseCodexSession(filePath);
      if (conv && conv.messages.length > 0) {
        conversations.push(conv);
      }
    } catch (err: any) {
      console.warn(`parseCodexSession failed for ${filePath}: ${err.message}`);
    }
  }
  return conversations;
}

// ─── Core parser ───────────────────────────────────────────────

function parseCodexSession(filePath: string): Conversation | null {
  const content = fs.readFileSync(filePath, 'utf-8');
  const lines = content.split('\n').filter(l => l.trim());
  if (lines.length === 0) return null;

  const messages: Message[] = [];
  let sessionId = path.basename(filePath, '.jsonl');
  let title = 'Untitled';
  let projectPath: string | undefined;
  let modelProvider: string | undefined;
  let createdAt: Date | undefined;
  let updatedAt: Date | undefined;

  for (const line of lines) {
    let parsed: any;
    try { parsed = JSON.parse(line); } catch { continue; }

    const { item, lineType, envelopeType, ts } = unwrapLine(parsed);
    if (ts) {
      if (!createdAt) createdAt = ts;
      updatedAt = ts;
    }

    // ─── Session meta (from any envelope) ───────────────────────
    if (lineType === 'session_meta') {
      sessionId = item.id || sessionId;
      projectPath = item.cwd || projectPath;
      modelProvider = item.model_provider || modelProvider;
      continue;
    }

    // ─── ONLY process response_item lines for messages ──────────
    // This is the canonical source. event_msg lines are duplicates.
    if (envelopeType === 'response_item') {
      // Only text messages (not function_call, not function_call_output)
      if (item.type === 'message' && (item.role === 'user' || item.role === 'assistant')) {
        const raw = extractContentText(item.content);
        if (item.role === 'user') {
          const cleaned = stripTags(raw);
          if (!cleaned) continue; // pure env context, skip
          if (title === 'Untitled') title = extractTitle(cleaned);
          messages.push({ role: 'user', text: cleaned, timestamp: ts });
        } else {
          if (!raw.trim()) continue;
          messages.push({ role: 'assistant', text: raw.trim(), timestamp: ts });
        }
      }
      continue;
    }

    // ─── Bare format (old Codex without envelope) ───────────────
    if (!envelopeType) {
      // Session meta
      if (lineType === 'session_meta') {
        sessionId = item.id || sessionId;
        projectPath = item.cwd || projectPath;
        modelProvider = item.model_provider || modelProvider;
        continue;
      }
      // Bare message with role
      if (item.type === 'message' && (item.role === 'user' || item.role === 'assistant')) {
        const raw = extractContentText(item.content);
        if (item.role === 'user') {
          const cleaned = stripTags(raw);
          if (!cleaned) continue;
          if (title === 'Untitled') title = extractTitle(cleaned);
          messages.push({ role: 'user', text: cleaned, timestamp: ts });
        } else {
          if (!raw.trim()) continue;
          messages.push({ role: 'assistant', text: raw.trim(), timestamp: ts });
        }
        continue;
      }
      // Skip everything else in bare format
      continue;
    }

    // ─── event_msg → skip entirely ──────────────────────────────
    // event_msg contains duplicates of messages + tool noise
    continue;
  }

  if (messages.length === 0) return null;

  return {
    id: sessionId,
    source: 'codex',
    title,
    createdAt,
    updatedAt,
    messages,
    projectPath,
    rawMeta: { modelProvider },
  };
}

// ─── Line unwrapping ───────────────────────────────────────────

function unwrapLine(parsed: any): {
  item: any;
  lineType: string | undefined;
  /** Which envelope format: 'response_item' | 'event_msg' | undefined (bare) */
  envelopeType: string | undefined;
  ts: Date | undefined;
} {
  let item: any;
  let lineType: string | undefined;
  let envelopeType: string | undefined;
  let ts: Date | undefined;

  if (parsed.timestamp && parsed.type && parsed.payload) {
    // RolloutLine envelope: { timestamp, type: "response_item"|"event_msg"|"session_meta", payload }
    lineType = parsed.type;
    envelopeType = parsed.type; // "response_item" or "event_msg"
    item = parsed.payload;
  } else if (parsed.type && parsed.item) {
    lineType = parsed.type;
    envelopeType = parsed.type;
    item = parsed.item;
  } else {
    item = parsed;
    lineType = parsed.type;
    envelopeType = undefined; // bare format
  }

  if (parsed.timestamp) {
    try { ts = new Date(parsed.timestamp); } catch { /* skip */ }
  }

  return { item, lineType, envelopeType, ts };
}

// ─── Tag stripping ─────────────────────────────────────────────

function stripTags(text: string): string {
  return text
    .replace(TAG_RE, '')
    .replace(REQUEST_MARKER_RE, '')
    .trim();
}

function extractTitle(cleanedText: string): string {
  const firstLine = cleanedText.split('\n').map(l => l.trim()).find(l => l.length > 0);
  return firstLine ? firstLine.slice(0, 60) : 'Untitled';
}

// ─── Utility ───────────────────────────────────────────────────

function getCodexHome(): string {
  if (process.env['CODEX_HOME']) return process.env['CODEX_HOME']!;
  return path.join(os.homedir(), '.codex');
}

function walkDir(dir: string, acc: string[]): void {
  let entries: string[];
  try { entries = fs.readdirSync(dir); } catch { return; }
  for (const name of entries) {
    const full = path.join(dir, name);
    let stat: fs.Stats;
    try { stat = fs.statSync(full); } catch { continue; }
    if (stat.isDirectory()) walkDir(full, acc);
    else if (stat.isFile() && name.endsWith('.jsonl')) acc.push(full);
  }
}

function extractContentText(content: any): string {
  if (!content) return '';
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((block: any) => {
        if (typeof block === 'string') return block;
        if (block.type === 'text' || block.type === 'input_text') return block.text || '';
        if (block.type === 'input_image') return '[图片]';
        if (block.text) return block.text;
        return '';
      })
      .filter(Boolean)
      .join('\n');
  }
  if (typeof content === 'object') return JSON.stringify(content);
  return String(content);
}
