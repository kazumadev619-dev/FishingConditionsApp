#!/usr/bin/env node
// docs/agents/triage-labels.md の表の右列が、実在するラベルか「(not created)」であることを確かめる。
//   gh label list --limit 200 --json name --jq '.[].name' | node scripts/check-triage-labels.mjs
import console from 'node:console';
import { readFileSync } from 'node:fs';
import process from 'node:process';
import { text } from 'node:stream/consumers';
import { pathToFileURL } from 'node:url';

/**
 * @param {string} markdown
 * @param {string[]} existing
 * @returns {string[]} エラーの一覧
 */
export function checkTriageLabels(markdown, existing) {
  // 左列がバッククォートで囲んだロール名の行
  const cells = markdown
    .split('\n')
    .filter((line) => /^\|\s*`[^`]+`\s*\|/.test(line))
    .map((line) => line.split('|')[2].trim());
  if (cells.length === 0) return ['triage ラベルの表を読めない'];
  return cells.flatMap((cell) => {
    if (cell.startsWith('(not created)')) return [];
    const label = cell.match(/^`([^`]+)`$/)?.[1];
    if (!label) return [`右列は \`ラベル名\` か (not created) で書く: ${cell}`];
    return existing.includes(label) ? [] : [`ラベル ${label} がリポジトリに無い`];
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  // readFileSync(0) は、非ブロッキングのパイプでまだ届いていないと EAGAIN で落ちる
  const existing = (await text(process.stdin)).split('\n').filter(Boolean);
  const errors = checkTriageLabels(readFileSync('docs/agents/triage-labels.md', 'utf8'), existing);
  for (const error of errors) console.error(`::error::docs/agents/triage-labels.md: ${error}`);
  if (errors.length > 0) process.exit(1);
}
