// 反証テスト（実装者とは別のモデルのエージェントが提案し、実装者が既存のテストとの重なりを除いて取り込んだ）
// 期待値: docs/reference/api-error-handling.md「エラーの分類と扱い」（4,096 バイトまで。超えたら 413）、
// docs/reference/authentication.md「2. ログイン」
import bcrypt from 'bcrypt';
import { NextRequest } from 'next/server';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

// src/auth/index.ts は import のときに環境変数を読むので、import より前に入れる
const { findUnique } = vi.hoisted(() => {
  vi.stubEnv('AUTH_SECRET', 'test-only-secret-for-body-limit');
  vi.stubEnv('AUTH_GOOGLE_ID', 'test-google-client-id');
  vi.stubEnv('AUTH_GOOGLE_SECRET', 'test-google-client-secret');
  vi.stubEnv('AUTH_URL', 'https://app.test');
  vi.stubEnv('REDIS_URL', ''); // 回数制限は使わない
  return { findUnique: vi.fn() };
});
vi.mock('@/lib/prisma', () => ({ default: { users: { findUnique } } }));
vi.mock('next/headers', () => ({ headers: vi.fn(async () => new Headers()) }));

import { GET, POST } from './route';

const LIMIT = 4096;
const FORM = 'application/x-www-form-urlencoded';
const JSON_TYPE = 'application/json';
// Auth.js まで届いた印。CSRF トークンの無い要求に、Auth.js 自身が返す転送先
const REACHED_AUTHJS = 'https://app.test/login?error=MissingCSRF';

const bytes = (s: string) => new TextEncoder().encode(s).byteLength;
// AUTH_URL と違う origin で届く（本番と同じく、Auth.js が AUTH_URL に読み替える）
const request = (path: string, init?: object) =>
  new NextRequest(`http://localhost:3000${path}`, init);
const send = (path: string, body?: BodyInit, headers?: Record<string, string>) =>
  POST(request(path, { method: 'POST', headers, body, duplex: 'half' }));

beforeEach(() => findUnique.mockReset());
afterAll(() => {
  vi.unstubAllEnvs();
});

describe('反証: POST /api/auth/* の本文の大きさ（実物の Auth.js を通す）', () => {
  it('小分けに届く本文が 4,096 バイトを超えたところで読むのをやめ、413 を返す', async () => {
    let sent = 0;
    const cancel = vi.fn();
    const stream = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          if (sent === 8) return controller.close();
          sent += 1;
          controller.enqueue(new Uint8Array(1024).fill(0x61));
        },
        cancel,
      },
      { highWaterMark: 0 },
    );

    const response = await send('/api/auth/signin/google', stream, { 'content-type': FORM });

    expect(response.status).toBe(413);
    await expect(response.json()).resolves.toEqual({ error: 'Payload too large' });
    // 仕様: 上限を超えたところで読むのをやめる（1,024 × 5 = 5,120 > 4,096 で停止）
    expect(sent).toBe(5);
    expect(cancel).toHaveBeenCalled();
  });

  it('大きさは文字数でなく UTF-8 のバイト数で数える（4,096 は通し、4,097 は 413）', async () => {
    const json = JSON.stringify({ note: 'あ'.repeat(1300) });
    const exact = json + ' '.repeat(LIMIT - bytes(json));
    const over = `${exact} `;
    expect(bytes(over)).toBe(LIMIT + 1);
    expect(over.length).toBeLessThan(LIMIT);

    const accepted = await send('/api/auth/signin/google', exact, { 'content-type': JSON_TYPE });
    const rejected = await send('/api/auth/signin/google', over, { 'content-type': JSON_TYPE });

    expect(accepted.headers.get('location')).toBe(REACHED_AUTHJS);
    expect(rejected.status).toBe(413);
  });

  it('Content-Length が 4,096 を超えていても、届いた本文が上限以内なら通す', async () => {
    const response = await send('/api/auth/signin/google', 'callbackUrl=%2Fdashboard', {
      'content-type': FORM,
      'content-length': '5000',
    });

    expect(response.headers.get('location')).toBe(REACHED_AUTHJS);
  });

  it.each([
    ['空文字の本文', ''],
    ['本文なし', undefined],
  ])('Content-Type が JSON の%sは、本文なしとして Auth.js が処理する', async (_name, body) => {
    const response = await send('/api/auth/signin/google', body, { 'content-type': JSON_TYPE });

    expect(response.headers.get('location')).toBe(REACHED_AUTHJS);
  });

  it('最大の長さのメール（255 文字）と日本語のパスワード（128 文字）でログインできる', async () => {
    const email = `${'a'.repeat(243)}@example.com`;
    const password = 'あ'.repeat(128);
    expect(email).toHaveLength(255);
    findUnique.mockResolvedValue({
      id: '11111111-1111-4111-8111-111111111111',
      email,
      name: '釣太郎',
      password_hash: await bcrypt.hash(password, 4),
      email_verified_at: new Date('2026-01-01T00:00:00Z'),
    });
    const csrf = await GET(request('/api/auth/csrf'));
    const { csrfToken } = (await csrf.json()) as { csrfToken: string };
    const cookie = csrf.headers
      .getSetCookie()
      .map((c) => c.split(';')[0])
      .join('; ');

    const response = await send(
      '/api/auth/callback/credentials',
      new URLSearchParams({
        csrfToken,
        email,
        password,
        callbackUrl: 'https://app.test/dashboard',
      }).toString(),
      { 'content-type': FORM, cookie },
    );

    expect(response.headers.get('location')).toBe('https://app.test/dashboard');
    expect(response.headers.getSetCookie()).toContainEqual(
      expect.stringMatching(/^__Secure-authjs\.session-token=[^;]+/),
    );
  });
});
