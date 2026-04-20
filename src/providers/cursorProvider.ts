// ============================================================
// cursorProvider.ts — Parse Cursor's SQLite chat/agent database
// Supports: global DB + workspace DBs, Cursor ≤2.6 + 3.0+
// ============================================================

import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import initSqlJs from 'sql.js';
import type { Conversation, Message, CodeBlock } from './types';
import { getCursorStorageDir } from '../utils/paths';

/**
 * Read all conversations from Cursor's state.vscdb files.
 * Scans both the global DB and per-workspace DBs for completeness.
 */
export async function loadCursorConversations(): Promise<Conversation[]> {
  const storageDir = getCursorStorageDir();
  if (!fs.existsSync(storageDir)) {
    throw new Error(`Cursor 数据目录未找到: ${storageDir}`);
  }

  // Initialize sql.js once
  const SQL = await initSqlJs({
    locateFile: (file: string) => path.join(__dirname, file),
  });

  const seenIds = new Set<string>();
  const conversations: Conversation[] = [];

  // ─── 1. Global DB (primary source for ALL conversations) ─────
  const globalDbPath = path.join(storageDir, 'state.vscdb');
  if (fs.existsSync(globalDbPath)) {
    const globalConvs = readDbConversations(SQL, globalDbPath);
    for (const conv of globalConvs) {
      if (!seenIds.has(conv.id)) {
        seenIds.add(conv.id);
        conversations.push(conv);
      }
    }
  }

  // ─── 2. Workspace DBs (for Cursor ≤2.6 or orphaned chats) ───
  const workspaceStorageDir = path.join(path.dirname(storageDir), 'workspaceStorage');
  if (fs.existsSync(workspaceStorageDir)) {
    const wsDirs = fs.readdirSync(workspaceStorageDir, { withFileTypes: true })
      .filter(d => d.isDirectory());

    for (const wsDir of wsDirs) {
      const wsDbPath = path.join(workspaceStorageDir, wsDir.name, 'state.vscdb');
      if (!fs.existsSync(wsDbPath)) continue;

      try {
        const wsConvs = readDbConversations(SQL, wsDbPath);
        // Try to get workspace path for labeling
        const wsJsonPath = path.join(workspaceStorageDir, wsDir.name, 'workspace.json');
        let wsPath: string | undefined;
        if (fs.existsSync(wsJsonPath)) {
          try {
            const wsJson = JSON.parse(fs.readFileSync(wsJsonPath, 'utf-8'));
            wsPath = wsJson.folder;
          } catch { /* ignore */ }
        }

        for (const conv of wsConvs) {
          if (!seenIds.has(conv.id)) {
            seenIds.add(conv.id);
            if (wsPath && !conv.projectPath) {
              conv.projectPath = wsPath;
            }
            conversations.push(conv);
          }
        }
      } catch { /* skip corrupt workspace DBs */ }
    }
  }

  // Sort by updatedAt descending
  conversations.sort((a, b) => {
    const ta = a.updatedAt?.getTime() || a.createdAt?.getTime() || 0;
    const tb = b.updatedAt?.getTime() || b.createdAt?.getTime() || 0;
    return tb - ta;
  });

  return conversations;
}

/**
 * Read conversations from a single state.vscdb file.
 */
function readDbConversations(SQL: any, dbPath: string): Conversation[] {
  const fileBuffer = fs.readFileSync(dbPath);
  const db = new SQL.Database(fileBuffer);

  try {
    const conversations: Conversation[] = [];

    // ─── Try cursorDiskKV table (primary storage) ──────────────
    try {
      const rows = db.exec(
        `SELECT key, value FROM cursorDiskKV WHERE key LIKE 'composerData:%' ORDER BY ROWID DESC`
      );

      if (rows.length > 0 && rows[0].values.length > 0) {
        for (const [key, value] of rows[0].values) {
          try {
            const data = JSON.parse(value as string);
            const conv = parseComposerData(key as string, data);
            if (conv && conv.messages.length > 0) {
              conversations.push(conv);
            }
          } catch { /* skip malformed */ }
        }
      }
    } catch { /* table might not exist in workspace DBs */ }

    // ─── Try ItemTable for Cursor 3.0+ composerHeaders ─────────
    try {
      const headerRows = db.exec(
        `SELECT value FROM ItemTable WHERE key = 'composer.composerHeaders'`
      );
      if (headerRows.length > 0 && headerRows[0].values.length > 0) {
        const headerData = JSON.parse(headerRows[0].values[0][0] as string);
        if (headerData.allComposers) {
          for (const composer of headerData.allComposers) {
            // These are just headers — enrich with mode info
            const existing = conversations.find(c => c.id === composer.composerId);
            if (existing) {
              if (!existing.projectPath && composer.workspaceIdentifier?.uri?.fsPath) {
                existing.projectPath = composer.workspaceIdentifier.uri.fsPath;
              }
            }
          }
        }
      }
    } catch { /* table/key might not exist */ }

    // ─── Try ItemTable for Cursor ≤2.6 composer.composerData ───
    try {
      const legacyRows = db.exec(
        `SELECT value FROM ItemTable WHERE key = 'composer.composerData'`
      );
      if (legacyRows.length > 0 && legacyRows[0].values.length > 0) {
        const legacyData = JSON.parse(legacyRows[0].values[0][0] as string);
        if (legacyData.allComposers) {
          for (const composer of legacyData.allComposers) {
            // These are metadata-only entries, conversations are in cursorDiskKV
            const existing = conversations.find(c => c.id === composer.composerId);
            if (existing) {
              // Enrich with name and mode
              if (composer.name && existing.title === 'Untitled') {
                existing.title = composer.name;
              }
              if (composer.unifiedMode) {
                existing.rawMeta = { ...existing.rawMeta, unifiedMode: composer.unifiedMode };
              }
            }
          }
        }
      }
    } catch { /* ignore */ }

    return conversations;
  } finally {
    db.close();
  }
}

/**
 * Parse a single composerData entry into our Conversation type.
 */
function parseComposerData(key: string, data: any): Conversation | null {
  const composerId = data.composerId || key.replace('composerData:', '');
  const title = data.chatTitle || data.name || extractTitleFromBubbles(data.bubbles) || 'Untitled';
  const mode = data.unifiedMode || (data.isAgentic ? 'agent' : 'chat');

  // Extract bubbles
  const bubbles: any[] = data.bubbles || [];
  if (bubbles.length === 0) return null;

  const messages: Message[] = [];
  for (const bubble of bubbles) {
    const msg = parseBubble(bubble);
    if (msg) {
      messages.push(msg);
    }
  }

  // Extract timestamps
  let createdAt: Date | undefined;
  let updatedAt: Date | undefined;

  if (data.createdAt) {
    createdAt = typeof data.createdAt === 'number'
      ? new Date(data.createdAt)
      : new Date(data.createdAt);
  }
  if (data.lastUpdatedAt) {
    updatedAt = typeof data.lastUpdatedAt === 'number'
      ? new Date(data.lastUpdatedAt)
      : new Date(data.lastUpdatedAt);
  }

  // Fallback: try timestamp from last bubble
  if (!updatedAt) {
    const lastBubble = bubbles[bubbles.length - 1];
    if (lastBubble) {
      updatedAt = extractTimestamp(lastBubble);
    }
  }

  // Token usage
  const tokenUsage = data.tokenCount ? {
    inputTokens: data.tokenCount.inputTokens || 0,
    outputTokens: data.tokenCount.outputTokens || 0,
  } : undefined;

  return {
    id: composerId,
    source: 'cursor',
    title,
    createdAt,
    updatedAt,
    messages,
    tokenUsage,
    projectPath: data.workspaceRoot || data.cwd,
    rawMeta: {
      isAgentic: data.isAgentic,
      unifiedMode: mode,
      forceMode: data.forceMode,
    },
  };
}

function parseBubble(bubble: any): Message | null {
  const bubbleType = bubble.type;

  if (bubbleType === 'user') {
    const text = bubble.text || bubble.rawText || bubble.content || '';
    if (!text.trim()) return null;

    const codeBlocks = extractCodeBlocks(bubble);

    return {
      role: 'user',
      text: cleanText(text),
      timestamp: extractTimestamp(bubble),
      codeBlocks: codeBlocks.length > 0 ? codeBlocks : undefined,
    };
  }

  if (bubbleType === 'ai') {
    let text = bubble.text || bubble.content || bubble.rawText || '';
    if (!text.trim()) return null;

    // Strip Cursor-specific thinking/action tags
    text = stripCursorMarkup(text);

    const thinking = extractThinkingContent(bubble);
    const codeBlocks = extractCodeBlocks(bubble);

    return {
      role: 'assistant',
      text: cleanText(text),
      timestamp: extractTimestamp(bubble),
      codeBlocks: codeBlocks.length > 0 ? codeBlocks : undefined,
      thinkingContent: thinking || undefined,
    };
  }

  // Skip system/tool bubbles
  return null;
}

/** Extract code blocks from bubble's codeBlocks array or attached files */
function extractCodeBlocks(bubble: any): CodeBlock[] {
  const blocks: CodeBlock[] = [];

  if (Array.isArray(bubble.codeBlocks)) {
    for (const cb of bubble.codeBlocks) {
      if (cb.content) {
        blocks.push({
          language: cb.languageId || detectLanguageFromUri(cb.uri),
          code: cb.content,
          filePath: cb.uri?.path || cb.uri?._fsPath,
        });
      }
    }
  }

  if (Array.isArray(bubble.suggestedCodeBlocks)) {
    for (const sb of bubble.suggestedCodeBlocks) {
      if (sb.code || sb.content) {
        blocks.push({
          language: sb.languageId || detectLanguageFromUri(sb.uri),
          code: sb.code || sb.content,
          filePath: sb.uri?.path || sb.uri?._fsPath,
        });
      }
    }
  }

  return blocks;
}

function detectLanguageFromUri(uri: any): string {
  if (!uri) return '';
  const p = uri.path || uri._fsPath || '';
  const ext = path.extname(p).toLowerCase();
  const map: Record<string, string> = {
    '.ts': 'typescript', '.tsx': 'typescript', '.js': 'javascript', '.jsx': 'javascript',
    '.py': 'python', '.rs': 'rust', '.go': 'go', '.java': 'java', '.c': 'c', '.cpp': 'cpp',
    '.css': 'css', '.html': 'html', '.json': 'json', '.yaml': 'yaml', '.yml': 'yaml',
    '.md': 'markdown', '.sql': 'sql', '.sh': 'bash', '.toml': 'toml',
  };
  return map[ext] || '';
}

function extractTimestamp(bubble: any): Date | undefined {
  const t =
    bubble.timingInfo?.clientEndTime ||
    bubble.timingInfo?.clientSettleTime ||
    bubble.timingInfo?.clientRpcSendTime ||
    bubble.timestamp;
  if (!t) return undefined;
  return typeof t === 'number' ? new Date(t) : new Date(t);
}

function extractTitleFromBubbles(bubbles: any[]): string {
  if (!bubbles || bubbles.length === 0) return 'Untitled';
  const firstUser = bubbles.find((b: any) => b.type === 'user');
  if (!firstUser) return 'Untitled';
  const text = firstUser.text || firstUser.rawText || '';
  const firstLine = text.split('\n')[0].trim();
  return firstLine.length > 60 ? firstLine.slice(0, 60) + '…' : firstLine;
}

function stripCursorMarkup(text: string): string {
  return text
    .replace(/[\u2B00-\u2BFF\u2300-\u23FF\u25A0-\u25FF\u2600-\u26FF\u2700-\u27BF]Thought[\u2B00-\u2BFF\u2300-\u23FF\u25A0-\u25FF\u2600-\u26FF\u2700-\u27BF][\s\S]*?[\u2B00-\u2BFF]\/Thought[\u2B00-\u2BFF\u2300-\u23FF\u25A0-\u25FF\u2600-\u26FF\u2700-\u27BF]/g, '')
    .replace(/[\u2B00-\u2BFF\u2300-\u23FF\u25A0-\u25FF\u2600-\u26FF\u2700-\u27BF]Action[\u2B00-\u2BFF\u2300-\u23FF\u25A0-\u25FF\u2600-\u26FF\u2700-\u27BF][\s\S]*?[\u2B00-\u2BFF]\/Action[\u2B00-\u2BFF\u2300-\u23FF\u25A0-\u25FF\u2600-\u26FF\u2700-\u27BF]/g, '')
    .replace(/[\u2B00-\u2BFF\u2300-\u23FF\u25A0-\u25FF\u2600-\u26FF\u2700-\u27BF]RawAction[\u2B00-\u2BFF\u2300-\u23FF\u25A0-\u25FF\u2600-\u26FF\u2700-\u27BF][\s\S]*?[\u2B00-\u2BFF]\/RawAction[\u2B00-\u2BFF\u2300-\u23FF\u25A0-\u25FF\u2600-\u26FF\u2700-\u27BF]/g, '')
    .trim();
}

function extractThinkingContent(bubble: any): string | undefined {
  if (Array.isArray(bubble.allThinkingBlocks) && bubble.allThinkingBlocks.length > 0) {
    return bubble.allThinkingBlocks.join('\n');
  }
  if (bubble.thinking) {
    return bubble.thinking;
  }
  return undefined;
}

function cleanText(text: string): string {
  return text
    .replace(/<[^>]+>/g, '')
    .trim();
}
