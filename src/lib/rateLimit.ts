import { createHash } from 'node:crypto';
import { isIPv4, isIPv6 } from 'node:net';
import { headers } from 'next/headers';
import { NextResponse } from 'next/server';
import { auth } from '@/auth';
import { cache } from '@/lib/cache/client';
import { logger } from '@/lib/logger';

const USER_LIMIT_PER_MINUTE = 60;
const WINDOW_SECONDS = 60;
const SIGNUP_LIMIT_PER_IP = 10;
const SIGNUP_LIMIT_PER_ADDRESS = 3;
const SIGNUP_WINDOW_SECONDS = 60 * 60;
const LOGIN_LIMIT_PER_IP = 10;
const LOGIN_LIMIT_PER_ADDRESS = 5;
const LOGIN_WINDOW_SECONDS = 15 * 60;
const VERIFY_EMAIL_LIMIT_PER_IP = 10;
const VERIFY_EMAIL_WINDOW_SECONDS = 60 * 60;
const RESEND_LIMIT_PER_HOUR = 1;
const RESEND_WINDOW_HOUR_SECONDS = 60 * 60;
const RESEND_LIMIT_PER_DAY = 3;
const RESEND_WINDOW_DAY_SECONDS = 24 * 60 * 60;

/**
 * このキーの呼び出しが、窓の間に limit を超えたかどうか。
 *
 * ponytail: 固定窓なので、窓の境目では瞬間的に limit の2倍まで通る。
 * 上げる条件: 窓の境目の2倍が許容できない経路（課金・外部 API の割り当てに直結するもの）を足すとき。
 * そのときは Redis のスライディングウィンドウ（sorted set）に替える。
 * Redis が使えないときは制限しない（キャッシュと同じく、落ちてもアプリは動かす）。
 */
export async function isRateLimited(
  key: string,
  limit: number,
  windowSeconds: number,
): Promise<boolean> {
  const count = await cache.increment(`ratelimit:${key}`, windowSeconds);
  return count !== null && count > limit;
}

/** セッションから取り出した user.id が、計数に使える非空文字列かどうか */
function isValidUserId(userId: unknown): userId is string {
  return typeof userId === 'string' && userId.trim().length > 0;
}

/** ログイン中のユーザーがこの経路の上限を超えたかどうか。ユーザーが不明なら通さない */
export async function isUserRateLimited(routeName: string): Promise<boolean> {
  const userId = (await auth())?.user?.id;

  if (!isValidUserId(userId)) {
    return true;
  }

  return isRateLimited(`${routeName}:${userId}`, USER_LIMIT_PER_MINUTE, WINDOW_SECONDS);
}

/**
 * 接続元を数える単位。IPv6 は1契約に /64 が割り当たるので、/64 をひとつに数える。
 * ヘッダが無い要求と IP として読めない値は、まとめてひとつに数える。
 * X-Forwarded-For は使わない。途中のプロキシの設定で値が変わるうえ、その設定は
 * このリポジトリに無い。
 *
 * ponytail: LAN から直接届く要求はヘッダを偽装できるので、この単位の制限は効かない
 * （k8s/README.md）。塞ぐならトンネルの外を Traefik で拒否する。
 */
function clientNetwork(ip: string): string {
  if (isIPv4(ip)) {
    return ip;
  }
  if (!isIPv6(ip)) {
    return 'unknown';
  }
  const [head, tail] = ip.split('::').map((part) => (part ? part.split(':') : []));
  const groups = tail
    ? [...head, ...Array(8 - head.length - tail.length).fill('0'), ...tail]
    : head;
  const prefix = groups.slice(0, 4).map((group) => parseInt(group, 16).toString(16));
  return `${prefix.join(':')}::/64`;
}

/**
 * 同じ受信箱に届く別名をひとつに数えるための形。Redis のキーと障害時のログに
 * 残るのでハッシュにする。Gmail のドットはプロバイダ依存なので畳まない。
 */
function addressKey(email: string): string {
  const lowered = email.toLowerCase();
  const at = lowered.lastIndexOf('@');
  const address = lowered.slice(0, at).split('+')[0] + lowered.slice(at);
  return createHash('sha256').update(address).digest('hex');
}

async function isIpRateLimited(name: string, limit: number, windowSeconds: number) {
  const ip = (await headers()).get('cf-connecting-ip') ?? '';
  return isRateLimited(`${name}:ip:${clientNetwork(ip)}`, limit, windowSeconds);
}

/** 接続元の上限で止めた要求は、アドレスの枠を減らさない */
async function isIpOrAddressRateLimited(
  name: string,
  email: string,
  limits: { ip: number; address: number; windowSeconds: number },
) {
  return (
    (await isIpRateLimited(name, limits.ip, limits.windowSeconds)) ||
    isRateLimited(`${name}:address:${addressKey(email)}`, limits.address, limits.windowSeconds)
  );
}

/**
 * 未ログインの登録を制限する。送信先のメールとパスワードのハッシュ化を守るので、
 * どちらより先に呼ぶ。接続元の上限で止めた要求は、そのアドレスの枠を減らさない。
 */
export function isSignupRateLimited(email: string): Promise<boolean> {
  return isIpOrAddressRateLimited('signup', email, {
    ip: SIGNUP_LIMIT_PER_IP,
    address: SIGNUP_LIMIT_PER_ADDRESS,
    windowSeconds: SIGNUP_WINDOW_SECONDS,
  });
}

/** 読むだけの判定。Redis が使えない・キーが無いときは制限しない */
async function hasReached(key: string, limit: number): Promise<boolean> {
  const result = await cache.get<number>(`ratelimit:${key}`);
  return result.hit && typeof result.value === 'number' && result.value >= limit;
}

const loginIpKey = async () => {
  const ip = (await headers()).get('cf-connecting-ip') ?? '';
  return `login:ip:${clientNetwork(ip)}`;
};
const loginAddressKey = (email: string) => `login:address:${addressKey(email)}`;

/**
 * パスワードのログインが、失敗の回数の上限に達しているか。読むだけで、数は増やさない。
 * bcrypt より先に呼ぶ。接続元ごとに15分10回・アドレスごとに15分5回まで。
 *
 * ponytail: 判定と recordLoginFailure の間（bcrypt の計算を挟む）は別の操作なので、
 * 同時に届いた要求は、最初の失敗が記録される前に、すべて判定を通る。超える数に
 * アプリ側の上限は無く、同時に送れた数で決まる。上げる条件: 同時送信で枠が意味を
 * 失うと分かったとき。判定で枠を先に取り、正しいログインで戻す形に替える。
 */
export async function isLoginRateLimited(email: string): Promise<boolean> {
  return (
    (await hasReached(await loginIpKey(), LOGIN_LIMIT_PER_IP)) ||
    hasReached(loginAddressKey(email), LOGIN_LIMIT_PER_ADDRESS)
  );
}

/** ログインに失敗したときだけ呼ぶ。接続元とアドレスの両方の数を増やす */
export async function recordLoginFailure(email: string): Promise<void> {
  await Promise.all([
    cache.increment(`ratelimit:${await loginIpKey()}`, LOGIN_WINDOW_SECONDS),
    cache.increment(`ratelimit:${loginAddressKey(email)}`, LOGIN_WINDOW_SECONDS),
  ]);
}

/** メール確認の POST を、接続元ごとに制限する。トークンの照会より先に呼ぶ */
export function isVerifyEmailRateLimited(): Promise<boolean> {
  return isIpRateLimited('verify-email', VERIFY_EMAIL_LIMIT_PER_IP, VERIFY_EMAIL_WINDOW_SECONDS);
}

/**
 * 確認メールの再送を、アドレスごとに1時間1通・1日3通で制限する。
 * 送る直前に呼ぶ。数えるのと判定が1回の操作なので、同時に来ても1時間の枠は1つしか取れない。
 * 1時間の枠で止めた要求は、1日の枠を減らさない。
 */
export async function isResendRateLimited(email: string): Promise<boolean> {
  const key = addressKey(email);
  return (
    (await isRateLimited(
      `resend:hour:${key}`,
      RESEND_LIMIT_PER_HOUR,
      RESEND_WINDOW_HOUR_SECONDS,
    )) || isRateLimited(`resend:day:${key}`, RESEND_LIMIT_PER_DAY, RESEND_WINDOW_DAY_SECONDS)
  );
}

/**
 * 課金される上流を呼ぶルートを、ユーザーごと・ルートごとに制限する。
 * セッションがあっても id が空のことがある（jwtCallback が DB から引けなかったとき）。
 * 数えられないので通さない。
 */
export async function withUserRateLimit<T extends NextResponse>(
  routeName: string,
  handler: (userId: string) => Promise<T>,
): Promise<T | NextResponse<{ error: string }>> {
  const session = await auth();
  const userId = session?.user?.id;

  if (!isValidUserId(userId)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  if (await isRateLimited(`${routeName}:${userId}`, USER_LIMIT_PER_MINUTE, WINDOW_SECONDS)) {
    logger.warn({ routeName, userId }, 'Rate limit exceeded');
    return NextResponse.json(
      { error: 'Too many requests' },
      { status: 429, headers: { 'Retry-After': String(WINDOW_SECONDS) } },
    );
  }

  return handler(userId);
}
