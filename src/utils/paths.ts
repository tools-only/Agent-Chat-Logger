// ============================================================
// paths.ts — Resolve platform-specific storage paths
// ============================================================

import * as os from 'os';
import * as path from 'path';
import * as fs from 'fs';

const isMac = process.platform === 'darwin';
const isWin = process.platform === 'win32';
const isLinux = process.platform === 'linux';

/** Cursor's globalStorage directory (contains state.vscdb) */
export function getCursorStorageDir(): string {
  if (isMac) {
    return path.join(os.homedir(), 'Library', 'Application Support', 'Cursor', 'User', 'globalStorage');
  }
  if (isWin) {
    return path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'Cursor', 'User', 'globalStorage');
  }
  // Linux
  return path.join(os.homedir(), '.config', 'Cursor', 'User', 'globalStorage');
}

/** Path to Cursor's state.vscdb */
export function getCursorDbPath(): string {
  return path.join(getCursorStorageDir(), 'state.vscdb');
}

/** Claude Code sessions root directory */
export function getClaudeCodeProjectsDir(): string {
  return path.join(os.homedir(), '.claude', 'projects');
}

/** Find all JSONL session files under ~/.claude/projects/ */
export function findClaudeCodeSessionFiles(): string[] {
  const root = getClaudeCodeProjectsDir();
  if (!fs.existsSync(root)) {
    return [];
  }

  const files: string[] = [];
  _walkDir(root, files);
  return files.sort().reverse(); // newest first
}

function _walkDir(dir: string, acc: string[]): void {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      _walkDir(full, acc);
    } else if (entry.isFile() && entry.name.endsWith('.jsonl')) {
      acc.push(full);
    }
  }
}

/** Resolve export directory from settings or default */
export function getExportDir(configDir: string | undefined, workspaceRoot: string | undefined): string {
  if (configDir && configDir.trim()) {
    return configDir.trim();
  }
  if (workspaceRoot) {
    return path.join(workspaceRoot, 'chat-logs');
  }
  return path.join(os.homedir(), 'chat-logs');
}
