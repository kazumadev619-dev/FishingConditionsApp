import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, readdirSync, readFileSync, readlinkSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadSpecDocs } from './check-spec-docs.mjs';

// エージェント向けの文章に書いていた決まりのうち、機械で確かめられるもの。
const root = resolve(import.meta.dirname, '..');
const read = (path: string) => readFileSync(resolve(root, path), 'utf8');
const listFiles = (dir: string, accept: (name: string) => boolean): string[] =>
  readdirSync(resolve(root, dir), { withFileTypes: true }).flatMap((entry) => {
    const path = `${dir}/${entry.name}`;
    if (entry.isDirectory()) return listFiles(path, accept);
    return accept(entry.name) ? [path] : [];
  });
const isMarkdown = (name: string) => name.endsWith('.md');

describe('複数エージェントの共有構成（ADR-013）', () => {
  it.each([
    ['CLAUDE.md', 'AGENTS.md'],
    ['.claude/skills', '../.agents/skills'],
    ['.claude/hooks', '../.agents/hooks'],
  ])('%s は %s へのシンボリックリンク', (link, target) => {
    expect(lstatSync(resolve(root, link)).isSymbolicLink()).toBe(true);
    expect(readlinkSync(resolve(root, link))).toBe(target);
  });

  it('.claude/agents/pr-verifier.md は本体を読ませるだけで、本文を複製しない', () => {
    const body = read('.claude/agents/pr-verifier.md')
      .replace(/^---[\s\S]*?\n---\n/, '')
      .trim();
    expect(body.split('\n')).toHaveLength(1);
    expect(body).toContain('.agents/agents/pr-verifier.md');
  });
});

describe('索引と仕様文書の対応する実装', () => {
  // docs/README.md は人向けの地図。エージェントには読ませず、判断の入口は AGENTS.md と skill に置く
  it('エージェントの指示は docs/README.md を参照しない', () => {
    const instructions = [
      'AGENTS.md',
      ...listFiles('.agents/skills', isMarkdown),
      ...listFiles('.agents/agents', isMarkdown),
      ...listFiles('.agents/hooks', () => true),
      ...listFiles('docs/agents', isMarkdown),
    ];
    // 対象が空振りしていないこと（置き場所が変わったときに気づく）
    expect(instructions).toEqual(
      expect.arrayContaining([
        'AGENTS.md',
        '.agents/skills/maintain-verification/SKILL.md',
        '.agents/agents/pr-verifier.md',
        '.agents/hooks/command_guard.py',
        'docs/agents/domain.md',
      ]),
    );
    // docs/README(.md)（拡張子なしも）、docs/ へのリンク、docs/agents からの ../README.md。
    // 別リポジトリの fishing-infra/docs/README.md のような前置きつきは参照とみなさない
    const readme = /(?<![\w./-])(?:\.{1,2}\/)*docs\/README(?:\.md)?(?![\w.-])/;
    const docsDirLink = /\]\((?:\.{1,2}\/|\/)*docs\/?[#)]/;
    const upLink = /\]\((?:\.{1,2}\/)+README(?:\.md)?[#)]/;
    const refs = instructions.filter((path) => {
      const text = read(path);
      return (
        readme.test(text) ||
        docsDirLink.test(text) ||
        (path.startsWith('docs/agents/') && upLink.test(text))
      );
    });
    expect(refs).toEqual([]);
  });

  it('guides・reference・perf・adr の文書は docs/README.md から辿れる', () => {
    const index = read('docs/README.md');
    const missing = ['guides', 'reference', 'perf', 'adr'].flatMap((dir) =>
      readdirSync(resolve(root, 'docs', dir))
        .filter((name) => name.endsWith('.md'))
        .map((name) => `${dir}/${name}`)
        .filter((path) => !index.includes(path)),
    );
    expect(missing).toEqual([]);
  });

  it('仕様（正）の「対応する実装」のパスは実在する', () => {
    const docs = loadSpecDocs(resolve(root, 'docs/reference'), root);
    expect(docs.length).toBeGreaterThan(0);
    const missing = docs.flatMap((doc) =>
      doc.implPaths
        .filter((path) => !existsSync(resolve(root, path)))
        .map((path) => `${doc.docName}: ${path}`),
    );
    expect(missing).toEqual([]);
  });
});

describe('秘密のファイルを追跡しない', () => {
  // .env.example と、sops で暗号化した *.enc.yaml は追跡してよい
  const SECRET_FILE = /^(\.env(\.(?!example$).*)?|.*\.key|.*_rsa|.*kubeconfig.*)$/;

  it('追跡中のファイルに .env・*.key・*_rsa・kubeconfig が無い', () => {
    const tracked = execFileSync('git', ['ls-files'], { cwd: root, encoding: 'utf8' }).split('\n');
    expect(tracked.filter((path) => SECRET_FILE.test(basename(path)))).toEqual([]);
  });

  it.each(['.env', '.env.local', 'server.key', 'deploy_rsa', 'kubeconfig'])(
    '%s は .gitignore で追跡の対象外',
    (name) => {
      expect(() =>
        execFileSync('git', ['check-ignore', '--no-index', '-q', name], { cwd: root }),
      ).not.toThrow();
    },
  );
});
