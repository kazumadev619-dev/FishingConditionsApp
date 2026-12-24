import { ESLint } from 'eslint';
import { describe, expect, it } from 'vitest';

// テストファイルに対する ESLint のルール（.skip・.only・toMatchSnapshot の禁止）が、
// 実際に違反を落とすことを確かめる。設定を直したときに黙って効かなくなるのを防ぐ。
const eslint = new ESLint({ cwd: process.cwd() });

async function lintMessages(filePath: string, code: string) {
  const [result] = await eslint.lintText(code, { filePath });
  return result.messages;
}

async function lint(filePath: string, code: string) {
  return (await lintMessages(filePath, code)).map((m) => m.ruleId);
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

  it.each([
    ['it.skip', "it.skip('x', () => {});\n"],
    ['it.only', "it.only('x', () => {});\n"],
    ['toMatchSnapshot', "it('x', () => { expect(1).toMatchSnapshot(); });\n"],
  ])('%s の重大度は error（warn に緩めると落ちる）', async (_name, code) => {
    const messages = await lintMessages('src/sample.test.ts', code);
    expect(messages.length).toBeGreaterThan(0);
    // 2 = error。警告（1）では CI の lint が落ちない
    expect(messages.map((m) => m.severity)).toEqual(messages.map(() => 2));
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

// API のルートは、本文を上限つきの readBodyWithin で読む（docs/reference/api-error-handling.md）
describe('API のルートで本文を直接読むのを禁止する ESLint ルール', () => {
  const handler = 'src/app/api/sample/handlers/sample.ts';
  const reads = (expression: string) => `export const f = (request: Request) => ${expression};\n`;

  it.each(['json', 'formData', 'text', 'arrayBuffer', 'blob', 'bytes'])(
    'request.%s() を error で落とす',
    async (method) => {
      const messages = await lintMessages(handler, reads(`request.${method}()`));
      expect(messages.map((m) => [m.ruleId, m.severity])).toEqual([['no-restricted-syntax', 2]]);
    },
  );

  it.each([
    ['src/app/api/sample/route.ts', 'request.json()'],
    ['src/app/api/sample/services/sample.ts', 'request.json()'],
    ['src/app/sample/route.ts', 'request.json()'],
    ['src/app/a/b/route.ts', 'request.json()'],
    [handler, 'request.clone().json()'],
  ])('%s の %s も落とす', async (filePath, expression) => {
    expect(await lint(filePath, reads(expression))).toEqual(['no-restricted-syntax']);
  });

  it('応答の組み立てと読み取りは落とさない', async () => {
    const code = `export const f = (response: Response) => [Response.json({}), response.json()];\n`;
    expect(await lint(handler, code)).toEqual([]);
  });

  it('API のルートのテストでは、スナップショットの禁止だけが効く', async () => {
    const file = 'src/app/api/sample/route.test.ts';
    expect(await lint(file, reads('request.json()'))).toEqual([]);
    expect(await lint(file, `it('x', () => { expect(1).toMatchSnapshot(); });\n`)).toEqual([
      'no-restricted-syntax',
    ]);
  });
});
