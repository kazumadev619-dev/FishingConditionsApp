import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import prisma from './prisma';
import { hasActiveVerificationToken, verifyToken } from './token';

vi.mock('./logger', () => ({ logger: { warn: vi.fn(), error: vi.fn() }, maskEmail: vi.fn() }));
vi.mock('./prisma', () => ({
  default: { verification_tokens: { count: vi.fn(), findUnique: vi.fn(), delete: vi.fn() } },
}));

// 反証テスト（Antigravity が「時刻固定と戻り値」の観点で提案し、実装者が取り込んだ。仕様: #549、docs/reference/authentication.md）
describe('hasActiveVerificationToken', () => {
  const NOW = new Date('2026-12-19T00:00:00.000Z');

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  it('現在時刻より後に切れるトークンだけを数え、1件以上なら true、0件なら false を返す', async () => {
    vi.mocked(prisma.verification_tokens.count).mockResolvedValueOnce(1).mockResolvedValueOnce(0);

    await expect(hasActiveVerificationToken('owner@example.com')).resolves.toBe(true);
    await expect(hasActiveVerificationToken('owner@example.com')).resolves.toBe(false);

    expect(prisma.verification_tokens.count).toHaveBeenNthCalledWith(1, {
      where: { email: 'owner@example.com', expires_at: { gt: NOW } },
    });
  });
});

// 先に書いた境界テスト（実装者。期限ちょうどは無効: #549）
describe('verifyToken の期限の境界（期限ちょうどは無効）', () => {
  const NOW = new Date('2026-12-19T00:00:00.000Z');

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    vi.mocked(prisma.verification_tokens.delete).mockResolvedValue({} as never);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  const withExpiry = (offsetMs: number) =>
    vi.mocked(prisma.verification_tokens.findUnique).mockResolvedValue({
      email: 'owner@example.com',
      token: 't',
      expires_at: new Date(NOW.getTime() + offsetMs),
    } as never);

  it('期限の1ms前は有効で、メールアドレスを返し、削除しない', async () => {
    withExpiry(1);
    await expect(verifyToken('t')).resolves.toBe('owner@example.com');
    expect(prisma.verification_tokens.delete).not.toHaveBeenCalled();
  });

  it.each([
    ['期限ちょうど', 0],
    ['期限の1ms後', -1],
  ])('%sは無効で、トークンを削除する', async (_name, offsetMs) => {
    withExpiry(offsetMs);
    await expect(verifyToken('t')).resolves.toBeNull();
    expect(prisma.verification_tokens.delete).toHaveBeenCalledWith({ where: { token: 't' } });
  });
});
