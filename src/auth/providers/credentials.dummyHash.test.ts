import bcrypt from 'bcrypt';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { getUser } from '../utils/userRepository';
import { credentialsProvider } from './credentials';

// 実物の bcrypt を通す。モックの bcrypt では、ダミーのハッシュが壊れて即座に不一致になる退行を検知できない
vi.mock('bcrypt', async (importOriginal) => {
  const real = (await importOriginal<{ default: typeof import('bcrypt') }>()).default;
  return { default: { ...real, compare: vi.fn(real.compare) } };
});
vi.mock('@/auth', () => ({ auth: vi.fn() }));
vi.mock('@/lib/cache/client', () => ({
  cache: {
    increment: vi.fn().mockResolvedValue(1),
    get: vi.fn().mockResolvedValue({ hit: false }),
  },
}));
vi.mock('next/headers', () => ({
  headers: vi.fn(async () => new Headers({ 'cf-connecting-ip': '203.0.113.1' })),
}));
vi.mock('@/lib/logger', () => ({
  logger: { warn: vi.fn(), error: vi.fn() },
  maskEmail: (email: string) => email,
}));
vi.mock('@/lib/email', () => ({ issueVerificationEmail: vi.fn() }));
vi.mock('@/lib/token', () => ({ hasActiveVerificationToken: vi.fn() }));
vi.mock('../utils/userRepository', () => ({ getUser: vi.fn() }));

const { authorize } = (
  credentialsProvider as unknown as {
    options: { authorize: (credentials: unknown) => Promise<unknown> };
  }
).options;

afterEach(() => vi.clearAllMocks());

describe('ダミーのハッシュとの比較', () => {
  it.each([
    ['利用者の行が無い', null],
    ['password_hash が無い', { email: 'owner@example.com', password_hash: null }],
  ])(
    '%sときの比較は、cost 10 の正しい形式のハッシュに対して実際に計算する',
    async (_case, user) => {
      vi.mocked(getUser).mockResolvedValue(user as never);

      await expect(
        authorize({ email: 'owner@example.com', password: 'Passw0rd!' }),
      ).resolves.toBeNull();

      expect(bcrypt.compare).toHaveBeenCalledTimes(1);
      const hash = vi.mocked(bcrypt.compare).mock.calls[0][1];
      expect(bcrypt.getRounds(hash)).toBe(10);
      await expect(bcrypt.compare('Passw0rd!', hash)).resolves.toBe(false);
    },
  );
});
