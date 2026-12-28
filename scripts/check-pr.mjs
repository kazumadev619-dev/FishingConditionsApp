#!/usr/bin/env node
// PR のベース・issue の閉じ方・追加要件の掲載を確かめる。
// 本文は env: で受け取る（run: に ${{ }} で埋め込まない）。
import console from 'node:console';
import { readFileSync } from 'node:fs';
import process from 'node:process';
import { pathToFileURL } from 'node:url';
import { isTestFile, matchesImplPath } from './check-spec-docs.mjs';

const CLOSE = String.raw`\b(?:close[sd]?|fix(?:es|ed)?|resolve[sd]?)\b:?\s+#\d+`;
const CLOSE_RE = new RegExp(CLOSE, 'i');
// 1つのキーワードに番号を並べた形（`Closes #1 #2` / `Closes #1, #2`）
const SHARED_KEYWORD_RE = new RegExp(String.raw`${CLOSE}(?:\s*,\s*|\s+)#\d+`, 'i');

// Markdown のコードブロック（字下げと ~~~ を含む）
const FENCE_RE = /^[ \t]*(```|~~~)[^\n]*\n[\s\S]*?^[ \t]*\1[`~]*[ \t]*$/gm;
// テストか CI のガード。hook の本体はどちらでもない（issue-delivery の「回帰テストや CI ガードを書いたら」）
const GUARD_RE =
  /(?:^|\/)test_[^/]*\.py$|^\.github\/workflows\/|^scripts\/check-[^/]*\.(?:mjs|sh)$/;
const STORY_RE = /\.stories\.tsx?$/;
const IMAGE_RE = /!\[[^\]]*\]\(\s*[^\s)\n][^)\n]*\)|<img\b[^>]*\ssrc\s*=/i;

/**
 * testing-policy.md の 7節の表から、高リスク箇所のパスを役割ごとに取り出す。
 * ①②④ は mutation、③ は seed。
 * @param {string} policy
 */
export function highRiskPaths(policy) {
  const section = policy.split(/^## 7\./m)[1]?.split(/^### /m)[0] ?? '';
  /** @type {{ mutation: string[]; seed: string[] }} */
  const paths = { mutation: [], seed: [] };
  for (const line of section.split('\n')) {
    const row = line.match(/^\|\s*([①②③④])[^|]*\|(.+)\|\s*$/);
    if (!row) continue;
    const target = row[1] === '③' ? paths.seed : paths.mutation;
    target.push(...[...row[2].matchAll(/`([^`]+)`/g)].map((m) => m[1]));
  }
  if (paths.mutation.length === 0 || paths.seed.length === 0) {
    throw new Error('testing-policy.md の 7節から高リスク箇所の表を読めない');
  }
  return paths;
}

/**
 * @param {{ base: string; head: string; body: string; changedFiles: string[]; policy: string; isBot?: boolean; fromFork?: boolean }} pr
 * @returns {{ errors: string[]; warnings: string[] }}
 */
export function checkPr({
  base,
  head,
  body,
  changedFiles,
  policy,
  isBot = false,
  fromFork = false,
}) {
  const errors = [];
  const warnings = [];
  const visible = body.replace(/\r\n?/g, '\n').replace(/<!--[\s\S]*?-->/g, '');
  const unfenced = visible.replace(FENCE_RE, '');
  const prose = unfenced.replace(/`[^`\n]*`/g, '');

  if (base === 'main') {
    if (head !== 'develop' || fromFork) {
      errors.push('PR のベースは develop にする。main 向けは head が develop の昇格 PR だけ');
    }
    if (prose.split('\n').some((line) => SHARED_KEYWORD_RE.test(line))) {
      errors.push('issue は番号ごとにキーワードを付ける（Closes #1 / Closes #2）');
    }
    return { errors, warnings };
  }
  if (base === 'develop' && CLOSE_RE.test(prose)) {
    warnings.push(
      'develop へのマージでは issue は閉じない。Refs #N と書き、Closes は昇格 PR で付ける',
    );
  }
  if (isBot) return { errors, warnings };

  // テンプレートのチェック欄と見出しにも語が出るので、掲載とはみなさない
  const withoutTemplate = (text) =>
    text
      .split('\n')
      .filter((line) => !/^\s*(?:- \[[ xX]\]|#{1,6}\s)/.test(line))
      .join('\n');
  // 結果の貼り付けはコードブロックでもよい。書き手の宣言（対象外・出典）はコードブロックの外だけ見る
  const written = withoutTemplate(visible);
  const stated = withoutTemplate(unfenced);
  const optedOut = (label) =>
    new RegExp(
      String.raw`^\s*(?:[-*]\s+)?${label}\s*[:：]\s*対象外\s*[（(]\s*[^\s（()）][^（()）\n]*[）)]`,
      'm',
    ).test(stated);

  const { mutation, seed } = highRiskPaths(policy);
  const sources = changedFiles.filter((file) => !isTestFile(file));
  const touches = (paths) =>
    sources.some((file) => paths.some((path) => matchesImplPath(file, path)));
  const highRiskOptOut = optedOut('高リスク追加要件');
  const hasMutationResult = /KILLED/.test(written);

  const risky = touches(mutation) && !highRiskOptOut;
  const guards = changedFiles.some((file) => isTestFile(file) || GUARD_RE.test(file));
  if (risky && !hasMutationResult) {
    errors.push(
      '高リスク箇所を変えたので、mutate.py の結果（KILLED の行）を本文に載せる。対象外なら「高リスク追加要件: 対象外（理由）」',
    );
  }
  if (guards && !optedOut('変異テスト') && !hasMutationResult) {
    errors.push(
      'テストや CI のガードを変えたので、mutate.py の結果（KILLED の行）を本文に載せる。対象外なら「変異テスト: 対象外（理由）」',
    );
  }
  if (risky && !/反証テスト/.test(stated)) {
    errors.push('反証テストを誰が書いたかを本文に書く（testing-policy 7節）');
  }
  if (touches(seed) && !highRiskOptOut && !/verify-seed-rerun/.test(written)) {
    errors.push('`bash scripts/verify-seed-rerun.sh` の結果を本文に載せる（testing-policy 7節）');
  }
  const touchesStories = changedFiles.some((file) => STORY_RE.test(file));
  const proseStated = stated.replace(/`[^`\n]*`/g, '');
  if (touchesStories && !optedOut('スクリーンショット') && !IMAGE_RE.test(proseStated)) {
    errors.push(
      '*.stories.tsx を変えたので、Storybook のスクリーンショットを本文に貼る。不要なら「スクリーンショット: 対象外（理由）」',
    );
  }
  return { errors, warnings };
}

function main() {
  const { BASE_REF, HEAD_REF, PR_BODY, CHANGED_FILES, PR_AUTHOR_TYPE } = process.env;
  const { HEAD_REPO, GITHUB_REPOSITORY } = process.env;
  if (!BASE_REF || !HEAD_REF || CHANGED_FILES === undefined) {
    throw new Error('BASE_REF・HEAD_REF・CHANGED_FILES を指定する');
  }
  const { errors, warnings } = checkPr({
    base: BASE_REF,
    head: HEAD_REF,
    body: PR_BODY ?? '',
    changedFiles: CHANGED_FILES.split('\n').filter(Boolean),
    policy: readFileSync('docs/guides/testing-policy.md', 'utf8'),
    isBot: PR_AUTHOR_TYPE === 'Bot',
    // 分からないときは fork とみなす（main 向けを昇格として通さない）
    fromFork: !HEAD_REPO || HEAD_REPO !== GITHUB_REPOSITORY,
  });
  for (const warning of warnings) console.log(`::warning::${warning}`);
  for (const error of errors) console.error(`::error::${error}`);
  if (errors.length > 0) process.exit(1);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
