import { ESLint } from 'eslint';
import { describe, expect, it } from 'vitest';

// テストファイルに対する ESLint のルール（.skip・.only・toMatchSnapshot の禁止）が、
// 実際に違反を落とすことを確かめる。設定を直したときに黙って効かなくなるのを防ぐ。
const eslint = new ESLint({ cwd: process.cwd() });

async function lint(filePath: string, code: string) {
  const [result] = await eslint.lintText(code, { filePath });
  return result.messages.map((m) => m.ruleId);
}

describe('テストファイルの ESLint ルール', () => {
  it.each([
    ['it.skip', `it.skip('x', () => {});\n`, 'vitest/no-disabled-tests'],
    ['describe.skip', `describe.skip('x', () => {});\n`, 'vitest/no-disabled-tests'],
    ['it.only', `it.only('x', () => {});\n`, 'vitest/no-focused-tests'],
    ['describe.only', `describe.only('x', () => {});\n`, 'vitest/no-focused-tests'],
    [
      'toMatchSnapshot',
      `it('x', () => { expect(1).toMatchSnapshot(); });\n`,
      'no-restricted-syntax',
    ],
  ])('%s を落とす', async (_name, code, ruleId) => {
    expect(await lint('src/sample.test.ts', code)).toContain(ruleId);
  });

  it('ふつうのテストは通す', async () => {
    const code = `it('x', () => { expect(1).toBe(1); });\n`;
    expect(await lint('src/sample.test.ts', code)).toEqual([]);
  });

  it('テストファイルでなければ .skip を禁止しない', async () => {
    // vitest から import した it にする（宣言だけの it はプラグインが報告せず、検査が空振りする）
    const code = "import { it } from 'vitest';\nit.skip('x', () => {});\n";
    expect(await lint('src/not-a-test.ts', code)).not.toContain('vitest/no-disabled-tests');
    // 同じコードでも、テストファイルなら落ちる（上の検査が空振りしていないことの確認）
    expect(await lint('src/a.test.ts', code)).toContain('vitest/no-disabled-tests');
  });
});
