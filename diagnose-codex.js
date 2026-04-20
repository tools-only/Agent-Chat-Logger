// diagnose-codex.js — Codex JSONL 结构诊断工具
// 用法: node diagnose-codex.js [jsonl文件路径]
// 如果不传路径，自动找最新的文件

const fs = require('fs');
const os = require('os');
const path = require('path');

let targetFile = process.argv[2];

if (!targetFile) {
  // 自动找第一个 sessions 文件
  const sessionsDir = path.join(os.homedir(), '.codex', 'sessions');
  if (!fs.existsSync(sessionsDir)) {
    console.error('Sessions dir not found:', sessionsDir);
    process.exit(1);
  }
  const files = [];
  function walk(dir) {
    for (const name of fs.readdirSync(dir)) {
      const full = path.join(dir, name);
      const stat = fs.statSync(full);
      if (stat.isDirectory()) walk(full);
      else if (name.endsWith('.jsonl')) files.push(full);
    }
  }
  walk(sessionsDir);
  files.sort().reverse();
  if (files.length === 0) {
    console.error('No JSONL files found');
    process.exit(1);
  }
  targetFile = files[0];
  console.log(`Auto-selected: ${targetFile}\n`);
}

const content = fs.readFileSync(targetFile, 'utf-8');
const lines = content.split('\n').filter(l => l.trim());

console.log(`Total lines: ${lines.length}\n`);

// 分析前 30 行
const limit = Math.min(30, lines.length);
for (let i = 0; i < limit; i++) {
  let obj;
  try {
    obj = JSON.parse(lines[i]);
  } catch {
    console.log(`--- Line ${i}: PARSE ERROR ---\n`);
    continue;
  }

  // 判断格式
  const hasEnvelope = !!(obj.timestamp && obj.type && obj.payload);
  const hasAltEnvelope = !!(obj.type && obj.item);
  const isBare = !hasEnvelope && !hasAltEnvelope;

  const format = hasEnvelope ? 'RolloutLine' : hasAltEnvelope ? 'AltEnvelope' : 'Bare';

  // 获取实际 item
  let item = obj;
  let lineType = obj.type;
  if (hasEnvelope) {
    item = obj.payload;
    lineType = obj.type;
  } else if (hasAltEnvelope) {
    item = obj.item;
    lineType = obj.type;
  }

  // 简要信息
  const keys = Object.keys(item).join(', ');
  const role = item.role || '-';
  const itemType = item.type || '-';
  const hasContent = !!item.content;
  const hasMessage = !!item.message;

  // 内容预览
  let preview = '';
  if (item.content) {
    const text = extractPreview(item.content);
    preview = text.slice(0, 150);
  } else if (item.message) {
    const text = typeof item.message === 'string' ? item.message : extractPreview(item.message);
    preview = text.slice(0, 150);
  } else if (item.command) {
    preview = 'CMD: ' + String(item.command).slice(0, 100);
  } else if (item.output) {
    preview = 'OUTPUT: ' + String(item.output).slice(0, 100);
  } else if (item.cwd) {
    preview = `cwd=${item.cwd}, model=${item.model_provider || '?'}`;
  }

  console.log(`Line ${i}: [${format}] type=${lineType} | itemKeys=[${keys}] | role=${role} | itemType=${itemType}`);
  if (preview) {
    preview = preview.replace(/\n/g, '\\n');
    console.log(`  → ${preview}`);
  }
  console.log('');
}

function extractPreview(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map(b => {
        if (typeof b === 'string') return b;
        if (b.text) return b.text;
        return '';
      })
      .filter(Boolean)
      .join('\\n')
      .slice(0, 150);
  }
  return JSON.stringify(content).slice(0, 150);
}
