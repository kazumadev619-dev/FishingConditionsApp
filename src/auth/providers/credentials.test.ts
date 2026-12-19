import bcrypt from 'bcrypt';
import { headers } from 'next/headers';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cache } from '@/lib/cache/client';
import { issueVerificationEmail } from '@/lib/email';
import { logger } from '@/lib/logger';
import { hasActiveVerificationToken } from '@/lib/token';
import { getUser } from '../utils/userRepository';
import { credentialsProvider, EmailNotVerifiedError, RateLimitedError } from './credentials';

vi.mock('bcrypt', () => ({ default: { compare: vi.fn() } }));
vi.mock('@/lib/email', () => ({ issueVerificationEmail: vi.fn() }));
vi.mock('@/lib/logger', () => ({
  logger: { warn: vi.fn(), error: vi.fn() },
  maskEmail: (email: string) => email,
}));
vi.mock('@/lib/token', () => ({
  hasActiveVerificationToken: vi.fn(),
}));
// 回数制限は実物を通し、数える先の Redis と接続元のヘッダだけ差し替える
vi.mock('@/auth', () => ({ auth: vi.fn() }));
vi.mock('@/lib/cache/client', () => ({ cache: { increment: vi.fn(), decrement: vi.fn() } }));
vi.mock('next/headers', () => ({ headers: vi.fn() }));
vi.mock('../utils/userRepository', () => ({ getUser: vi.fn() }));

const credentials = { email: 'owner@example.com', password: 'Passw0rd!' };
// Credentials() は渡した authorize を options に入れて返すが、型には出ていない
const { authorize } = (
  credentialsProvider as unknown as {
    options: { authorize: (credentials: unknown) => Promise<unknown> };
  }
).options;

const givenUser = (emailVerifiedAt: Date | null, passwordMatches: boolean) => {
  vi.mocked(getUser).mockResolvedValue({
    email: credentials.email,
    password_hash: 'hash',
    email_verified_at: emailVerifiedAt,
  } as never);
  vi.mocked(bcrypt.compare).mockImplementation(async () => passwordMatches);
};

const fromIp = (ip: string) =>
  vi.mocked(headers).mockResolvedValue(new Headers({ 'cf-connecting-ip': ip }) as never);

let counts: Map<string, number>;

beforeEach(() => {
  fromIp('203.0.113.1');
  counts = new Map<string, number>();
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
});

afterEach(() => vi.clearAllMocks());

describe('credentials の authorize', () => {
  it('確認済みでパスワードが合えばログインできる', async () => {
    givenUser(new Date(), true);

    await expect(authorize(credentials)).resolves.toMatchObject({ email: credentials.email });
    expect(issueVerificationEmail).not.toHaveBeenCalled();
  });

  it('未確認なら正しいパスワードでも拒否し、確認メールを送り直す', async () => {
    givenUser(null, true);
    vi.mocked(hasActiveVerificationToken).mockResolvedValue(false);

    await expect(authorize(credentials)).rejects.toBeInstanceOf(EmailNotVerifiedError);
    expect(issueVerificationEmail).toHaveBeenCalledWith(credentials.email);
  });

  it('有効なトークンが残っている間は確認メールを送らない', async () => {
    givenUser(null, true);
    vi.mocked(hasActiveVerificationToken).mockResolvedValue(true);

    await expect(authorize(credentials)).rejects.toBeInstanceOf(EmailNotVerifiedError);
    expect(issueVerificationEmail).not.toHaveBeenCalled();
  });

  it('確認メールを送れなくても、未確認として拒否する', async () => {
    givenUser(null, true);
    vi.mocked(hasActiveVerificationToken).mockResolvedValue(false);
    vi.mocked(issueVerificationEmail).mockRejectedValueOnce(new Error('resend down'));

    await expect(authorize(credentials)).rejects.toBeInstanceOf(EmailNotVerifiedError);
  });

  it('未確認でもパスワードが違えば、確認状態を明かさずメールも送らない', async () => {
    givenUser(null, false);

    await expect(authorize(credentials)).resolves.toBeNull();
    expect(hasActiveVerificationToken).not.toHaveBeenCalled();
  });

  // 守る状態: Google だけで登録した行（password_hash が NULL）にパスワードでは入れない。
  // 期待値: docs/reference/authentication.md（Google の新規ユーザーは password_hash が NULL、パスワードのログインは一致したときだけ通す）
  it('password_hash の無い行には、パスワードでログインできない', async () => {
    givenUser(new Date(), true);
    vi.mocked(getUser).mockResolvedValue({
      email: credentials.email,
      password_hash: null,
      email_verified_at: new Date(),
    } as never);

    await expect(authorize(credentials)).resolves.toBeNull();
  });

  // 守る状態: 形の誤った入力では、ログインさせず、bcrypt も計算しない
  // （testing-policy.md 5節の回数の例外「入力の誤りでは bcrypt を計算しない」）
  it.each([
    ['8文字未満のパスワード', { email: credentials.email, password: 'Pw0rd!x' }],
    ['メールアドレスでないメール', { email: 'owner', password: credentials.password }],
  ])('%sは拒否し、bcrypt を計算しない', async (_case, input) => {
    givenUser(new Date(), true);

    await expect(authorize(input)).resolves.toBeNull();
    expect(bcrypt.compare).not.toHaveBeenCalled();
  });
});

describe('credentials の回数制限', () => {
  const wrong = (email: string) => ({ email, password: 'Wrong-Passw0rd!' });
  /** 今、枠を使っている数（取った数から返した数を引いたもの）の合計 */
  const slotsInUse = () => [...counts.values()].reduce((sum, count) => sum + count, 0);

  it('同じ接続元で10回失敗すると、11回目は bcrypt を呼ばずに拒否する', async () => {
    givenUser(new Date(), false);
    for (let i = 0; i < 10; i++) {
      await authorize(wrong(`user${i}@example.com`));
    }
    vi.mocked(bcrypt.compare).mockClear();

    await expect(authorize(wrong('user11@example.com'))).rejects.toBeInstanceOf(RateLimitedError);
    expect(bcrypt.compare).not.toHaveBeenCalled();
    expect(getUser).toHaveBeenCalledTimes(10);
  });

  it('同じアドレスで5回失敗すると、6回目は別の接続元からでも bcrypt を呼ばずに拒否する', async () => {
    givenUser(new Date(), false);
    for (let i = 0; i < 5; i++) {
      fromIp(`203.0.113.${i + 1}`);
      await authorize(wrong(credentials.email));
    }
    fromIp('198.51.100.9');
    vi.mocked(bcrypt.compare).mockClear();

    await expect(authorize(wrong(credentials.email))).rejects.toBeInstanceOf(RateLimitedError);
    expect(bcrypt.compare).not.toHaveBeenCalled();
  });

  it('正しいパスワードのログインは、上限を超えて繰り返しても枠を使わず、ログインできる', async () => {
    givenUser(new Date(), true);

    for (let i = 0; i < 12; i++) {
      await expect(authorize(credentials)).resolves.toMatchObject({ email: credentials.email });
    }
    expect(slotsInUse()).toBe(0);
  });

  it('未確認のアカウントに正しいパスワードでログインしても、枠を使わない', async () => {
    givenUser(null, true);
    vi.mocked(hasActiveVerificationToken).mockResolvedValue(true);

    for (let i = 0; i < 12; i++) {
      await expect(authorize(credentials)).rejects.toBeInstanceOf(EmailNotVerifiedError);
    }
    expect(slotsInUse()).toBe(0);
  });

  it('利用者が見つからない失敗も数える', async () => {
    vi.mocked(getUser).mockResolvedValue(null);
    for (let i = 0; i < 5; i++) {
      await authorize(wrong(credentials.email));
    }

    await expect(authorize(wrong(credentials.email))).rejects.toBeInstanceOf(RateLimitedError);
  });

  it('上限に達した要求は、取った枠を返し、数を増やさない', async () => {
    givenUser(new Date(), false);
    for (let i = 0; i < 5; i++) {
      await authorize(wrong(credentials.email));
    }
    const before = slotsInUse();

    await expect(authorize(wrong(credentials.email))).rejects.toBeInstanceOf(RateLimitedError);
    expect(slotsInUse()).toBe(before);
  });

  it('上限で拒んだときは、warn を残す', async () => {
    givenUser(new Date(), false);
    for (let i = 0; i < 5; i++) {
      await authorize(wrong(credentials.email));
    }
    vi.mocked(logger.warn).mockClear();

    await expect(authorize(wrong(credentials.email))).rejects.toBeInstanceOf(RateLimitedError);
    expect(logger.warn).toHaveBeenCalledWith(
      { email: credentials.email },
      'Login rate limit exceeded',
    );
  });

  it('確認メールの再送が上限に達したときは、送らずに warn を残す', async () => {
    givenUser(null, true);
    vi.mocked(hasActiveVerificationToken).mockResolvedValue(false);
    await expect(authorize(credentials)).rejects.toBeInstanceOf(EmailNotVerifiedError);
    vi.mocked(logger.warn).mockClear();

    await expect(authorize(credentials)).rejects.toBeInstanceOf(EmailNotVerifiedError);
    expect(issueVerificationEmail).toHaveBeenCalledTimes(1);
    expect(logger.warn).toHaveBeenCalledWith(
      { email: credentials.email },
      'Verification email resend limit exceeded',
    );
  });

  it('接続元の上限で拒んだ要求は、そのアドレスの枠を使わない', async () => {
    givenUser(new Date(), false);
    for (let i = 0; i < 10; i++) {
      await authorize(wrong(`user${i}@example.com`));
    }

    await expect(authorize(wrong('fresh@example.com'))).rejects.toBeInstanceOf(RateLimitedError);
    fromIp('198.51.100.9');
    // fresh@ の枠は減っていないので、別の接続元から5回まで bcrypt に届く
    vi.mocked(bcrypt.compare).mockClear();
    for (let i = 0; i < 5; i++) {
      await authorize(wrong('fresh@example.com'));
    }
    expect(bcrypt.compare).toHaveBeenCalledTimes(5);
  });

  it('同じアドレスに同時に50件送っても、bcrypt に届くのは上限の5件まで', async () => {
    givenUser(new Date(), false);
    vi.mocked(bcrypt.compare).mockImplementation(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      return false;
    });

    const results = await Promise.allSettled(
      Array.from({ length: 50 }, () => authorize(wrong(credentials.email))),
    );

    expect(bcrypt.compare).toHaveBeenCalledTimes(5);
    expect(
      results.filter((r) => r.status === 'rejected' && r.reason instanceof RateLimitedError),
    ).toHaveLength(45);
  });

  it('同じ接続元から別々のアドレスへ同時に50件送っても、bcrypt に届くのは上限の10件まで', async () => {
    givenUser(new Date(), false);
    vi.mocked(bcrypt.compare).mockImplementation(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      return false;
    });

    await Promise.allSettled(
      Array.from({ length: 50 }, (_, i) => authorize(wrong(`user${i}@example.com`))),
    );

    expect(bcrypt.compare).toHaveBeenCalledTimes(10);
  });

  it('枠を返す処理が失敗しても、ログインの結果は変えない', async () => {
    givenUser(new Date(), true);
    vi.mocked(cache.decrement).mockRejectedValue(new Error('redis down'));

    await expect(authorize(credentials)).resolves.toMatchObject({ email: credentials.email });
  });

  it('利用者の照会が失敗したときは、取った枠を返す', async () => {
    vi.mocked(getUser).mockRejectedValue(new Error('db down'));

    await expect(authorize(credentials)).rejects.toThrow('db down');
    expect(slotsInUse()).toBe(0);
  });

  it('上限の手前なら、正しいパスワードでログインできる', async () => {
    givenUser(new Date(), false);
    for (let i = 0; i < 4; i++) {
      await authorize(wrong(credentials.email));
    }
    givenUser(new Date(), true);

    await expect(authorize(credentials)).resolves.toMatchObject({ email: credentials.email });
  });

  it.each([
    ['利用者の行が無い', null],
    ['password_hash が無い', { email: credentials.email, password_hash: null }],
  ])('%sときも、ログインの手順を同じにそろえ、bcrypt.compare を1回通す', async (_case, user) => {
    vi.mocked(getUser).mockResolvedValue(user as never);
    vi.mocked(bcrypt.compare).mockImplementation(async () => false);

    await expect(authorize(credentials)).resolves.toBeNull();
    expect(bcrypt.compare).toHaveBeenCalledTimes(1);
  });

  it('ダミーのハッシュとの比較の結果は、ログインの可否に使わない', async () => {
    vi.mocked(getUser).mockResolvedValue(null);
    vi.mocked(bcrypt.compare).mockImplementation(async () => true);

    await expect(authorize(credentials)).resolves.toBeNull();
  });

  it('未確認のアカウントに同時にログインしても、確認メールは1通だけ送る', async () => {
    givenUser(null, true);
    vi.mocked(hasActiveVerificationToken).mockResolvedValue(false);

    const results = await Promise.allSettled(
      Array.from({ length: 5 }, () => authorize(credentials)),
    );

    expect(results.every((r) => r.status === 'rejected')).toBe(true);
    expect(issueVerificationEmail).toHaveBeenCalledTimes(1);
  });

  it('未確認のアカウントでは、トークンの期限が切れるたびにログインしても、確認メールは1日3回で止まる', async () => {
    givenUser(null, true);
    vi.mocked(hasActiveVerificationToken).mockResolvedValue(false);

    for (let i = 0; i < 5; i++) {
      await expect(authorize(credentials)).rejects.toBeInstanceOf(EmailNotVerifiedError);
      for (const key of counts.keys()) if (key.includes(':resend:hour:')) counts.delete(key);
    }

    expect(issueVerificationEmail).toHaveBeenCalledTimes(3);
  });

  it('Redis が使えないときは、回数を数えずにログインを通す', async () => {
    vi.mocked(cache.increment).mockResolvedValue(null);
    vi.mocked(cache.decrement).mockResolvedValue(null);
    givenUser(new Date(), true);

    await expect(authorize(credentials)).resolves.toMatchObject({ email: credentials.email });
    expect(bcrypt.compare).toHaveBeenCalledTimes(1);
  });

  it('128 文字のパスワードは、bcrypt に渡す', async () => {
    givenUser(new Date(), false);

    await expect(authorize({ ...credentials, password: 'a'.repeat(128) })).resolves.toBeNull();
    expect(bcrypt.compare).toHaveBeenCalledTimes(1);
  });

  it('形の誤った入力は、回数を数えない', async () => {
    givenUser(new Date(), true);

    await authorize({ ...credentials, password: 'a'.repeat(129) });
    await authorize({ ...credentials, password: 'short' });

    expect(cache.increment).not.toHaveBeenCalled();
  });

  it('129 文字のパスワードは、bcrypt を呼ばずに拒否する', async () => {
    givenUser(new Date(), true);

    await expect(authorize({ ...credentials, password: 'a'.repeat(129) })).resolves.toBeNull();
    expect(bcrypt.compare).not.toHaveBeenCalled();
  });
});
