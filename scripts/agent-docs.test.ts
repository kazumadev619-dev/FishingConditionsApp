import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, readdirSync, readFileSync, readlinkSync } from 'node:fs';
import { basename, posix, resolve } from 'node:path';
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

// docs/README.md（と docs/ へのリンク）への参照かを判定する。参照禁止テスト用。
// - 本文の `docs/README(.md)`: 別リポジトリの fishing-infra/docs/README.md や、文末のピリオドを区別する
// - リンクの宛先（インライン・参照定義・<...>）と ./ ../ で始まる語は、そのファイルの場所から解いて、
//   docs/README か docs そのものになるかを見る（check-doc-links.mjs と同じく、先頭の / はリポジトリ直下）
function referencesDocsReadme(path: string, text: string): boolean {
  if (/(?<![\w./-])(?:\.{1,2}\/|\/)*docs\/README(?:\.md)?(?![\w-]|\.\w)/.test(text)) return true;
  const targets = [
    ...[...text.matchAll(/\]\(\s*<?([^\s)>]+)/g)].map((m) => m[1]),
    ...[...text.matchAll(/^ {0,3}\[[^\]]+\]:\s*<?([^\s>]+)/gm)].map((m) => m[1]),
    ...[...text.matchAll(/<([^\s<>]+)>/g)].map((m) => m[1]),
    ...[...text.matchAll(/(?<![\w./-])((?:\.{1,2}\/)+[\w./-]*)/g)].map((m) => m[1]),
  ];
  return targets.some((raw) => {
    const target = raw.split(/[#?]/)[0].replace(/[.,]+$/, '');
    if (!target || /^[a-z][a-z0-9+.-]*:/i.test(target)) return false;
    const resolved = target.startsWith('/')
      ? posix.normalize(target.slice(1))
      : posix.join(posix.dirname(path), target);
    const normalized = resolved.replace(/\/+$/, '').replace(/\.md$/, '');
    return normalized === 'docs' || normalized === 'docs/README';
  });
}

describe('referencesDocsReadme（参照禁止テストの判定）', () => {
  it.each([
    ['AGENTS.md', 'See docs/README.md.'],
    ['AGENTS.md', '索引は `docs/README.md`'],
    ['AGENTS.md', '索引は docs/README を見る'],
    ['AGENTS.md', '[索引](/docs/README.md)'],
    ['AGENTS.md', '`/docs/README.md` を読む'],
    ['AGENTS.md', '[索引](/docs/)'],
    ['AGENTS.md', '[x]: docs/'],
    ['AGENTS.md', '[x]: docs/README.md "title"'],
    ['AGENTS.md', '<docs/>'],
    ['.agents/skills/a/SKILL.md', '[索引](../../../docs/)'],
    ['.agents/skills/a/SKILL.md', '[索引](../../../docs/README.md "t")'],
    ['docs/agents/domain.md', '[x](../README.md)'],
    ['docs/agents/domain.md', '[x](../README.md "title")'],
    ['docs/agents/domain.md', '[x]: ../README.md'],
    ['docs/agents/domain.md', '[x]: <../README.md>'],
    ['docs/agents/domain.md', '`../README.md` を見る'],
    ['docs/agents/domain.md', '[x](../)'],
    ['docs/agents/domain.md', '[x](../README.md#top)'],
  ])('%s の「%s」は参照とみなす', (path, text) => {
    expect(referencesDocsReadme(path, text)).toBe(true);
  });

  it.each([
    ['AGENTS.md', 'fishing-infra/docs/README.md を見る'],
    ['AGENTS.md', 'docs/README.mdx'],
    ['AGENTS.md', '`docs/` の guides・reference・perf'],
    ['docs/agents/domain.md', '[リポジトリの README](../../README.md)'],
    ['docs/agents/domain.md', '[同階層](./README.md)'],
    ['docs/agents/domain.md', '[x]: README.md'],
    ['docs/agents/domain.md', '`../../README.md`'],
    ['.agents/skills/a/SKILL.md', '[x](../README.md)'],
  ])('%s の「%s」は参照とみなさない', (path, text) => {
    expect(referencesDocsReadme(path, text)).toBe(false);
  });
});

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
      '.agents/hooks.json',
      ...listFiles('.agents/skills', isMarkdown),
      ...listFiles('.agents/agents', isMarkdown),
      ...listFiles('.agents/hooks', (name) => /\.(py|json|sh|md)$/.test(name)),
      ...listFiles('docs/agents', isMarkdown),
    ];
    // 対象が空振りしていないこと（置き場所が変わったときに気づく）
    expect(instructions).toEqual(
      expect.arrayContaining([
        'AGENTS.md',
        '.agents/skills/maintain-verification/SKILL.md',
        '.agents/agents/pr-verifier.md',
        '.agents/hooks/command_guard.py',
      ]),
    );
    const refs = instructions.filter((path) => referencesDocsReadme(path, read(path)));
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
  const SECRET_FILE =
    /^(\.env(\.(?!example$).*)?|.*\.key|.*_rsa|.*\.p12|.*\.pfx|id_ed25519|.*kubeconfig.*)$/i;

  it('追跡中のファイルに .env・*.key・*_rsa・*.p12・*.pfx・id_ed25519・kubeconfig が無い', () => {
    const tracked = execFileSync('git', ['ls-files'], { cwd: root, encoding: 'utf8' }).split('\n');
    expect(tracked.filter((path) => SECRET_FILE.test(basename(path)))).toEqual([]);
  });

  const SECRET_EXAMPLES = [
    '.env',
    '.ENV',
    '.env.local',
    '.env.production',
    '.env.example.prod',
    '.ENV.PRODUCTION',
    'server.key',
    'SERVER.KEY',
    'deploy_rsa',
    'DEPLOY_RSA',
    'bundle.p12',
    'BUNDLE.P12',
    'bundle.pfx',
    'BUNDLE.PFX',
    'id_ed25519',
    'ID_ED25519',
    'kubeconfig',
    'KUBECONFIG',
  ];

  it.each(SECRET_EXAMPLES)('%s は追跡の検査に掛かる', (name) => {
    expect(SECRET_FILE.test(name)).toBe(true);
  });

  it.each(SECRET_EXAMPLES)('%s は .gitignore で追跡の対象外', (name) => {
    expect(() =>
      execFileSync('git', ['check-ignore', '--no-index', '-q', name], { cwd: root }),
    ).not.toThrow();
  });

  it('.env.example は追跡してよい', () => {
    expect(SECRET_FILE.test('.env.example')).toBe(false);
    // check-ignore は、無視しないパスのとき終了コード 1
    expect(() =>
      execFileSync('git', ['check-ignore', '--no-index', '-q', '.env.example'], { cwd: root }),
    ).toThrow();
  });
});
