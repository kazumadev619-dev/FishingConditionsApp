import { Auth, raw, skipCSRFCheck } from '@auth/core';
import bcrypt from 'bcrypt';
import { headers } from 'next/headers';
import { Resend } from 'resend';
import { afterEach, beforeEach, describe, expect, it, type MockInstance, vi } from 'vitest';
import { signIn } from '@/auth';
import { credentialsProvider } from '@/auth/providers/credentials';
import { Prisma } from '@/generated/prisma/client';
import { cache } from '@/lib/cache/client';
import { logger } from '@/lib/logger';
import prisma from '@/lib/prisma';
import { authenticate } from './actions';

// パスワードのログインを、authenticate → Auth.js（実物）→ authorize → DB の順に通す。
// 差し替えるのは DB とメール送信だけ。
// 守る状態: DB 障害を「パスワードが違う」と見せない。DB 障害は DB_ERROR のログ1件で残る。
// 期待値: docs/reference/api-error-handling.md「DB を使う入口」の6、authentication.md「2. ログイン」の5
vi.mock('@/auth', () => ({ signIn: vi.fn() }));
// 回数制限は実物を通し、数える先の Redis と接続元のヘッダだけ差し替える
vi.mock('@/lib/cache/client', () => ({ cache: { increment: vi.fn(), decrement: vi.fn() } }));
vi.mock('next/headers', () => ({ headers: vi.fn() }));
vi.mock('resend', () => ({ Resend: vi.fn() }));
vi.mock('@/lib/prisma', () => ({
  default: {
    users: { findUnique: vi.fn() },
    verification_tokens: { count: vi.fn(), deleteMany: vi.fn(), create: vi.fn() },
  },
}));

const UNAVAILABLE = '一時的に利用できません。時間をおいて再度お試しください。';
const WRONG_PASSWORD = 'メールアドレスまたはパスワードが正しくありません。';
const NOT_VERIFIED = 'メールアドレスが確認できていません。確認メールのリンクを開いてください。';

const dbDown = () =>
  new Prisma.PrismaClientKnownRequestError("Can't reach database server", {
    code: 'P1001',
    clientVersion: 'test',
  });

const login = (password = 'Passw0rd!') => {
  const form = new FormData();
  form.set('email', 'owner@example.com');
  form.set('password', password);
  return authenticate(undefined, form);
};

const givenUser = async (emailVerifiedAt: Date | null) =>
  vi.mocked(prisma.users.findUnique).mockResolvedValue({
    id: '00000000-0000-4000-8000-000000000000',
    email: 'owner@example.com',
    password_hash: await bcrypt.hash('Passw0rd!', 4),
    email_verified_at: emailVerifiedAt,
  } as never);

let errorLog: MockInstance;

beforeEach(() => {
  vi.mocked(headers).mockResolvedValue(new Headers({ 'cf-connecting-ip': '203.0.113.1' }) as never);
  vi.mocked(cache.increment).mockResolvedValue(1);
  vi.mocked(cache.decrement).mockResolvedValue(null);
  errorLog = vi.spyOn(logger, 'error').mockImplementation(() => undefined);
  vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  // next-auth の signIn と同じ呼び方（raw）。AuthError は応答にならず、そのまま投げられる
  vi.mocked(signIn).mockImplementation(async (_provider, formData) => {
    const request = new Request('http://localhost/api/auth/callback/credentials', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(Object.fromEntries(formData as FormData) as never),
    });
    await Auth(request, {
      providers: [credentialsProvider],
      secret: 'test-only',
      trustHost: true,
      basePath: '/api/auth',
      logger: { error: () => undefined },
      raw,
      skipCSRFCheck,
    });
  });
});

afterEach(() => vi.resetAllMocks());

const dbErrorLog = expect.objectContaining({ type: 'DB_ERROR', code: 'P1001' });

describe('パスワードのログインと DB 障害', () => {
  it('利用者の照会が DB 障害なら、一時的に利用できないと伝え、DB_ERROR を1件残す', async () => {
    vi.mocked(prisma.users.findUnique).mockRejectedValue(dbDown());

    await expect(login()).resolves.toBe(UNAVAILABLE);

    expect(errorLog.mock.calls).toEqual([[dbErrorLog, 'Database request failed']]);
    expect(JSON.stringify(errorLog.mock.calls[0][0])).not.toContain('owner@example.com');
  });

  it('DB 障害でない失敗は、今までの文言で返し、error のログを残す', async () => {
    const failure = new Error('column does not exist');
    vi.mocked(prisma.users.findUnique).mockRejectedValue(failure);

    await expect(login()).resolves.toBe('ログイン処理中にエラーが発生しました。');

    expect(errorLog.mock.calls).toEqual([[{ err: failure }, 'Login failed']]);
  });

  it('パスワードの誤りは、今までどおり入力の誤りとして返し、error を出さない', async () => {
    await givenUser(new Date());

    await expect(login('Wrong-passw0rd!')).resolves.toBe(WRONG_PASSWORD);

    expect(errorLog).not.toHaveBeenCalled();
  });

  it.each([
    ['有効なトークンの確認', () => vi.mocked(prisma.verification_tokens.count)],
    ['古いトークンの削除', () => vi.mocked(prisma.verification_tokens.deleteMany)],
    ['トークンの作成', () => vi.mocked(prisma.verification_tokens.create)],
  ])(
    '未確認の人への再送で、%sが DB 障害でも表示は変えず、DB_ERROR を1件残す',
    async (_step, query) => {
      await givenUser(null);
      vi.mocked(prisma.verification_tokens.count).mockResolvedValue(0);
      query().mockRejectedValue(dbDown());

      await expect(login()).resolves.toBe(NOT_VERIFIED);

      expect(errorLog.mock.calls).toEqual([[dbErrorLog, 'Database request failed']]);
      expect(Resend).not.toHaveBeenCalled();
    },
  );

  it('再送の失敗が DB 障害でなければ、今までのログのまま', async () => {
    await givenUser(null);
    const failure = new Error('unexpected');
    vi.mocked(prisma.verification_tokens.count).mockRejectedValue(failure);

    await expect(login()).resolves.toBe(NOT_VERIFIED);

    expect(errorLog.mock.calls).toEqual([
      [{ email: 'ow***@example.com', error: failure }, 'Failed to resend verification email'],
    ]);
  });

  // 次の2件は、別のエージェントの提案（反証テスト。testing-policy.md 7節）
  it('再送の DB_ERROR ログに、生のメールアドレスとパスワードを出さない', async () => {
    await givenUser(null);
    vi.mocked(prisma.verification_tokens.count).mockRejectedValue(dbDown());

    await expect(login()).resolves.toBe(NOT_VERIFIED);

    const logged = JSON.stringify(errorLog.mock.calls);
    expect(logged).not.toContain('owner@example.com');
    expect(logged).not.toContain('Passw0rd!');
  });

  it.each([
    [
      'Prisma の初期化エラー',
      () => new Prisma.PrismaClientInitializationError('down', 'test', 'P1001'),
    ],
    ['pg の切断エラー', () => new Error('Connection terminated unexpectedly')],
    [
      'P2039（SQLSTATE 57P01）',
      () =>
        new Prisma.PrismaClientKnownRequestError('x', {
          code: 'P2039',
          clientVersion: 'test',
          meta: { driverAdapterError: { cause: { originalCode: '57P01' } } },
        }),
    ],
  ])('利用者の照会で %s が起きても、一時的に利用できないと伝える', async (_name, failure) => {
    vi.mocked(prisma.users.findUnique).mockRejectedValue(failure());

    await expect(login()).resolves.toBe(UNAVAILABLE);

    expect(errorLog.mock.calls).toEqual([
      [expect.objectContaining({ type: 'DB_ERROR' }), 'Database request failed'],
    ]);
  });

  // 守る状態: 回数の上限は、Auth.js を通っても、パスワードの誤りと別の文言で届き、DB に届かない
  it('回数の上限に達したログインは、専用の文言で返し、利用者の照会に進まない', async () => {
    const counts = new Map<string, number>();
    vi.mocked(cache.increment).mockImplementation(async (key) => {
      const count = (counts.get(key) ?? 0) + 1;
      counts.set(key, count);
      return count;
    });
    vi.mocked(cache.decrement).mockImplementation(async (key) => {
      const count = counts.get(key) ?? 0;
      if (count <= 0) return null;
      counts.set(key, count - 1);
      return count - 1;
    });
    await givenUser(new Date());
    for (let i = 0; i < 10; i++) {
      await login('Wrong-Passw0rd!');
    }
    vi.mocked(prisma.users.findUnique).mockClear();

    await expect(login()).resolves.toBe(
      '試行回数が上限に達しました。時間をおいて再度お試しください。',
    );
    expect(prisma.users.findUnique).not.toHaveBeenCalled();
    expect(errorLog).not.toHaveBeenCalled();
  });
});
