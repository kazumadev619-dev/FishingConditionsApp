import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// 仕様の正（docs/reference/ の冒頭「**状態**: 仕様（正）」）と
// ADR-010（docs/adr/010-spec-source-of-truth.md）の「決定」「追記」にある一覧を突き合わせる（#508）。

const REFERENCE_DIR = new URL('../docs/reference/', import.meta.url);
const ADR_010_PATH = new URL('../docs/adr/010-spec-source-of-truth.md', import.meta.url);

// 冒頭のメタデータ引用ブロックで、状態の値が「仕様（正）」で始まる行だけを拾う。
// 「説明（参考）。…（仕様（正））」のような参考文書を誤って拾わないよう先頭一致にする。
const SPEC_STATUS_LINE_RE = /^>\s*-\s*\*\*状態\*\*:\s*仕様（正）(?:$|\s|[。、（(])/;

// ADR-010 のレベル2見出しのうち、「決定」と「追記」の節だけを対象にする。
const TARGET_ADR_HEADING_RE = /^(?:決定|追記)(?:$|\s|[:：（(])/;

// バッククォートで囲まれた docs/reference/ の文書名（`foo.md` または `docs/reference/foo.md`）。
// 別ディレクトリを指すパス（`docs/README.md` や `../adr/005.md` 等）は `/` を含むため拾わない。
const REFERENCE_DOC_NAME_RE = /`(?:docs\/reference\/)?([A-Za-z0-9._-]+\.md)`/g;

function isSpecSourceOfTruth(markdown: string): boolean {
  for (const line of markdown.split(/\r?\n/)) {
    if (/^##\s+/.test(line)) {
      break;
    }
    if (SPEC_STATUS_LINE_RE.test(line)) {
      return true;
    }
  }
  return false;
}

function extractAdr010SpecDocs(markdown: string): Set<string> {
  const docs = new Set<string>();
  let inTargetSection = false;
  let inCodeBlock = false;

  for (const line of markdown.split(/\r?\n/)) {
    if (/^```/.test(line)) {
      inCodeBlock = !inCodeBlock;
      continue;
    }
    if (inCodeBlock) {
      continue;
    }

    const h2Match = /^##\s+(.+)$/.exec(line);
    if (h2Match) {
      inTargetSection = TARGET_ADR_HEADING_RE.test(h2Match[1].trim());
      continue;
    }

    if (!inTargetSection || /^#{1,6}\s+/.test(line)) {
      continue;
    }

    for (const match of line.matchAll(REFERENCE_DOC_NAME_RE)) {
      docs.add(match[1]);
    }
  }

  return docs;
}

function formatSpecDocsMismatch(referenceSpecs: Set<string>, adrSpecs: Set<string>): string {
  const missingInAdr = [...referenceSpecs].filter((name) => !adrSpecs.has(name)).sort();
  const missingInReference = [...adrSpecs].filter((name) => !referenceSpecs.has(name)).sort();

  const lines: string[] = [];
  if (missingInAdr.length > 0) {
    lines.push(`ADR-010 に無い: ${missingInAdr.join(', ')}`);
  }
  if (missingInReference.length > 0) {
    lines.push(`docs/reference/ で「仕様（正）」になっていない: ${missingInReference.join(', ')}`);
  }
  return lines.join('\n');
}

function loadReferenceSpecDocs(): Set<string> {
  const entries = readdirSync(REFERENCE_DIR, { withFileTypes: true });
  const docs = new Set<string>();

  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith('.md')) {
      continue;
    }
    const content = readFileSync(new URL(entry.name, REFERENCE_DIR), 'utf-8');
    if (isSpecSourceOfTruth(content)) {
      docs.add(entry.name);
    }
  }

  return docs;
}

describe('docs/reference/ の仕様（正）と ADR-010 の一覧の整合性（#508）', () => {
  it('docs/reference/ の「仕様（正）」文書と ADR-010 の「決定」「追記」の一覧が一致する', () => {
    const referenceSpecs = loadReferenceSpecDocs();
    const adrSpecs = extractAdr010SpecDocs(readFileSync(ADR_010_PATH, 'utf-8'));

    // パースが壊れて両方とも空集合のまま素通りするのを防ぐ
    expect(
      referenceSpecs.size,
      'docs/reference/ から「仕様（正）」の文書を1件も抽出できなかった',
    ).toBeGreaterThan(0);
    expect(
      adrSpecs.size,
      'ADR-010 の「決定」「追記」から文書を1件も抽出できなかった',
    ).toBeGreaterThan(0);

    const mismatch = formatSpecDocsMismatch(referenceSpecs, adrSpecs);
    expect(mismatch).toBe('');
  });
});

describe('spec-docs パーサーの振る舞い（#508）', () => {
  describe('isSpecSourceOfTruth', () => {
    it('冒頭に「**状態**: 仕様（正）」がある文書を真と判定する', () => {
      const md = [
        '# タイトル',
        '',
        '> - **状態**: 仕様（正）',
        '> - **対応する実装**: `src/lib/`',
        '',
        '## 概要',
      ].join('\n');

      expect(isSpecSourceOfTruth(md)).toBe(true);
    });

    it('「説明（参考）」の文書は同じ行に「仕様（正）」の語があっても偽と判定する', () => {
      const md = [
        '# スコア計算のテストケース表',
        '',
        '> - **状態**: 説明（参考）。期待値の出どころは [scoring-algorithm.md](./scoring-algorithm.md)（仕様（正））',
        '',
        '## 読み方',
      ].join('\n');

      expect(isSpecSourceOfTruth(md)).toBe(false);
    });

    it('最初の ## 見出しより後に書かれた「**状態**: 仕様（正）」は冒頭でないため偽と判定する', () => {
      const md = [
        '# タイトル',
        '',
        '> - **状態**: 説明（参考）',
        '',
        '## 記述例',
        '',
        '> - **状態**: 仕様（正）',
      ].join('\n');

      expect(isSpecSourceOfTruth(md)).toBe(false);
    });
  });

  describe('extractAdr010SpecDocs', () => {
    it('「決定」と「追記」の本文から文書名を抽出し、無関係な節や他ディレクトリのパスは無視する', () => {
      const adr = [
        '# ADR-010',
        '',
        '## 決定',
        '',
        '- 次の文書を仕様（正）とする。',
        '  - `scoring-algorithm.md`、`docs/reference/authentication.md`',
        '',
        '## 理由',
        '',
        '- 参考として `architecture.md` や `api-error-handling.md` を挙げた。',
        '',
        '## 結果',
        '',
        '- `docs/README.md` を更新した。',
        '- 追記（2026-11-23）: `google-maps-api.md` は参考のまま。',
        '',
        '## 補足: 見直すタイミング',
        '',
        '- `api-integration.md` の扱いを確認する。',
        '',
        '## 追記: `observability.md` を「仕様（正）」に足す（2026-11-28）',
        '',
        '上の4文書に `observability.md` を足す。`docs/adr/005-monitoring-platform.md` も参照。',
        '',
        '## 追記（2026-12-01）',
        '',
        '- `new-spec.md` を足す。',
      ].join('\n');

      expect(extractAdr010SpecDocs(adr)).toEqual(
        new Set(['scoring-algorithm.md', 'authentication.md', 'observability.md', 'new-spec.md']),
      );
    });

    it('見出し行にだけ文書名が残り本文から消えた場合は抽出しない', () => {
      const adr = [
        '## 決定',
        '',
        '- `scoring-algorithm.md`',
        '',
        '## 追記: `observability.md` を「仕様（正）」に足す（2026-11-28）',
        '',
        '本文からは消えた。',
      ].join('\n');

      expect(extractAdr010SpecDocs(adr)).toEqual(new Set(['scoring-algorithm.md']));
    });
  });

  describe('formatSpecDocsMismatch', () => {
    it('両方の集合が一致するときは空文字列を返す', () => {
      const a = new Set(['authentication.md', 'observability.md']);
      const b = new Set(['observability.md', 'authentication.md']);

      expect(formatSpecDocsMismatch(a, b)).toBe('');
    });

    it('片側または両側に差分があるときは不足側の文書名をメッセージに出す', () => {
      expect(
        formatSpecDocsMismatch(
          new Set(['authentication.md', 'observability.md']),
          new Set(['authentication.md']),
        ),
      ).toBe('ADR-010 に無い: observability.md');

      expect(
        formatSpecDocsMismatch(
          new Set(['authentication.md']),
          new Set(['authentication.md', 'observability.md']),
        ),
      ).toBe('docs/reference/ で「仕様（正）」になっていない: observability.md');

      expect(formatSpecDocsMismatch(new Set(['a.md', 'b.md']), new Set(['b.md', 'c.md']))).toBe(
        'ADR-010 に無い: a.md\ndocs/reference/ で「仕様（正）」になっていない: c.md',
      );
    });
  });
});
