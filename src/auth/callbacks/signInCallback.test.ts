import { AdapterError } from '@auth/core/errors';
import type { Account, Profile, User } from 'next-auth';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Prisma } from '@/generated/prisma/client';
import { logger } from '@/lib/logger';
import prisma from '@/lib/prisma';
import { signInCallback } from './signInCallback';

const tx = vi.hoisted(() => ({
  users: { create: vi.fn(), deleteMany: vi.fn(async () => ({ count: 1 })) },
  identities: { create: vi.fn() },
}));

vi.mock('@/lib/logger', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/logger')>()),
  logger: { warn: vi.fn(), error: vi.fn() },
}));
vi.mock('@/lib/prisma', () => ({
  default: {
    users: { findUnique: vi.fn() },
    identities: { findUnique: vi.fn() },
    $transaction: vi.fn((run: (client: typeof tx) => Promise<void>) => run(tx)),
  },
}));

const user = { email: 'Owner@Example.com', name: 'Owner', image: null } as User;
const account = { provider: 'google', providerAccountId: 'google-1' } as Account;
const verifiedProfile = { email_verified: true } as Profile;

const givenDb = (
  existingUser: { email_verified_at: Date | null; password_hash?: string } | null,
  identityUserId: string | null = null,
) => {
  vi.mocked(prisma.users.findUnique).mockResolvedValue(
    (existingUser && { id: 'user-1', ...existingUser }) as never,
  );
  vi.mocked(prisma.identities.findUnique).mockResolvedValue(
    (identityUserId && { user_id: identityUserId }) as never,
  );
};
const signIn = (profile?: Profile) =>
  signInCallback({ user, account, profile: profile ?? verifiedProfile });

afterEach(() => vi.clearAllMocks());

describe('signInCallback の Google ログイン', () => {
  it('連携済みの Google アカウントはそのままログインでき、書き込まない', async () => {
    givenDb({ email_verified_at: new Date() }, 'user-1');

    await expect(signIn()).resolves.toBe(true);

    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('別のユーザーに紐づく Google アカウントは、メールが同じでも拒否する', async () => {
    givenDb({ email_verified_at: new Date() }, 'other-user');

    await expect(signIn()).resolves.toBe(false);
  });

  it('連携済みでも、同じメールの行が無ければ拒否する', async () => {
    givenDb(null, 'user-1');

    await expect(signIn()).resolves.toBe(false);
  });

  it('メール確認済みのアカウントには連携しない', async () => {
    givenDb({ email_verified_at: new Date() });

    await expect(signIn()).resolves.toBe(false);

    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('メール未確認の行は引き継がず、別の id で作り直す', async () => {
    givenDb({ email_verified_at: null, password_hash: 'unverified-hash' });

    await expect(signIn()).resolves.toBe(true);

    expect(tx.users.deleteMany).toHaveBeenCalledWith({
      where: { id: 'user-1', email_verified_at: null },
    });
    expect(tx.users.deleteMany.mock.invocationCallOrder[0]).toBeLessThan(
      tx.users.create.mock.invocationCallOrder[0],
    );
    const created = tx.users.create.mock.calls[0][0].data;
    expect(created).toMatchObject({
      email: 'owner@example.com',
      password_hash: null,
      email_verified_at: expect.any(Date),
    });
    expect(created.id).not.toBe('user-1');
    expect(tx.identities.create.mock.calls[0][0].data).toMatchObject({
      provider: 'google',
      provider_id: 'google-1',
      user_id: created.id,
    });
  });

  it('読んだ後に確認が済んだ行は消さず、作り直しもしない', async () => {
    givenDb({ email_verified_at: null });
    tx.users.deleteMany.mockResolvedValueOnce({ count: 0 });

    await expect(signIn()).resolves.toBe(false);

    expect(tx.users.create).not.toHaveBeenCalled();
    // 拒否は障害ではない。ほかの拒否と同じく、マスクしたメールで warn を残す
    expect(vi.mocked(logger.warn).mock.calls).toEqual([
      [{ email: 'ow***@example.com' }, 'Google sign-in rejected: user was verified during sign-in'],
    ]);
    expect(logger.error).not.toHaveBeenCalled();
  });

  // 守る状態（#482 の3）: DB 障害や想定外の例外を「登録時の方法でログインしてください」（false → AccessDenied）と
  // 案内しない。AdapterError を投げると /login?error=Configuration の「時間をおいて再度」になる（オーナーの決定 Q3）。
  // 期待値: docs/reference/api-error-handling.md「DB を使う入口」の7
  const dbDown = () =>
    new Prisma.PrismaClientKnownRequestError("Can't reach database server", {
      code: 'P1001',
      clientVersion: 'test',
    });

  it.each([
    ['利用者の照会', () => vi.mocked(prisma.users.findUnique)],
    ['連携の照会', () => vi.mocked(prisma.identities.findUnique)],
    ['トランザクション', () => vi.mocked(prisma.$transaction)],
  ])('%sが DB 障害なら AdapterError を投げ、DB_ERROR を1件残す', async (_step, query) => {
    givenDb(null);
    query().mockRejectedValueOnce(dbDown());

    await expect(signIn()).rejects.toBeInstanceOf(AdapterError);

    expect(vi.mocked(logger.error).mock.calls).toEqual([
      [
        expect.objectContaining({ type: 'DB_ERROR', code: 'P1001', email: 'ow***@example.com' }),
        'Database request failed',
      ],
    ]);
  });

  it('トランザクション中に pg の接続が使えなくなったら、DB_ERROR にする', async () => {
    givenDb(null);
    tx.users.create.mockRejectedValueOnce(
      new Error('Client has encountered a connection error and is not queryable'),
    );

    await expect(signIn()).rejects.toBeInstanceOf(AdapterError);

    expect(vi.mocked(logger.error).mock.calls).toEqual([
      [expect.objectContaining({ type: 'DB_ERROR' }), 'Database request failed'],
    ]);
  });

  it('DB 障害でない例外も AdapterError にし、今までのログを残す。元の例外は Auth.js に渡さない', async () => {
    const failure = new Error('column does not exist');
    vi.mocked(prisma.users.findUnique).mockRejectedValueOnce(failure);

    const thrown = await signIn().catch((error: unknown) => error);

    expect(thrown).toBeInstanceOf(AdapterError);
    // Auth.js は cause を console に出す。元の例外の文言にはクエリの引数（メール）が入りうる
    expect((thrown as AdapterError).cause).toBeUndefined();
    expect(vi.mocked(logger.error).mock.calls).toEqual([
      [{ email: 'ow***@example.com', error: failure }, 'Google sign-in error'],
    ]);
  });

  it('同じメールが無ければ新規登録する', async () => {
    givenDb(null);

    await expect(signIn()).resolves.toBe(true);

    expect(tx.users.deleteMany).not.toHaveBeenCalled();
    expect(tx.users.create.mock.calls[0][0].data).toMatchObject({
      name: 'Owner',
      is_sso_user: true,
    });
  });

  it('email_verified は文字列の true でも受け付ける', async () => {
    givenDb(null);

    await expect(signIn({ email_verified: 'true' } as unknown as Profile)).resolves.toBe(true);
  });

  it.each([{ email_verified: false }, { email_verified: 'false' }, {}])(
    'Google が確認していないメールは拒否し、DB を読まない: %j',
    async (profile) => {
      await expect(signIn(profile as Profile)).resolves.toBe(false);

      expect(prisma.users.findUnique).not.toHaveBeenCalled();
    },
  );
});

describe('signInCallback のメールとパスワードのログイン', () => {
  // 守る状態: authorize が通したユーザーを、ここで拒否しない（拒否すると全員ログインできない）。
  // 期待値: docs/reference/authentication.md「2. ログイン」（authorize が返せばセッションを作る）
  it('authorize が通したユーザーはログインできる', async () => {
    await expect(
      signInCallback({
        user: { id: 'user-1', email: 'owner@example.com' } as User,
        account: { provider: 'credentials', type: 'credentials' } as Account,
      }),
    ).resolves.toBe(true);
  });
});
