// ============================================================
// extension.ts — Main entry point for Chat Logger
// Features: full/summary export, auto-sync, token budget
// ============================================================

import * as fs from 'fs';
import * as vscode from 'vscode';
import * as path from 'path';
import { loadCursorConversations } from './providers/cursorProvider';
import { loadClaudeCodeSessions } from './providers/claudeCodeProvider';
import { loadCodexSessions, getCodexSessionsDir, findCodexSessionFiles } from './providers/codexProvider';
import {
  exportToMarkdown,
  renderConversationMarkdown,
  estimateTokens,
  DEFAULT_EXPORT_OPTIONS,
  type ExportOptions,
  type ExportMode,
} from './exporter/markdownExporter';
import type { Conversation } from './providers/types';
import { getExportDir } from './utils/paths';

let outputChannel: vscode.OutputChannel;
let fileWatcher: vscode.FileSystemWatcher | undefined;
let syncWatcher: vscode.FileSystemWatcher | undefined;
let syncDebounce: ReturnType<typeof setTimeout> | undefined;

export function activate(context: vscode.ExtensionContext) {
  outputChannel = vscode.window.createOutputChannel('Chat Logger');
  context.subscriptions.push(outputChannel);

  // Commands
  context.subscriptions.push(
    vscode.commands.registerCommand('chatLogger.exportCursorAgent', () => exportSource('cursor')),
    vscode.commands.registerCommand('chatLogger.exportClaudeCodeSession', () => exportSource('claude')),
    vscode.commands.registerCommand('chatLogger.exportCodexSession', () => exportSource('codex')),
    vscode.commands.registerCommand('chatLogger.exportLatestChat', () => exportLatest()),
    vscode.commands.registerCommand('chatLogger.watchAndAutoExport', () => toggleWatch(context)),
    vscode.commands.registerCommand('chatLogger.syncToOpenclaw', () => syncNow()),
    vscode.commands.registerCommand('chatLogger.runSetup', () => runSetupWizard()),
  );

  outputChannel.appendLine('Chat Logger 已激活 ✅');

  // Auto-start sync watch if configured
  const config = vscode.workspace.getConfiguration('chatLogger');
  const syncPath = config.get<string>('syncFilePath');
  if (syncPath) {
    startSyncWatch(context, syncPath);
  }

  // First-run setup: if no exportDir configured, show wizard
  const exportDir = config.get<string>('exportDir');
  const setupDone = config.get<boolean>('setupDone');
  if (!setupDone && !exportDir) {
    // Small delay so VS Code UI is ready
    setTimeout(() => runSetupWizard(), 1500);
  }
}

export function deactivate() {
  fileWatcher?.dispose();
  syncWatcher?.dispose();
  if (syncDebounce) clearTimeout(syncDebounce);
}

// ─── Export with mode selection ────────────────────────────────

async function exportSource(source: 'cursor' | 'claude' | 'codex'): Promise<void> {
  try {
    let conversations: Conversation[];
    let label: string;

    if (source === 'cursor') {
      vscode.window.showInformationMessage('正在读取 Cursor Agent 对话数据库...');
      conversations = await loadCursorConversations();
      label = 'Cursor Agent';
    } else if (source === 'claude') {
      vscode.window.showInformationMessage('正在扫描 Claude Code 会话文件...');
      conversations = await loadClaudeCodeSessions();
      label = 'Claude Code';
    } else {
      vscode.window.showInformationMessage('正在扫描 Codex 会话文件...');
      conversations = await loadCodexSessions();
      label = 'OpenAI Codex';
    }

    if (conversations.length === 0) {
      vscode.window.showWarningMessage(`未找到 ${label} 对话记录`);
      return;
    }

    const selected = await pickConversation(conversations, label);
    if (!selected) return;

    // Ask export mode
    const mode = await pickExportMode();
    if (!mode) return;

    // Ask token budget
    const budget = await pickTokenBudget();

    const filePath = doExport(selected, mode, budget);
    openFilePrompt(filePath);
  } catch (err: any) {
    vscode.window.showErrorMessage(`导出失败: ${err.message}`);
    outputChannel.appendLine(`Error: ${err.message}`);
  }
}

async function exportLatest(): Promise<void> {
  try {
    const [cursorConvs, claudeConvs, codexConvs] = await Promise.allSettled([
      loadCursorConversations(),
      loadClaudeCodeSessions(),
      loadCodexSessions(),
    ]);

    const cursorResult = cursorConvs.status === 'fulfilled' ? cursorConvs.value : [];
    const claudeResult = claudeConvs.status === 'fulfilled' ? claudeConvs.value : [];
    const codexResult = codexConvs.status === 'fulfilled' ? codexConvs.value : [];

    const everything = [...cursorResult, ...claudeResult, ...codexResult];
    if (everything.length === 0) {
      vscode.window.showWarningMessage('未找到任何对话记录');
      return;
    }

    everything.sort((a, b) => {
      const ta = a.updatedAt?.getTime() || 0;
      const tb = b.updatedAt?.getTime() || 0;
      return tb - ta;
    });

    const mode = await pickExportMode();
    if (!mode) return;

    const budget = await pickTokenBudget();

    const filePath = doExport(everything[0], mode, budget);
    openFilePrompt(filePath);
  } catch (err: any) {
    vscode.window.showErrorMessage(`导出失败: ${err.message}`);
  }
}

// ─── Auto-sync to file ─────────────────────────────────────────

async function syncNow(): Promise<void> {
  const config = vscode.workspace.getConfiguration('chatLogger');
  let syncPath = config.get<string>('syncFilePath');

  if (!syncPath) {
    // Ask user for sync file path
    const result = await vscode.window.showInputBox({
      prompt: '输入同步目标文件路径（每次导出会自动覆盖此文件）',
      placeHolder: '例如: /root/.openclaw/context/latest-codex.md',
      title: '设置自动同步路径',
    });
    if (!result) return;
    syncPath = result;
    await config.update('syncFilePath', syncPath, vscode.ConfigurationTarget.Global);
    outputChannel.appendLine(`Sync path set to: ${syncPath}`);
  }

  const conversations = await loadAllConversations();
  if (conversations.length === 0) {
    vscode.window.showWarningMessage('未找到任何对话记录');
    return;
  }

  // Use configured defaults
  const mode = config.get<ExportMode>('defaultExportMode', 'summary');
  const budget = config.get<number>('tokenBudget', 4000);

  const content = renderConversationMarkdown(conversations[0], {
    ...DEFAULT_EXPORT_OPTIONS,
    mode,
    tokenBudget: budget,
  });

  // Ensure directory exists
  const dir = path.dirname(syncPath);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(syncPath, content, 'utf-8');

  const tokens = estimateTokens(content);
  vscode.window.showInformationMessage(`✅ 已同步到 ${syncPath} (~${tokens.toLocaleString()} tokens)`);
  outputChannel.appendLine(`Synced to ${syncPath} (~${tokens} tokens)`);
}

function startSyncWatch(context: vscode.ExtensionContext, syncPath: string): void {
  // Watch Codex sessions dir for changes
  const codexDir = getCodexSessionsDir();
  if (!fs.existsSync(codexDir)) return;

  syncWatcher = vscode.workspace.createFileSystemWatcher(
    new vscode.RelativePattern(vscode.Uri.file(codexDir), '**/*.jsonl')
  );

  const doSync = async () => {
    try {
      const conversations = await loadCodexSessions();
      if (conversations.length === 0) return;

      const config = vscode.workspace.getConfiguration('chatLogger');
      const mode = config.get<ExportMode>('defaultExportMode', 'summary');
      const budget = config.get<number>('tokenBudget', 4000);

      const content = renderConversationMarkdown(conversations[0], {
        ...DEFAULT_EXPORT_OPTIONS,
        mode,
        tokenBudget: budget,
      });

      const dir = path.dirname(syncPath);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(syncPath, content, 'utf-8');

      const tokens = estimateTokens(content);
      outputChannel.appendLine(`Auto-synced to ${syncPath} (~${tokens} tokens)`);
    } catch (err: any) {
      outputChannel.appendLine(`Auto-sync error: ${err.message}`);
    }
  };

  syncWatcher.onDidChange(() => {
    if (syncDebounce) clearTimeout(syncDebounce);
    syncDebounce = setTimeout(doSync, 10000); // 10s debounce
  });
  syncWatcher.onDidCreate(() => {
    if (syncDebounce) clearTimeout(syncDebounce);
    syncDebounce = setTimeout(doSync, 10000);
  });

  context.subscriptions.push(syncWatcher);
  outputChannel.appendLine(`Auto-sync watching: ${codexDir} → ${syncPath}`);
}

// ─── Auto-watch (Cursor DB) ────────────────────────────────────

function toggleWatch(context: vscode.ExtensionContext): void {
  if (fileWatcher) {
    fileWatcher.dispose();
    fileWatcher = undefined;
    vscode.window.showInformationMessage('Chat Logger: 已停止自动监听');
    outputChannel.appendLine('Auto-watch stopped');
  } else {
    startWatching(context);
    vscode.window.showInformationMessage('Chat Logger: 已开启自动监听');
  }
}

function startWatching(context: vscode.ExtensionContext): void {
  const dbPath = getCursorDbPathSafe();
  if (!dbPath) return;

  const dbUri = vscode.Uri.file(path.dirname(dbPath));
  fileWatcher = vscode.workspace.createFileSystemWatcher(
    new vscode.RelativePattern(dbUri, 'state.vscdb')
  );

  let debounceTimer: ReturnType<typeof setTimeout> | undefined;
  fileWatcher.onDidChange(() => {
    if (debounceTimer) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(async () => {
      try {
        const conversations = await loadCursorConversations();
        if (conversations.length > 0) {
          const config = vscode.workspace.getConfiguration('chatLogger');
          const mode = config.get<ExportMode>('defaultExportMode', 'full');
          const filePath = doExport(conversations[0], mode, 0);
          outputChannel.appendLine(`Auto-exported: ${filePath}`);
        }
      } catch (err: any) {
        outputChannel.appendLine(`Auto-export error: ${err.message}`);
      }
    }, 5000);
  });

  context.subscriptions.push(fileWatcher);
  outputChannel.appendLine('Watching Cursor DB for changes...');
}

// ─── UI helpers ────────────────────────────────────────────────

async function pickExportMode(): Promise<ExportMode | undefined> {
  const items: { label: string; description: string; mode: ExportMode }[] = [
    {
      label: '$(file-text) 完整导出',
      description: '保留所有对话内容',
      mode: 'full',
    },
    {
      label: '$(sparkle) 智能摘要',
      description: '提取目标、进展、当前状态',
      mode: 'summary',
    },
  ];

  const picked = await vscode.window.showQuickPick(items, {
    placeHolder: '选择导出模式',
    title: '导出模式',
  });

  return picked?.mode;
}

async function pickTokenBudget(): Promise<number> {
  const config = vscode.workspace.getConfiguration('chatLogger');
  const defaultBudget = config.get<number>('tokenBudget', 0);

  const items = [
    { label: '不限制', description: '保留全部内容', budget: 0 },
    { label: '2K tokens', description: '~1.5K 字中文', budget: 2000 },
    { label: '4K tokens', description: '~3K 字中文', budget: 4000 },
    { label: '8K tokens', description: '~6K 字中文', budget: 8000 },
    { label: '16K tokens', description: '~12K 字中文', budget: 16000 },
    { label: '32K tokens', description: '~24K 字中文', budget: 32000 },
  ];

  // Pre-select default
  const defaultItem = items.find(i => i.budget === defaultBudget) || items[0];

  const picked = await vscode.window.showQuickPick(items, {
    placeHolder: `选择 Token 预算（当前设置: ${defaultBudget > 0 ? defaultBudget.toLocaleString() : '不限制'}）`,
    title: 'Token 预算控制',
  });

  return picked?.budget ?? 0;
}

function openFilePrompt(filePath: string): void {
  vscode.window.showInformationMessage(`✅ 已导出到 ${filePath}`, '打开文件').then(choice => {
    if (choice === '打开文件') {
      vscode.commands.executeCommand('vscode.open', vscode.Uri.file(filePath));
    }
  });
}

async function pickConversation(
  conversations: Conversation[],
  sourceLabel: string,
): Promise<Conversation | undefined> {
  const items = conversations.map(conv => {
    const timeStr = conv.updatedAt
      ? conv.updatedAt.toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
      : '未知时间';
    const msgCount = conv.messages.length;
    const tokenEst = estimateTokens(conv.messages.map(m => m.text).join('\n'));
    const mode = (conv.rawMeta as any)?.unifiedMode;
    const modeTag = conv.source === 'cursor' && mode
      ? mode === 'agent' ? '[Agent] ' : mode === 'edit' ? '[Edit] ' : '[Chat] '
      : '';
    const label = `${modeTag}[${timeStr}] ${conv.title}`;
    const desc = `${conv.projectPath || ''} • ${msgCount}条 • ~${tokenEst.toLocaleString()} tokens`.replace(/^ • /, '');
    return { label, description: desc, conv };
  });

  const picked = await vscode.window.showQuickPick(items, {
    placeHolder: `选择要导出的 ${sourceLabel} 对话`,
    title: `${sourceLabel} 对话记录`,
  });

  return picked?.conv;
}

// ─── Export core ───────────────────────────────────────────────

function doExport(conv: Conversation, mode: ExportMode, tokenBudget: number): string {
  const config = vscode.workspace.getConfiguration('chatLogger');
  const exportDir = getExportDir(
    config.get<string>('exportDir'),
    vscode.workspace.workspaceFolders?.[0]?.uri.fsPath,
  );

  const options: ExportOptions = {
    includeCodeBlocks: config.get<boolean>('includeCodeBlocks', true),
    includeThinking: config.get<boolean>('includeThinking', false),
    fileNamePattern: config.get<string>('fileNamePattern', '{source}-{date}-{title}'),
    mode,
    tokenBudget,
  };

  return exportToMarkdown(conv, exportDir, options);
}

// ─── Utility ───────────────────────────────────────────────────

async function loadAllConversations(): Promise<Conversation[]> {
  const [cursorConvs, claudeConvs, codexConvs] = await Promise.allSettled([
    loadCursorConversations(),
    loadClaudeCodeSessions(),
    loadCodexSessions(),
  ]);

  const everything: Conversation[] = [
    ...(cursorConvs.status === 'fulfilled' ? cursorConvs.value : []),
    ...(claudeConvs.status === 'fulfilled' ? claudeConvs.value : []),
    ...(codexConvs.status === 'fulfilled' ? codexConvs.value : []),
  ];

  everything.sort((a, b) => {
    const ta = a.updatedAt?.getTime() || 0;
    const tb = b.updatedAt?.getTime() || 0;
    return tb - ta;
  });

  return everything;
}

// ─── First-run Setup Wizard ───────────────────────────────────

async function runSetupWizard(): Promise<void> {
  const config = vscode.workspace.getConfiguration('chatLogger');

  // === Step 1: Export directory ===
  const defaultDir = getDefaultExportDir();
  const dirResult = await vscode.window.showInputBox({
    prompt: '📁 步骤 1/3 — 指定对话记录导出目录',
    value: defaultDir,
    placeHolder: '例如: D:\\chat-logs 或 ~/chat-logs',
    title: 'Chat Logger 初始设置',
    ignoreFocusOut: true,
    validateInput: (val) => {
      if (!val || !val.trim()) return '请输入目录路径';
      return undefined;
    },
  });
  if (!dirResult) return; // cancelled

  await config.update('exportDir', dirResult.trim(), vscode.ConfigurationTarget.Global);

  // === Step 2: Default export mode ===
  const modeItems = [
    { label: '$(sparkle) 智能摘要（推荐）', description: '目标 + 进展 + 当前状态，适合迁移到其他 Agent', mode: 'summary' as ExportMode },
    { label: '$(file-text) 完整导出', description: '保留所有对话内容', mode: 'full' as ExportMode },
  ];
  const modeResult = await vscode.window.showQuickPick(modeItems, {
    placeHolder: '步骤 2/3 — 选择默认导出模式',
    title: 'Chat Logger 初始设置',
  });
  if (!modeResult) return;

  await config.update('defaultExportMode', modeResult.mode, vscode.ConfigurationTarget.Global);

  // === Step 3: Sync file (optional) ===
  const syncResult = await vscode.window.showInputBox({
    prompt: '🔄 步骤 3/3 — 自动同步文件路径（留空跳过）',
    placeHolder: '例如: D:\\nuwa\\.context\\latest.md',
    title: 'Chat Logger 初始设置 — 自动同步（可选）',
    ignoreFocusOut: true,
  });

  if (syncResult && syncResult.trim()) {
    await config.update('syncFilePath', syncResult.trim(), vscode.ConfigurationTarget.Global);
  }

  // Mark setup done
  await config.update('setupDone', true, vscode.ConfigurationTarget.Global);

  const syncMsg = syncResult && syncResult.trim()
    ? `\n🔄 自动同步 → ${syncResult.trim()}`
    : '\n🔄 自动同步 → 未设置（可随时通过命令设置）';

  vscode.window.showInformationMessage(
    `✅ Chat Logger 设置完成！\n📁 导出目录 → ${dirResult.trim()}\n📋 导出模式 → ${modeResult.mode === 'summary' ? '智能摘要' : '完整导出'}${syncMsg}`,
    '打开设置',
    '开始使用',
  ).then(choice => {
    if (choice === '打开设置') {
      vscode.commands.executeCommand('workbench.action.openSettings', 'chatLogger');
    }
  });

  outputChannel.appendLine(`Setup complete: dir=${dirResult.trim()}, mode=${modeResult.mode}, sync=${syncResult?.trim() || '(none)'}`);
}

/** Get a sensible default export directory based on platform */
function getDefaultExportDir(): string {
  const home = require('os').homedir();
  if (process.platform === 'win32') {
    // Suggest D:\chat-logs if D: exists, otherwise fall back
    const fs = require('fs');
    try {
      fs.accessSync('D:\\');
      return 'D:\\chat-logs';
    } catch {
      return require('path').join(home, 'chat-logs');
    }
  }
  return require('path').join(home, 'chat-logs');
}

function getCursorDbPathSafe(): string | undefined {
  try {
    const { getCursorDbPath } = require('./utils/paths');
    return getCursorDbPath();
  } catch {
    return undefined;
  }
}
