import { createHmac } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createInternalToken } from './internalToken';

// 期待値の出どころ: issue #536、Fishing-api の ADR 0009「内部トークン」。
// Go と同じ鍵の解釈になることを確かめるため、署名は jose を使わず node:crypto で照らす。

afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

// base64 や hex に見える文字列でも、復号せず UTF-8 のバイト列のまま鍵にする
const SECRET = 'dGVzdC1vbmx5LWludGVybmFsLXRva2VuLXNlY3JldA==';

const decode = (part: string) => JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));

describe('内部トークン（#536、ADR 0009）', () => {
  it.each([
    ['0b8f3c1e-5a2d-4f7b-9c10-2d6e8a4b7f01', SECRET],
    ['7c2a9d40-1e6b-4a35-8f92-b5c0d3e1a642', '釣り条件アプリのテスト用の鍵です'],
    // 前後の空白や改行も鍵の一部（Go は環境変数のバイト列をそのまま使う）
    ['0b8f3c1e-5a2d-4f7b-9c10-2d6e8a4b7f01', ' padded-test-secret-0123456789-abcdef\n'],
  ])('HS256 で署名し、claims を入れる（sub=%s）', async (userId, secret) => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-06T00:00:00Z'));
    vi.stubEnv('INTERNAL_TOKEN_SECRET', secret);

    const [header, payload, signature] = (await createInternalToken(userId)).split('.');

    expect(decode(header)).toEqual({ alg: 'HS256', typ: 'JWT' });
    expect(decode(payload)).toEqual({
      iss: 'fishing-app',
      aud: 'fishing-api',
      sub: userId,
      iat: 1796515200,
      exp: 1796515260,
    });
    expect(signature).toBe(
      createHmac('sha256', Buffer.from(secret, 'utf8'))
        .update(`${header}.${payload}`)
        .digest('base64url'),
    );
  });

  // ADR 0009: 鍵は 32 バイト以上。Go は短い鍵では起動しない
  it.each([
    ['未設定', undefined],
    ['空', ''],
    ['31 バイト', 'a'.repeat(31)],
  ])('鍵が%sなら、変数名を示して失敗する', async (_name, secret) => {
    vi.stubEnv('INTERNAL_TOKEN_SECRET', secret);

    await expect(createInternalToken('0b8f3c1e-5a2d-4f7b-9c10-2d6e8a4b7f01')).rejects.toThrow(
      'INTERNAL_TOKEN_SECRET',
    );
  });

  it.each(['', '  '])('userId が %j なら、署名しない', async (userId) => {
    vi.stubEnv('INTERNAL_TOKEN_SECRET', SECRET);

    await expect(createInternalToken(userId)).rejects.toThrow('userId');
  });

  it('32 バイトの鍵は使える（文字数ではなくバイト数で数える）', async () => {
    vi.stubEnv('INTERNAL_TOKEN_SECRET', `${'鍵'.repeat(10)}ab`);

    await expect(createInternalToken('0b8f3c1e-5a2d-4f7b-9c10-2d6e8a4b7f01')).resolves.toMatch(
      /^[\w-]+\.[\w-]+\.[\w-]+$/,
    );
  });
});
