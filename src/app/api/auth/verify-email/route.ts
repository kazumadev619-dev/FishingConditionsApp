import bcrypt from 'bcrypt';
import { type NextRequest, NextResponse } from 'next/server';
import { logDatabaseError } from '@/lib/apiErrorUtils';
import { logger } from '@/lib/logger';
import prisma from '@/lib/prisma';
import { isVerifyEmailRateLimited, reserveLoginAttempt } from '@/lib/rateLimit';
import { readBodyWithin, SMALL_BODY_LIMIT_BYTES } from '@/lib/requestBody';
import { deleteVerificationToken, verifyToken } from '@/lib/token';

/**
 * メール検証エンドポイント
 * POST /api/auth/verify-email（/auth/verify-email のボタンから）
 *
 * GET を置かない。メールのスキャナがリンクを開くだけで確認済みになるのを防ぐ
 */
export async function POST(request: NextRequest) {
  // 303 にしないと、遷移先にも POST が飛ぶ。request.url はトンネルの外の URL と
  // 一致しないので、Location は相対パスにする
  const redirectTo = (path: string) =>
    new NextResponse(null, { status: 303, headers: { Location: path } });

  try {
    if (await isVerifyEmailRateLimited()) {
      logger.warn({ route: '/api/auth/verify-email' }, 'Rate limit exceeded');
      return redirectTo('/auth/verification-error?error=rate_limited');
    }

    const body = await readBodyWithin(request, SMALL_BODY_LIMIT_BYTES);
    if (body === null) {
      return NextResponse.json({ error: 'Payload too large' }, { status: 413 });
    }

    // 送信元のフォームは enctype を指定していないので、届くのは application/x-www-form-urlencoded
    const form = new URLSearchParams(body);
    const token = form.get('token');

    if (!token) {
      return redirectTo('/auth/verification-error?error=missing_token');
    }

    // トークンを検証
    const email = await verifyToken(token);

    if (!email) {
      return redirectTo('/auth/verification-error?error=invalid_token');
    }

    // ユーザーを取得
    const user = await prisma.users.findUnique({
      where: { email },
    });

    if (!user) {
      // トークンを削除
      await deleteVerificationToken(token);
      return redirectTo('/auth/verification-error?error=user_not_found');
    }

    if (!user.email_verified_at) {
      // ログインと同じ枠で数える。違ったときだけ枠を使い、それ以外（合った、障害）では返す
      const attempt = await reserveLoginAttempt(user.email);
      if (attempt.limited) {
        logger.warn({ route: '/api/auth/verify-email' }, 'Rate limit exceeded');
        return redirectTo('/auth/verification-error?error=rate_limited');
      }

      let failed = false;
      try {
        // 登録したときのパスワードと合ったときだけ確認する
        const password = form.get('password') ?? '';
        if (
          password.length > 128 ||
          !user.password_hash ||
          !(await bcrypt.compare(password, user.password_hash))
        ) {
          failed = true;
          // リンクは使えるまま、同じ画面で入れ直してもらう
          return redirectTo(
            `/auth/verify-email?${new URLSearchParams({ token, error: 'password' })}`,
          );
        }

        // メール検証完了: email_verified_atを更新（読んだ後に変わった行は更新しない）
        const { count } = await prisma.users.updateMany({
          where: { id: user.id, password_hash: user.password_hash, email_verified_at: null },
          data: {
            email_verified_at: new Date(),
          },
        });

        // 0件は、二重の送信で先に確認が済んだか、行が消えた・変わったとき。後のほうは確認が済んでいない
        if (count === 0) {
          const current = await prisma.users.findUnique({ where: { id: user.id } });
          if (!current?.email_verified_at) {
            await deleteVerificationToken(token);
            return redirectTo('/auth/verification-error?error=invalid_token');
          }
        }
      } finally {
        if (!failed) {
          await attempt.release();
        }
      }
    }

    // トークンを削除（使用済み）
    await deleteVerificationToken(token);

    // 検証成功ページにリダイレクト
    return redirectTo('/auth/verification-success');
  } catch (error) {
    // DB 障害ではリンクはまだ有効。開き直しを案内する
    if (logDatabaseError(error, { route: '/api/auth/verify-email' })) {
      return redirectTo('/auth/verification-error?error=unavailable');
    }
    logger.error({ err: error }, 'Email verification error');
    return redirectTo('/auth/verification-error?error=server_error');
  }
}
