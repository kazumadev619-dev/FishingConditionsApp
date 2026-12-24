// 反証テスト（実装者とは別のモデルのエージェントが提案。対象: eslint.config.mts の project-api-request-body）
import { ESLint } from 'eslint';
import { describe, expect, it } from 'vitest';

const eslint = new ESLint({ cwd: process.cwd() });

async function lint(filePath: string, code: string) {
  const [result] = await eslint.lintText(code, { filePath });
  return result.messages.map((m) => [m.ruleId, m.severity]);
}

const restricted = [['no-restricted-syntax', 2]];
const readRequest = 'export const f = (request: Request) => request.json();\n';

describe('反証: API のルートで本文を直接読むのを禁止する ESLint ルール', () => {
  const handler = 'src/app/api/sample/handlers/sample.ts';

  it('NextResponse.json() と、名前が res・Res・Response で終わる応答の読み取りは落とさない', async () => {
    const code = [
      "import { NextResponse } from 'next/server';",
      'export const f = (res: Response, upstreamRes: Response, apiResponse?: Response) => [',
      '  NextResponse.json({ ok: true }),',
      '  res.json(),',
      '  res.text(),',
      '  res.formData(),',
      '  res.arrayBuffer(),',
      '  res.blob(),',
      '  res.bytes(),',
      '  upstreamRes.json(),',
      '  apiResponse?.text(),',
      '];',
      '',
    ].join('\n');
    expect(await lint(handler, code)).toEqual([]);
  });

  it.each([
    ['req.json()', 'export const f = (req: Request) => req.json();\n'],
    ['request?.json()', 'export const f = (request?: Request) => request?.json();\n'],
    ['resetRequest.json()', 'export const f = (resetRequest: Request) => resetRequest.json();\n'],
    ['responseBody.text()', 'export const f = (responseBody: Request) => responseBody.text();\n'],
  ])('%s も error で落とす', async (_label, code) => {
    expect(await lint(handler, code)).toEqual(restricted);
  });

  it('対象のメソッド名を一部に含むだけの呼び出しは落とさない', async () => {
    const code = [
      'export const f = (',
      '  obj: { context: () => string; toJson: () => string; jsonString: () => string },',
      '  raw: string,',
      ') => [obj.context(), obj.toJson(), obj.jsonString(), JSON.parse(raw)];',
      '',
    ].join('\n');
    expect(await lint(handler, code)).toEqual([]);
  });

  it.each(['src/app/api/helper.ts', 'src/app/route.ts'])(
    '直下の %s でも error で落とす',
    async (filePath) => {
      expect(await lint(filePath, readRequest)).toEqual(restricted);
    },
  );

  it.each(['src/app/dashboard/resolveLocation.ts', 'src/lib/requestBody.ts'])(
    'API のルートでない %s は対象にしない',
    async (filePath) => {
      expect(await lint(filePath, readRequest)).toEqual([]);
    },
  );

  it('route.test.ts でないテストでも、スナップショットの禁止だけが効く', async () => {
    const file = 'src/app/api/sample/handlers/sample.test.ts';
    expect(await lint(file, readRequest)).toEqual([]);
    expect(await lint(file, "it('x', () => { expect(1).toMatchSnapshot(); });\n")).toEqual(
      restricted,
    );
  });
});
