import bcrypt from 'bcrypt';
import { redirect } from 'next/navigation';
import { AuthError } from 'next-auth';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { signIn } from '@/auth';
import { EmailNotVerifiedError, RateLimitedError } from '@/auth/providers/credentials';
import { Prisma } from '@/generated/prisma/client';
import { issueVerificationEmail } from '@/lib/email';
import { logger } from '@/lib/logger';
import prisma from '@/lib/prisma';
import { isSignupRateLimited } from '@/lib/rateLimit';
import { authenticate, signup } from './actions';

vi.mock('@/auth', () => ({ signIn: vi.fn() }));
vi.mock('@/auth/providers/credentials', async () => {
  const { CredentialsSignin } = await import('next-auth');
  return {
    EmailNotVerifiedError: class extends CredentialsSignin {},
    RateLimitedError: class extends CredentialsSignin {},
  };
});
vi.mock('@/lib/email', () => ({ issueVerificationEmail: vi.fn() }));
vi.mock('@/lib/prisma', () => ({
  default: {
    users: { create: vi.fn(), deleteMany: vi.fn() },
    verification_tokens: { deleteMany: vi.fn() },
  },
}));
vi.mock('@/lib/rateLimit', () => ({ isSignupRateLimited: vi.fn() }));
vi.mock('bcrypt', async (importOriginal) => {
  const real = (await importOriginal<{ default: typeof import('bcrypt') }>()).default;
  return { default: { ...real, hash: vi.fn(real.hash) } };
});
vi.mock('next/navigation', () => ({
  redirect: vi.fn((url: string) => {
    throw Object.assign(new Error('NEXT_REDIRECT'), { url });
  }),
}));

afterEach(() => vi.clearAllMocks());

describe('authenticate', () => {
  it('回数の上限に達したときは、パスワードの誤りと別の文言で返す', async () => {
    vi.mocked(signIn).mockRejectedValue(new RateLimitedError());

    await expect(authenticate(undefined, new FormData())).resolves.toBe(
      '試行回数が上限に達しました。時間をおいて再度お試しください。',
    );
  });

  // 守る状態: ログインに成功したら遷移する。next-auth の signIn は成功すると、redirect コールバックの
  // 遷移先（src/auth/config.ts の /dashboard）へ redirect() の例外を投げて遷移する。それを握りつぶさない。
  // 期待値: docs/reference/authentication.md「2. ログイン」の4（成功すると /dashboard へ）
  it('ログインに成功したら、ダッシュボードへ遷移する', async () => {
    vi.mocked(signIn).mockImplementation(async () => redirect('http://localhost:3000/dashboard'));

    await expect(authenticate(undefined, new FormData())).rejects.toMatchObject({
      url: 'http://localhost:3000/dashboard',
    });
  });

  // 守る状態: 障害を、パスワードの誤りに見せない。authorize の障害は、Auth.js が CallbackRouteError に包んで届ける
  // （@auth/core の lib/actions/callback/index.js）。
  // 期待値: docs/reference/authentication.md「2. ログイン」の5
  it('authorize の中の障害は、パスワードの誤りと別の文言で返す', async () => {
    const error = new AuthError();
    error.type = 'CallbackRouteError';
    vi.mocked(signIn).mockRejectedValue(error);

    await expect(authenticate(undefined, new FormData())).resolves.toBe(
      'ログイン処理中にエラーが発生しました。',
    );
  });

  // 期待値: 同上の5（AuthError 以外の例外は、メッセージにせずそのまま投げる。NEXT_REDIRECT もこの経路）
  it('AuthError 以外の例外は、メッセージにせず、そのまま投げる', async () => {
    const outage = new Error('db down');
    vi.mocked(signIn).mockRejectedValue(outage);

    await expect(authenticate(undefined, new FormData())).rejects.toBe(outage);
  });

  // 守る状態: Error でない値が届いても、そのまま投げず、メッセージにする（actions.ts の型ガード）
  it('Error でない値が届いたら、予期しないエラーとして返す', async () => {
    vi.mocked(signIn).mockRejectedValue('boom');

    await expect(authenticate(undefined, new FormData())).resolves.toBe(
      '予期しないエラーが発生しました。',
    );
  });

  it('未確認ならメールの確認を案内する', async () => {
    vi.mocked(signIn).mockRejectedValue(new EmailNotVerifiedError());

    await expect(authenticate(undefined, new FormData())).resolves.toContain(
      'メールアドレスが確認できていません',
    );
  });

  it('それ以外の認証失敗は入力の誤りとして返す', async () => {
    const error = new AuthError();
    error.type = 'CredentialsSignin';
    vi.mocked(signIn).mockRejectedValue(error);

    await expect(authenticate(undefined, new FormData())).resolves.toBe(
      'メールアドレスまたはパスワードが正しくありません。',
    );
  });
});

describe('signup', () => {
  const signupForm = (password = 'Passw0rd!') => {
    const form = new FormData();
    form.set('name', 'Owner');
    form.set('email', 'Owner@Example.com');
    form.set('password', password);
    return form;
  };

  beforeEach(() => {
    vi.mocked(isSignupRateLimited).mockResolvedValue(false);
    vi.mocked(prisma.users.deleteMany).mockResolvedValue({ count: 0 });
    vi.mocked(prisma.verification_tokens.deleteMany).mockResolvedValue({ count: 0 });
    vi.mocked(issueVerificationEmail).mockResolvedValue(true);
  });

  afterEach(() => vi.useRealTimers());

  const dbDown = () =>
    new Prisma.PrismaClientKnownRequestError("Can't reach database server", {
      code: 'P1001',
      clientVersion: '7.10.1',
    });

  it('登録したら確認メールを送る', async () => {
    await expect(signup(undefined, signupForm())).rejects.toMatchObject({
      url: '/auth/check-email',
    });

    expect(issueVerificationEmail).toHaveBeenCalledWith('owner@example.com');
  });

  // 守る状態: 登録しただけでは確認済みにならず、パスワードはハッシュで保存する。
  // 期待値: docs/reference/authentication.md「1. ユーザー登録」の3（bcrypt でハッシュ化、email_verified_at は NULL）
  it('未確認のまま、パスワードのハッシュを保存する', async () => {
    await expect(signup(undefined, signupForm())).rejects.toMatchObject({
      url: '/auth/check-email',
    });

    const { data } = vi.mocked(prisma.users.create).mock.calls[0][0];
    expect(data.email_verified_at ?? null).toBeNull();
    await expect(bcrypt.compare('Passw0rd!', data.password_hash as string)).resolves.toBe(true);
  });

  it.each([
    ['false を返したとき', () => vi.mocked(issueVerificationEmail).mockResolvedValue(false)],
    [
      '例外を投げたとき',
      () => vi.mocked(issueVerificationEmail).mockRejectedValue(new Error('smtp')),
    ],
  ])(
    'メールの送信が%s、送れなかったことを伝えるページへ進む（登録は残す）',
    async (_case, arrange) => {
      vi.spyOn(logger, 'error').mockImplementation(() => undefined);
      arrange();

      await expect(signup(undefined, signupForm())).rejects.toMatchObject({
        url: '/auth/check-email?sent=0',
      });

      expect(prisma.users.create).toHaveBeenCalled();
    },
  );

  it('DB への登録に失敗したら、遷移せずエラーを返し、確認メールも送らない', async () => {
    vi.spyOn(logger, 'error').mockImplementation(() => undefined);
    vi.mocked(prisma.users.create).mockRejectedValueOnce(new Error('db down'));

    await expect(signup(undefined, signupForm())).resolves.toBe(
      'ユーザーの作成に失敗しました。時間をおいて再度お試しください。',
    );

    expect(redirect).not.toHaveBeenCalled();
    expect(issueVerificationEmail).not.toHaveBeenCalled();
  });

  it('上限を超えたらハッシュも DB もメールも動かさず、再試行を案内する', async () => {
    vi.mocked(isSignupRateLimited).mockResolvedValue(true);
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);

    await expect(signup(undefined, signupForm())).resolves.toBe(
      '試行回数が上限に達しました。時間をおいて再度お試しください。',
    );

    expect(isSignupRateLimited).toHaveBeenCalledWith('owner@example.com');
    expect(redirect).not.toHaveBeenCalled();
    expect(bcrypt.hash).not.toHaveBeenCalled();
    expect(prisma.users.create).not.toHaveBeenCalled();
    expect(prisma.users.deleteMany).not.toHaveBeenCalled();
    expect(prisma.verification_tokens.deleteMany).not.toHaveBeenCalled();
    expect(issueVerificationEmail).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith({ email: 'ow***@example.com' }, 'Signup rate limit exceeded');
  });

  it('入力の誤りは回数に数えない', async () => {
    await expect(signup(undefined, signupForm('short'))).resolves.toEqual(expect.any(String));

    expect(isSignupRateLimited).not.toHaveBeenCalled();
    expect(redirect).not.toHaveBeenCalled();
  });

  it('確認の必須化より後に作られ、7日を超えたパスワード登録の未確認の行と、期限切れのトークンを消す', async () => {
    const now = new Date('2026-12-02T00:00:00Z');
    vi.useFakeTimers({ now, toFake: ['Date'] });

    await expect(signup(undefined, signupForm())).rejects.toThrow('NEXT_REDIRECT');

    expect(prisma.users.deleteMany).toHaveBeenCalledWith({
      where: {
        email_verified_at: null,
        password_hash: { not: null },
        is_sso_user: false,
        identities: { none: {} },
        created_at: {
          gte: new Date('2026-11-02T06:30:00Z'),
          lt: new Date('2026-11-25T00:00:00Z'),
        },
      },
    });
    expect(prisma.verification_tokens.deleteMany).toHaveBeenCalledWith({
      where: { expires_at: { lte: now } }, // 期限ちょうども消す（verifyToken の無効と同じ）
    });
  });

  it('期限の過ぎた行を消し終えてから、同じアドレスの行を作る', async () => {
    const { promise, resolve } = Promise.withResolvers<{ count: number }>();
    vi.mocked(prisma.users.deleteMany).mockReturnValue(promise as never);

    const result = signup(undefined, signupForm());
    await vi.waitFor(() => expect(prisma.users.deleteMany).toHaveBeenCalled());
    await new Promise((settle) => setTimeout(settle));
    expect(prisma.users.create).not.toHaveBeenCalled();

    resolve({ count: 0 });
    await expect(result).rejects.toThrow('NEXT_REDIRECT');
    expect(prisma.users.create).toHaveBeenCalled();
  });

  it.each([
    ['users', () => vi.mocked(prisma.users.deleteMany)],
    ['verification_tokens', () => vi.mocked(prisma.verification_tokens.deleteMany)],
  ])('%s の削除が DB 障害でない失敗なら、登録を続け、ログに残す', async (_table, deleteMany) => {
    const error = vi.spyOn(logger, 'error').mockImplementation(() => undefined);
    const failure = new Error('unexpected');
    deleteMany().mockRejectedValue(failure);

    await expect(signup(undefined, signupForm())).rejects.toThrow('NEXT_REDIRECT');

    expect(prisma.users.create).toHaveBeenCalled();
    expect(error).toHaveBeenCalledWith({ err: failure }, 'Failed to purge stale signups');
  });

  const pgDisconnected = () => new Error('Connection terminated unexpectedly');
  const purgeUsers = () => vi.mocked(prisma.users.deleteMany);
  const purgeTokens = () => vi.mocked(prisma.verification_tokens.deleteMany);
  const createUser = () => vi.mocked(prisma.users.create);

  // 守る状態: DB 障害の signup が1件の DB_ERROR になる（何件も出すと率の通知が歪み、type が無いと障害と分からない）。
  // 判定は P1001 だけでなく pg の接続断も含む。古い行の削除で DB 障害なら登録を止める（users.create を呼ばない）。
  // 期待値: #482 の3の設計の一覧の 5（docs/reference/api-error-handling.md「DB を使う入口」）、
  // authentication.md「1. ユーザー登録」。ログの件数は仕様
  it.each([
    ['古い users の削除', 'P1001', purgeUsers, dbDown, 0],
    ['古い users の削除', 'pg の切断', purgeUsers, pgDisconnected, 0],
    ['期限切れトークンの削除', 'P1001', purgeTokens, dbDown, 0],
    ['期限切れトークンの削除', 'pg の切断', purgeTokens, pgDisconnected, 0],
    ['利用者の作成', 'P1001', createUser, dbDown, 1],
    ['利用者の作成', 'pg の切断', createUser, pgDisconnected, 1],
  ])(
    '%sが DB 障害（%s）なら、DB_ERROR を1件だけ残し、時間をおいた再試行を案内する',
    async (_step, _kind, call, makeError, createCalls) => {
      const error = vi.spyOn(logger, 'error').mockImplementation(() => undefined);
      const outage = makeError();
      call().mockRejectedValueOnce(outage);

      await expect(signup(undefined, signupForm())).resolves.toBe(
        'ユーザーの作成に失敗しました。時間をおいて再度お試しください。',
      );

      expect(error.mock.calls).toEqual([
        [expect.objectContaining({ type: 'DB_ERROR', err: outage }), 'Database request failed'],
      ]);
      expect(prisma.users.create).toHaveBeenCalledTimes(createCalls);
      expect(redirect).not.toHaveBeenCalled();
      expect(issueVerificationEmail).not.toHaveBeenCalled();
    },
  );

  // 期待値: 同上（登録は済んでいるので sent=0。ログインすると確認メールを送り直す）
  it('登録のあと確認トークンの作成が DB 障害なら、sent=0 に進み、DB_ERROR を1件だけ残す', async () => {
    const error = vi.spyOn(logger, 'error').mockImplementation(() => undefined);
    const outage = dbDown();
    vi.mocked(issueVerificationEmail).mockRejectedValue(outage);

    await expect(signup(undefined, signupForm())).rejects.toMatchObject({
      url: '/auth/check-email?sent=0',
    });

    expect(error.mock.calls).toEqual([
      [
        expect.objectContaining({ type: 'DB_ERROR', err: outage, email: 'ow***@example.com' }),
        'Database request failed',
      ],
    ]);
  });

  // 守る状態: 初期化の失敗も DB 障害として扱う。期待値: 同上の判定
  it('DB に接続できない（初期化の失敗）なら、DB_ERROR を1件だけ残す', async () => {
    const error = vi.spyOn(logger, 'error').mockImplementation(() => undefined);
    const outage = new Prisma.PrismaClientInitializationError(
      "Can't reach database server",
      '7.10.1',
      'P1001',
    );
    vi.mocked(prisma.users.create).mockRejectedValueOnce(outage);

    await expect(signup(undefined, signupForm())).resolves.toBe(
      'ユーザーの作成に失敗しました。時間をおいて再度お試しください。',
    );
    expect(error.mock.calls).toEqual([
      [expect.objectContaining({ type: 'DB_ERROR', err: outage }), 'Database request failed'],
    ]);
  });

  // 守る状態: ログにメールアドレスを生で出さない
  it.each([
    ['古い users の削除', () => vi.mocked(prisma.users.deleteMany)],
    ['利用者の作成', () => vi.mocked(prisma.users.create)],
    ['確認トークンの作成', () => vi.mocked(issueVerificationEmail)],
  ])('%sが DB 障害でも、ログにメールアドレスを生で出さない', async (_step, call) => {
    const error = vi.spyOn(logger, 'error').mockImplementation(() => undefined);
    call().mockRejectedValueOnce(dbDown());

    await signup(undefined, signupForm()).catch(() => undefined);

    expect(error).toHaveBeenCalled();
    const logged = JSON.stringify(
      error.mock.calls.map(([fields]) => ({ ...(fields as object), err: undefined })),
    );
    expect(logged.toLowerCase()).not.toContain('owner@example.com');
  });

  // 守る状態: DB 障害でない送信の失敗も、ログに残す（DB_ERROR にはしない）。
  // 期待値: docs/reference/api-error-handling.md「エラーの分類と扱い」（メール送信の障害は error を出す）
  it('確認メールの送信が DB 障害でない例外なら、DB_ERROR にせず、送信の失敗をログに残す', async () => {
    const error = vi.spyOn(logger, 'error').mockImplementation(() => undefined);
    const failure = new Error('smtp');
    vi.mocked(issueVerificationEmail).mockRejectedValueOnce(failure);

    await expect(signup(undefined, signupForm())).rejects.toMatchObject({
      url: '/auth/check-email?sent=0',
    });
    expect(error.mock.calls).toEqual([
      [expect.objectContaining({ email: 'ow***@example.com', error: failure }), expect.any(String)],
    ]);
    expect(error.mock.calls[0][0]).not.toHaveProperty('type', 'DB_ERROR');
  });

  // 守る状態: 例外の文言は err キーで渡す。logger がメールアドレスを伏せるのは err・error（#547）
  it.each([
    [
      'Prisma の検証エラー',
      'Prisma validation error',
      () => new Prisma.PrismaClientValidationError('invalid', { clientVersion: '7.10.0' }),
    ],
    ['想定外のエラー', 'Unexpected error', () => new Error('unexpected')],
  ])('%sは、message ではなく err キーでログに渡す', async (_case, msg, makeError) => {
    const error = vi.spyOn(logger, 'error').mockImplementation(() => undefined);
    const failure = makeError();
    vi.mocked(prisma.users.create).mockRejectedValueOnce(failure);

    await signup(undefined, signupForm());

    expect(error).toHaveBeenCalledWith({ err: failure }, msg);
  });

  // 守る状態: 重複メールは、DB 障害の案内にならない（#161）
  it('登録済みのメールアドレスなら、使用中と案内する', async () => {
    vi.spyOn(logger, 'error').mockImplementation(() => undefined);
    // prismaConstraints.test.ts の usersEmailDuplicate（@prisma/adapter-pg 7.10.0 で採取した形）と同じ値
    vi.mocked(prisma.users.create).mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError(
        'Unique constraint failed on the constraint: `users_email_key`',
        {
          code: 'P2002',
          clientVersion: '7.10.0',
          meta: {
            driverAdapterError: {
              name: 'DriverAdapterError',
              cause: {
                originalCode: '23505',
                originalMessage: 'duplicate key value violates unique constraint "users_email_key"',
                kind: 'UniqueConstraintViolation',
                constraint: { index: 'users_email_key' },
                table: 'users',
              },
            },
            modelName: 'users',
          },
        },
      ),
    );

    await expect(signup(undefined, signupForm())).resolves.toBe(
      'このメールアドレスは既に使用されています。',
    );
  });
});
