import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = resolve(import.meta.dirname, '..');
const ALLOWED_LAYERS = new Set(['ui', 'atoms', 'molecules', 'organisms']);
// Biome 整形（2スペース字下げ）前提で、meta ブロック直下の title だけを見る
const META_BLOCK_RE = /^const meta\b[\s\S]*?^\}[ \t]*(?:satisfies\b[^;\n]*)?;/m;
const META_TITLE_RE = /^ {2}title:\s*['"]([^'"]+)['"]/m;

function toPascalCase(name: string): string {
  return name
    .split(/[-_]+/)
    .filter(Boolean)
    .map((part) => part[0].toUpperCase() + part.slice(1))
    .join('');
}

/**
 * docs/guides/development.md の Storybook 規約に基づき、ファイルパスから期待される title を返す。
 * 配置が規約外なら null を返す。
 */
function expectedStoryTitle(relPath: string): string | null {
  const normalized = relPath.replace(/\\/g, '/');
  const match = normalized.match(/^src\/components\/([^/]+)\/(.+)\.stories\.tsx$/);
  if (!match) return null;

  const [, layer, rest] = match;
  if (!ALLOWED_LAYERS.has(layer)) return null;

  const segments = rest.split('/');
  if (segments.length === 1) {
    return `${layer}/${toPascalCase(segments[0])}`;
  }

  // フォルダ形式は organisms/<FolderName>/ 配下のみ許可
  if (layer === 'organisms' && segments.length === 2) {
    const [folder, file] = segments;
    const folderTitle = toPascalCase(folder);
    const component = toPascalCase(file);
    if (file === 'index' || component.toLowerCase() === folderTitle.toLowerCase()) {
      return `organisms/${folderTitle}`;
    }
    return `organisms/${folderTitle}/${component}`;
  }

  return null;
}

function validateStoryFile(relPath: string, content: string): string[] {
  const errors: string[] = [];
  const expected = expectedStoryTitle(relPath);
  if (!expected) {
    errors.push(
      `${relPath}: stories は src/components/{ui,atoms,molecules,organisms}/ 配下に *.stories.tsx で置く`,
    );
    return errors;
  }

  const metaBlock = content.match(META_BLOCK_RE)?.[0];
  const titleMatch = metaBlock?.match(META_TITLE_RE);
  if (!titleMatch) {
    errors.push(`${relPath}: meta に title: '${expected}' を明示する`);
    return errors;
  }

  if (titleMatch[1] !== expected) {
    errors.push(`${relPath}: title は '${expected}' にそろえる（現在: '${titleMatch[1]}'）`);
  }

  return errors;
}

function findStoryFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...findStoryFiles(full));
    } else if (/\.stories\.tsx?$/.test(entry.name)) {
      results.push(relative(root, full).replace(/\\/g, '/'));
    }
  }
  return results;
}

const makeMeta = (title: string) => `const meta = {\n  title: '${title}',\n};\n`;

describe('Storybook の配置と title 規約（docs/guides/development.md）', () => {
  it('リポジトリ内のすべての stories が配置と title の規約を満たす', () => {
    const files = findStoryFiles(resolve(root, 'src'));
    expect(files.length).toBeGreaterThan(0);

    const violations = files.flatMap((file) =>
      validateStoryFile(file, readFileSync(resolve(root, file), 'utf8')),
    );
    expect(violations).toEqual([]);
  });

  it.each([
    ['src/components/ui/button.stories.tsx', 'ui/Button'],
    ['src/components/ui/password-requirements.stories.tsx', 'ui/PasswordRequirements'],
    ['src/components/atoms/ScoreBadge.stories.tsx', 'atoms/ScoreBadge'],
    ['src/components/molecules/ErrorNotice.stories.tsx', 'molecules/ErrorNotice'],
    ['src/components/organisms/AppHeader.stories.tsx', 'organisms/AppHeader'],
    ['src/components/organisms/FavoritesModal/index.stories.tsx', 'organisms/FavoritesModal'],
    [
      'src/components/organisms/FavoritesModal/FavoritesModal.stories.tsx',
      'organisms/FavoritesModal',
    ],
    ['src/components/organisms/favorites-modal/index.stories.tsx', 'organisms/FavoritesModal'],
    [
      'src/components/organisms/LocationSearchTabs/FavoriteTab.stories.tsx',
      'organisms/LocationSearchTabs/FavoriteTab',
    ],
  ])('%s の期待 title は %s', (relPath, expected) => {
    expect(expectedStoryTitle(relPath)).toBe(expected);
    expect(validateStoryFile(relPath, makeMeta(expected))).toEqual([]);
  });

  it.each([
    'src/components/providers/auth-provider.stories.tsx',
    'src/app/login/page.stories.tsx',
    'src/components/ui/button.stories.ts',
    'src/components/ui/nested/button.stories.tsx',
    'src/components/organisms/A/B/C.stories.tsx',
  ])('規約外の配置 %s は落とす', (relPath) => {
    expect(expectedStoryTitle(relPath)).toBeNull();
    expect(validateStoryFile(relPath, makeMeta('ui/Button'))).toHaveLength(1);
  });

  it('title が無い、または規約とずれている場合は落とす', () => {
    expect(
      validateStoryFile('src/components/ui/button.stories.tsx', 'const meta = {\n};\n'),
    ).toHaveLength(1);
    expect(
      validateStoryFile('src/components/ui/button.stories.tsx', makeMeta('UI/Button')),
    ).toHaveLength(1);
  });

  it('meta より前のコメント・見本データや args.title に惑わされない', () => {
    const commentBeforeWrongMeta = [
      "// 例: title: 'ui/Button'",
      'const meta = {',
      "  title: 'UI/Button',",
      '};',
    ].join('\n');
    expect(
      validateStoryFile('src/components/ui/button.stories.tsx', commentBeforeWrongMeta),
    ).toHaveLength(1);

    const sampleAndArgsBeforeTitle = [
      'const sample = {',
      "  title: 'サンプル見出し',",
      '};',
      'const meta = {',
      '  args: {',
      "    title: 'ボタンのツールチップ',",
      '  },',
      "  title: 'ui/Button',",
      '} satisfies Meta<typeof Button>;',
    ].join('\n');
    expect(
      validateStoryFile('src/components/ui/button.stories.tsx', sampleAndArgsBeforeTitle),
    ).toEqual([]);
  });
});
