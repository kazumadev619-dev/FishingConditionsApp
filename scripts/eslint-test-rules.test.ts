import { ESLint } from 'eslint';
import { describe, expect, it } from 'vitest';

// テストファイルに対する ESLint のルール（.skip・.only・toMatchSnapshot の禁止）が、
// 実際に違反を落とすことを確かめる。設定を直したときに黙って効かなくなるのを防ぐ。
const eslint = new ESLint({ cwd: process.cwd() });

async function lint(filePath: string, code: string) {
  const [result] = await eslint.lintText(code, { filePath });
  return result.messages.map((m) => m.ruleId);
}

const header = '';

describe('テストファイルの ESLint ルール', () => {
  it.each([
    ['it.skip', `${header}it.skip('x', () => {});\n`, 'vitest/no-disabled-tests'],
    ['describe.skip', `${header}describe.skip('x', () => {});\n`, 'vitest/no-disabled-tests'],
    ['it.only', `${header}it.only('x', () => {});\n`, 'vitest/no-focused-tests'],
    ['describe.only', `${header}describe.only('x', () => {});\n`, 'vitest/no-focused-tests'],
    [
      'toMatchSnapshot',
      `${header}it('x', () => { expect(1).toMatchSnapshot(); });\n`,
      'no-restricted-syntax',
    ],
  ])('%s を落とす', async (_name, code, ruleId) => {
    expect(await lint('src/sample.test.ts', code)).toContain(ruleId);
  });

  it('ふつうのテストは通す', async () => {
    const code = `${header}it('x', () => { expect(1).toBe(1); });\n`;
    expect(await lint('src/sample.test.ts', code)).toEqual([]);
  });

  it('テストファイルでなければ .skip を禁止しない', async () => {
    const code = "declare const it: { skip: (n: string) => void };\nit.skip('x');\n";
    expect(await lint('src/not-a-test.ts', code)).not.toContain('vitest/no-disabled-tests');
  });
});
