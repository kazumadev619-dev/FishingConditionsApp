/**
 * Next から Go（Fishing-api）を呼ぶための内部トークン（#536、Fishing-api の ADR 0009）。
 * サーバー専用。userId には `auth()` で確かめた user.id だけを渡す。
 */
import { SignJWT } from 'jose';
import { FishingApiConfigError } from './types';

// ADR 0009: 32 バイト以上の乱数。Go は短い鍵では起動しない
const MIN_SECRET_BYTES = 32;

export async function createInternalToken(userId: string): Promise<string> {
  // 空の sub は Go が拒否するが、署名もしない
  if (!userId.trim()) {
    throw new Error('userId is required to create an internal token');
  }

  // 起動時には必須にしない。中継のフラグ（#537）が false の間は、Secret が無くてよい
  const key = new TextEncoder().encode(process.env.INTERNAL_TOKEN_SECRET ?? '');
  if (key.byteLength < MIN_SECRET_BYTES) {
    throw new FishingApiConfigError(
      `INTERNAL_TOKEN_SECRET must be at least ${MIN_SECRET_BYTES} bytes`,
    );
  }

  // iat と exp の差が 60 秒になるよう、時刻は 1 回だけ読む
  const issuedAt = Math.floor(Date.now() / 1000);
  return new SignJWT()
    .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
    .setIssuer('fishing-app')
    .setAudience('fishing-api')
    .setSubject(userId)
    .setIssuedAt(issuedAt)
    .setExpirationTime(issuedAt + 60)
    .sign(key);
}
