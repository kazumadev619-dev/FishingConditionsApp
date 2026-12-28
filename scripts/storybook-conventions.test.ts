import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = resolve(import.meta.dirname, '..');
const ALLOWED_LAYERS = new Set(['ui', 'atoms', 'molecules', 'organisms']);
const TITLE_RE = /\btitle\s*:\s*['"]([^'"]+)['"]/;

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
export function expectedStoryTitle(relPath: string): string | null {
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
    const component = toPascalCase(file);
    if (file === 'index' || component.toLowerCase() === folder.toLowerCase()) {
      return `organisms/${folder}`;
    }
    return `organisms/${folder}/${component}`;
  }

  return null;
}

export function validateStoryFile(relPath: string, content: string): string[] {
  const errors: string[] = [];
  const expected = expectedStoryTitle(relPath);
  if (!expected) {
    errors.push(
      `${relPath}: stories は src/components/{ui,atoms,molecules,organisms}/ 配下に *.stories.tsx で置く`,
    );
    return errors;
  }

  const titleMatch = content.match(TITLE_RE);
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
    [
      'src/components/organisms/LocationSearchTabs/FavoriteTab.stories.tsx',
      'organisms/LocationSearchTabs/FavoriteTab',
    ],
  ])('%s の期待 title は %s', (relPath, expected) => {
    expect(expectedStoryTitle(relPath)).toBe(expected);
    expect(validateStoryFile(relPath, `const meta = { title: '${expected}' };`)).toEqual([]);
  });

  it.each([
    'src/components/providers/auth-provider.stories.tsx',
    'src/app/login/page.stories.tsx',
    'src/components/ui/button.stories.ts',
    'src/components/ui/nested/button.stories.tsx',
    'src/components/organisms/A/B/C.stories.tsx',
  ])('規約外の配置 %s は落とす', (relPath) => {
    expect(expectedStoryTitle(relPath)).toBeNull();
    expect(validateStoryFile(relPath, `const meta = { title: 'ui/Button' };`)).toHaveLength(1);
  });

  it('title が無い、または規約とずれている場合は落とす', () => {
    expect(
      validateStoryFile('src/components/ui/button.stories.tsx', 'const meta = {};'),
    ).toHaveLength(1);
    expect(
      validateStoryFile(
        'src/components/ui/button.stories.tsx',
        "const meta = { title: 'UI/Button' };",
      ),
    ).toHaveLength(1);
  });
});
