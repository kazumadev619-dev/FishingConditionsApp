import type { Account, User } from 'next-auth';
import type { JWT } from 'next-auth/jwt';
import { beforeEach, expect, it, vi } from 'vitest';
import { Prisma } from '@/generated/prisma/client';
import { logger } from '@/lib/logger';
import prisma from '@/lib/prisma';
import { jwtCallback } from './jwtCallback';

vi.mock('@/lib/logger', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/logger')>()),
  logger: { error: vi.fn() },
}));
vi.mock('@/lib/prisma', () => ({ default: { users: { findUnique: vi.fn() } } }));

// DB には owner@example.com の行だけがある
const DB_ID = '11111111-1111-4111-8111-111111111111';
// Auth.js は DB を持たないので、OAuth のユーザーに自前の UUID を振る（users には無い id）
const AUTHJS_ID = '22222222-2222-4222-8222-222222222222';

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(prisma.users.findUnique).mockImplementation((async (args: {
    where: { email?: string };
  }) => (args.where.email === 'owner@example.com' ? { id: DB_ID } : null)) as never);
});

it('Google のログインでは DB の id をトークンに入れる', async () => {
  const token = await jwtCallback({
    token: {} as JWT,
    user: { id: AUTHJS_ID, email: 'Owner@Example.com' } as User,
    account: { provider: 'google' } as Account,
  });

  expect(token.id).toBe(DB_ID);
});

// 守る状態: メールの前後の空白と大文字小文字は無視して、users の行を引く
it('Google のログインでは、前後に空白のあるメールでも DB の id を引ける', async () => {
  const token = await jwtCallback({
    token: {} as JWT,
    user: { id: AUTHJS_ID, email: '  Owner@Example.com ' } as User,
    account: { provider: 'google' } as Account,
  });

  expect(token.id).toBe(DB_ID);
});

// 守る状態: users に無い id をセッションに載せない（お気に入りの登録が外部キー違反になる。#69 の c67273b）
it('Google のログインで DB に行が無ければ、Auth.js の id をトークンに入れない', async () => {
  const token = await jwtCallback({
    token: {} as JWT,
    user: { id: AUTHJS_ID, email: 'stranger@example.com' } as User,
    account: { provider: 'google' } as Account,
  });

  // 値は問わない（空でも undefined でもよい）。users の id（UUID）が載らず、Auth.js の id も載らないこと
  expect(token.id).not.toBe(AUTHJS_ID);
  expect(token.id).not.toBe(DB_ID);
});

// 守る状態: パスワードのログインでも、セッションに users の id が載る。
// 期待値: docs/reference/authentication-diagrams.md のログインの図（token.id = user.id。user は authorize が返した users の行）
it('メールとパスワードのログインでは、authorize が返したユーザーの id とメールをトークンに入れる', async () => {
  const token = await jwtCallback({
    token: {} as JWT,
    user: { id: DB_ID, email: 'owner@example.com' } as User,
    account: { provider: 'credentials' } as Account,
  });

  expect(token).toMatchObject({ id: DB_ID, email: 'owner@example.com' });
});

// 守る状態: UUID でない id を持つ古いトークンは、メールで users の id に引き直す（#69 の c67273b、#2 の 5d6f391）
it('UUID でない id のトークンは、メールで DB の id に直す', async () => {
  const token = await jwtCallback({
    token: { email: 'Owner@Example.com', id: 'legacy-id' } as JWT,
  });

  expect(token.id).toBe(DB_ID);
});

// 守る状態（#375）: id が空のトークンは、次の更新でメールから users の id に直る。
// 空のまま残ると、ログインしているのに、お気に入りの登録・削除が 401 になる状態が、トークンの期限（7日）まで続く。
it.each([
  ['id が空文字', { email: 'Owner@Example.com', id: '' }],
  ['id が無い', { email: 'Owner@Example.com' }],
])('%sのトークンは、メールで DB の id に直す', async (_case, token) => {
  const result = await jwtCallback({ token: token as JWT });

  expect(result.id).toBe(DB_ID);
});

it('DB に行が無いままのトークンは、id を直さずに返す（ログインは失敗させない）', async () => {
  const result = await jwtCallback({ token: { email: 'stranger@example.com', id: '' } as JWT });

  expect(result.id).toBe('');
});

// 守る状態: UUID の id を持つトークンは、更新で触らない（UUID でないときだけ引き直す。#375 の (b)、#69 の c67273b のコメント）。
// DB の id と違う UUID を置いて、引き直したら値が変わるようにしている。
it('UUID の id を持つトークンは、DB の id と違っても、更新で書き換えない', async () => {
  const result = await jwtCallback({ token: { email: 'owner@example.com', id: AUTHJS_ID } as JWT });

  expect(result.id).toBe(AUTHJS_ID);
});

// 守る状態: メールの無いトークンでは、DB を引かずにそのまま返す（引き直しはメールがあるときだけ。#375 の (b)）
it('メールの無いトークンは、id が空でも例外を投げず、そのまま返す', async () => {
  const result = await jwtCallback({ token: { id: '' } as JWT });

  expect(result).toEqual({ id: '' });
});

// 守る状態: 更新でも、メールの前後の空白と大文字小文字は無視して users の行を引く（上の Google のログインと同じ。
// トークンの email はログイン時の user.email をそのまま入れるので、空白が残りうる）
it('前後に空白のあるメールのトークンでも、DB の id に直す', async () => {
  const result = await jwtCallback({ token: { email: '  Owner@Example.com ', id: '' } as JWT });

  expect(result.id).toBe(DB_ID);
});

// ここから DB 障害（#482 の3）。期待値: docs/reference/api-error-handling.md「DB を使う入口」の8・9
const dbDown = () =>
  new Prisma.PrismaClientKnownRequestError("Can't reach database server", {
    code: 'P1001',
    clientVersion: 'test',
  });
const dbErrorLog = [
  [
    expect.objectContaining({ type: 'DB_ERROR', code: 'P1001', email: 'ow***@example.com' }),
    'Database request failed',
  ],
];
const googleLogin = () =>
  jwtCallback({
    token: {} as JWT,
    user: { id: AUTHJS_ID, email: 'owner@example.com' } as User,
    account: { provider: 'google' } as Account,
  });

it('Google のログイン直後の DB 障害は、DB_ERROR を残して投げ直す', async () => {
  const failure = dbDown();
  vi.mocked(prisma.users.findUnique).mockRejectedValue(failure);

  await expect(googleLogin()).rejects.toBe(failure);

  expect(vi.mocked(logger.error).mock.calls).toEqual(dbErrorLog);
});

// 守る状態（オーナーの決定 Q4）: DB に届かないのは認証の失敗ではないので、旧トークンを捨てない
it.each([
  ['UUID でない id', { email: 'owner@example.com', id: 'legacy-id' }],
  ['空の id', { email: 'owner@example.com', id: '' }],
])('旧トークン（%s）の引き直しが DB 障害なら、トークンを変えずに返す', async (_case, token) => {
  vi.mocked(prisma.users.findUnique).mockRejectedValue(dbDown());

  await expect(jwtCallback({ token: { ...token } as JWT })).resolves.toEqual(token);

  expect(vi.mocked(logger.error).mock.calls).toEqual(dbErrorLog);
});

it.each([
  ['Google のログイン直後', googleLogin],
  ['旧トークンの引き直し', () => jwtCallback({ token: { email: 'owner@example.com' } as JWT })],
])('%sの DB 障害でない例外は、そのまま投げ、DB_ERROR を出さない', async (_case, run) => {
  const failure = new Error('column does not exist');
  vi.mocked(prisma.users.findUnique).mockRejectedValue(failure);

  await expect(run()).rejects.toBe(failure);

  expect(logger.error).not.toHaveBeenCalled();
});

// 守る状態（#553 で再発行をやめたあと）: 引き直した id は Cookie に保存されないので、古いトークンは
// 次の要求でも、同じトークンのまま渡される。そのたびに、メールで DB の id に引き直す（#375、#482）。
// 引き直しが一度きりだと思い込んで省くと、id が空のまま、お気に入りが 401 になる状態が戻る。
it('保存されない古いトークンは、要求のたびに、同じ id に引き直す', async () => {
  const stale = { email: 'owner@example.com', id: '' } as JWT;

  const first = await jwtCallback({ token: { ...stale } });
  const second = await jwtCallback({ token: { ...stale } });

  expect(first.id).toBe(DB_ID);
  expect(second.id).toBe(DB_ID);
});
