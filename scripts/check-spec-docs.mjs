#!/usr/bin/env node
// 仕様（正）の文書（docs/reference/*.md）の「対応する実装」を変えた PR で、
// 文書の更新または PR 本文での確認行（仕様の確認: <文書名>: 変更なし（理由））を求める（#509）。
import { execFileSync } from 'node:child_process';
import console from 'node:console';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';

const STATUS_LINE_RE = /^\s*(?:>\s*)?-\s*\*\*状態\*\*\s*[:：]\s*(.+)$/;
const IMPL_LINE_RE = /^\s*(?:>\s*)?-\s*\*\*対応する実装\*\*\s*[:：]\s*(.+)$/;
const CONFIRM_LINE_RE =
  /^\s*(?:[-*]\s+)?仕様の確認\s*[:：]\s*`?(?:docs\/reference\/)?([A-Za-z0-9._-]+\.md)`?\s*[:：]\s*変更なし\s*(?:（(.+)）|\((.+)\))\s*$/;

/**
 * @typedef {{ docName: string; docPath: string; implPaths: string[] }} SpecDoc
 * @typedef {{ docName: string; docPath: string; matchedFiles: string[] }} MissingSpecDoc
 */

/**
 * パス区切りを `/` に揃え、先頭の `./` を取り除く。
 * @param {string} filePath
 * @returns {string}
 */
export function normalizePath(filePath) {
  return filePath.trim().replace(/\\/g, '/').replace(/^\.\//, '');
}

/**
 * 全角・半角の括弧付き補足（例: `（ApiClient.request）`）を取り除く。
 * 括弧が入れ子になっていても内側から順に取り除く。
 * @param {string} text
 * @returns {string}
 */
export function stripParentheticals(text) {
  let prev = '';
  let current = text;
  while (current !== prev) {
    prev = current;
    current = current.replace(/（[^（）]*）/g, '').replace(/\([^()]*\)/g, '');
  }
  return current;
}

/**
 * docs/reference/*.md の冒頭メタデータを読み取り、「仕様（正）」であれば対応する実装パスを返す。
 * 「説明（参考）」など仕様（正）以外の文書は null を返す。
 * @param {string} docName
 * @param {string} content
 * @returns {SpecDoc | null}
 */
export function parseSpecDoc(docName, content) {
  const lines = content.replace(/\r\n?/g, '\n').split('\n');
  let isSpecSourceOfTruth = false;
  let implRaw = '';

  for (const line of lines) {
    if (/^##\s/.test(line)) {
      break;
    }
    const statusMatch = line.match(STATUS_LINE_RE);
    if (statusMatch) {
      isSpecSourceOfTruth = statusMatch[1].trim().startsWith('仕様（正）');
      continue;
    }
    const implMatch = line.match(IMPL_LINE_RE);
    if (implMatch) {
      implRaw = implMatch[1];
    }
  }

  if (!isSpecSourceOfTruth) {
    return null;
  }

  const cleaned = stripParentheticals(implRaw);
  /** @type {string[]} */
  const implPaths = [];
  for (const match of cleaned.matchAll(/`([^`]+)`/g)) {
    const normalized = normalizePath(match[1]);
    if (normalized) {
      implPaths.push(normalized);
    }
  }

  return {
    docName,
    docPath: `docs/reference/${docName}`,
    implPaths,
  };
}

/**
 * 指定ディレクトリ配下の仕様（正）文書をすべて読み込む。
 * repoRoot を渡した場合、末尾 `/` が無い実在ディレクトリも末尾 `/` 付きに正規化する。
 * @param {string} docsDir
 * @param {string} [repoRoot]
 * @returns {SpecDoc[]}
 */
export function loadSpecDocs(docsDir, repoRoot) {
  const entries = readdirSync(docsDir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.md'))
    .map((entry) => entry.name)
    .sort();

  /** @type {SpecDoc[]} */
  const docs = [];
  for (const fileName of entries) {
    const content = readFileSync(resolve(docsDir, fileName), 'utf8');
    const parsed = parseSpecDoc(fileName, content);
    if (!parsed) {
      continue;
    }
    if (repoRoot) {
      parsed.implPaths = parsed.implPaths.map((implPath) => {
        if (implPath.endsWith('/')) {
          return implPath;
        }
        try {
          if (statSync(resolve(repoRoot, implPath)).isDirectory()) {
            return `${implPath}/`;
          }
        } catch (err) {
          if (/** @type {NodeJS.ErrnoException} */ (err).code !== 'ENOENT') {
            throw err;
          }
        }
        return implPath;
      });
    }
    docs.push(parsed);
  }
  return docs;
}

/**
 * テスト専用ファイルかどうかを判定する。
 * @param {string} filePath
 * @returns {boolean}
 */
export function isTestFile(filePath) {
  const normalized = normalizePath(filePath);
  if (/^e2e\//.test(normalized)) {
    return true;
  }
  if (/(?:^|\/)__tests__\//.test(normalized)) {
    return true;
  }
  return /\.(?:test|spec)\.[cm]?[jt]sx?$/.test(normalized);
}

/**
 * 変更ファイルが仕様文書の「対応する実装」エントリに一致するかを判定する。
 * ディレクトリ（末尾 `/`）は前方一致、ファイルは完全一致。
 * @param {string} filePath
 * @param {string} implPath
 * @returns {boolean}
 */
export function matchesImplPath(filePath, implPath) {
  const normalizedFile = normalizePath(filePath);
  const normalizedImpl = normalizePath(implPath);
  if (normalizedImpl.endsWith('/')) {
    return normalizedFile.startsWith(normalizedImpl);
  }
  return normalizedFile === normalizedImpl;
}

/**
 * PR 本文から「仕様の確認: <文書名>: 変更なし（<理由>）」の確認済み文書名を抽出する。
 * HTML コメントやフェンスドコードブロック内の例は除外し、理由が空の行は認めない。
 * @param {string} prBody
 * @returns {Set<string>}
 */
export function parseConfirmedDocs(prBody) {
  /** @type {Set<string>} */
  const confirmed = new Set();
  if (!prBody) {
    return confirmed;
  }

  const stripped = prBody
    .replace(/\r\n?/g, '\n')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/^```[\s\S]*?^```/gm, '');

  for (const line of stripped.split('\n')) {
    const match = line.match(CONFIRM_LINE_RE);
    if (!match) {
      continue;
    }
    const reason = (match[2] ?? match[3] ?? '').trim();
    if (reason.length > 0) {
      confirmed.add(match[1]);
    }
  }
  return confirmed;
}

/**
 * 変更ファイル一覧と PR 本文から、確認が漏れている仕様（正）文書を抽出する。
 * @param {{ specDocs: SpecDoc[]; changedFiles: string[]; prBody: string }} params
 * @returns {{ ok: boolean; missing: MissingSpecDoc[] }}
 */
export function checkSpecDocs({ specDocs, changedFiles, prBody }) {
  const normalizedFiles = changedFiles.map(normalizePath).filter(Boolean);
  const changedSet = new Set(normalizedFiles);
  const implChangedFiles = normalizedFiles.filter((file) => !isTestFile(file));
  const confirmedDocs = parseConfirmedDocs(prBody);

  /** @type {MissingSpecDoc[]} */
  const missing = [];
  for (const doc of specDocs) {
    const matchedFiles = implChangedFiles.filter((file) =>
      doc.implPaths.some((implPath) => matchesImplPath(file, implPath)),
    );
    if (matchedFiles.length === 0) {
      continue;
    }
    const docUpdated = changedSet.has(doc.docPath);
    const confirmedInBody = confirmedDocs.has(doc.docName);
    if (!docUpdated && !confirmedInBody) {
      missing.push({
        docName: doc.docName,
        docPath: doc.docPath,
        matchedFiles,
      });
    }
  }

  return { ok: missing.length === 0, missing };
}

/**
 * GitHub Actions の ::error:: 形式でエラーメッセージを生成する（1文書1行）。
 * @param {MissingSpecDoc[]} missing
 * @returns {string[]}
 */
export function formatErrorMessages(missing) {
  return missing.map(
    (item) =>
      `::error::仕様（正）文書 ${item.docPath} の対応する実装（${item.matchedFiles.join(', ')}）が変更されています。文書を更新するか、PR 本文に「仕様の確認: ${item.docName}: 変更なし（理由）」と書いてください。`,
  );
}

/**
 * 環境変数（CHANGED_FILES または BASE_SHA / HEAD_SHA）から変更ファイル一覧を取得する。
 * @param {string} repoRoot
 * @returns {string[]}
 */
function resolveChangedFiles(repoRoot) {
  if (process.env.CHANGED_FILES !== undefined) {
    return process.env.CHANGED_FILES.replace(/\r\n?/g, '\n')
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean);
  }
  const baseSha = process.env.BASE_SHA;
  if (baseSha) {
    const headSha = process.env.HEAD_SHA || 'HEAD';
    const diffOut = execFileSync(
      'git',
      ['-c', 'core.quotepath=false', 'diff', '--name-only', '--no-renames', baseSha, headSha],
      { cwd: repoRoot, encoding: 'utf8' },
    );
    return diffOut
      .replace(/\r\n?/g, '\n')
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean);
  }
  throw new Error('CHANGED_FILES または BASE_SHA 環境変数を指定してください。');
}

function main() {
  const repoRoot = process.env.REPO_ROOT ? resolve(process.env.REPO_ROOT) : process.cwd();
  const docsDir = resolve(repoRoot, 'docs/reference');
  const specDocs = loadSpecDocs(docsDir, repoRoot);
  const changedFiles = resolveChangedFiles(repoRoot);
  const prBody = process.env.PR_BODY ?? '';

  const result = checkSpecDocs({ specDocs, changedFiles, prBody });
  if (!result.ok) {
    for (const line of formatErrorMessages(result.missing)) {
      console.error(line);
    }
    process.exit(1);
  }

  console.log(
    `仕様（正）文書の確認 OK（${specDocs.length} 文書を検査、変更ファイル ${changedFiles.length} 件）`,
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    main();
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`::error::仕様（正）文書の確認スクリプトでエラーが発生しました: ${message}`);
    process.exit(2);
  }
}
