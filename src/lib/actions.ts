'use server';

import { randomUUID } from 'node:crypto';
import bcrypt from 'bcrypt';
import { redirect } from 'next/navigation';
import { AuthError } from 'next-auth';
import { z } from 'zod';
import { signIn } from '@/auth';
import { EmailNotVerifiedError, RateLimitedError } from '@/auth/providers/credentials';
import { Prisma } from '@/generated/prisma/client';
import { isDatabaseUnavailableError, logDatabaseError } from '@/lib/apiErrorUtils';
import { issueVerificationEmail } from '@/lib/email';
import { logger, maskEmail } from '@/lib/logger';
import prisma from '@/lib/prisma';
import { CONSTRAINTS, isViolationOf } from '@/lib/prismaConstraints';
import { isSignupRateLimited } from '@/lib/rateLimit';

// 確認メールのトークンは1時間で切れるが、未確認のままログインすると送り直す。
// その経路が使える間は残す
const UNVERIFIED_SIGNUP_TTL_MS = 7 * 24 * 60 * 60 * 1000;

// これより前は未確認でもパスワードでログインできた（確認の必須化が本番に入った時刻）。
// 使われていた行かもしれないので、自動では消さない
const UNVERIFIED_LOGIN_BLOCKED_AT = new Date('2026-11-02T06:30:00Z');

const SignupFormSchema = z.object({
  name: z.string().min(2, { message: '名前は2文字以上で入力してください。' }),
  email: z.string().email({ message: '有効なメールアドレスを入力してください。' }),
  password: z
    .string()
    .min(8, { message: 'パスワードは8文字以上である必要があります。' })
    .max(128, { message: 'パスワードは128文字以下である必要があります。' })
    .refine((password) => /[A-Z]/.test(password), {
      message: 'パスワードは大文字を1文字以上含む必要があります。',
    })
    .refine((password) => /[a-z]/.test(password), {
      message: 'パスワードは小文字を1文字以上含む必要があります。',
    })
    .refine((password) => /[0-9]/.test(password), {
      message: 'パスワードは数字を1文字以上含む必要があります。',
    })
    .refine((password) => /[!@#$%^&*.\-_]/.test(password), {
      message: 'パスワードは特殊文字(!@#$%^&*._-)を1文字以上含む必要があります。',
    }),
});

/**
 * 古い未確認の登録を片付ける。行は signup でしか増えないので、ここで総量を抑えられる。
 * 失敗しても登録は止めない（次の signup でまた消せる）。
 * ただし DB 障害は投げ直す。この先の登録も失敗するので、呼び出し元でログを1件にまとめる。
 */
async function purgeStaleSignups() {
  const now = Date.now();

  try {
    await prisma.users.deleteMany({
      where: {
        email_verified_at: null,
        password_hash: { not: null },
        is_sso_user: false,
        identities: { none: {} },
        created_at: {
          gte: UNVERIFIED_LOGIN_BLOCKED_AT,
          lt: new Date(now - UNVERIFIED_SIGNUP_TTL_MS),
        },
      },
    });
    await prisma.verification_tokens.deleteMany({
      where: { expires_at: { lte: new Date(now) } },
    });
  } catch (err) {
    if (isDatabaseUnavailableError(err)) {
      throw err;
    }
    logger.error({ err }, 'Failed to purge stale signups');
  }
}

export async function signup(_prevState: string | undefined, formData: FormData) {
  const validatedFields = SignupFormSchema.safeParse(Object.fromEntries(formData.entries()));

  if (!validatedFields.success) {
    const fieldErrors = validatedFields.error.flatten().fieldErrors;
    return fieldErrors.password?.[0] || fieldErrors.email?.[0] || fieldErrors.name?.[0];
  }

  const { name, email, password } = validatedFields.data;

  // メールアドレスを小文字に正規化
  const normalizedEmail = email.toLowerCase().trim();

  if (await isSignupRateLimited(normalizedEmail)) {
    logger.warn({ email: maskEmail(normalizedEmail) }, 'Signup rate limit exceeded');
    return '試行回数が上限に達しました。時間をおいて再度お試しください。';
  }

  let emailSent = false;

  try {
    await purgeStaleSignups();

    const password_hash = await bcrypt.hash(password, 10);
    const userId = randomUUID();

    // usersテーブルに認証+プロフィール情報を統合して保存
    await prisma.users.create({
      data: {
        id: userId,
        email: normalizedEmail,
        password_hash,
        name,
        // 通常登録時はメール未検証（email_verified_atはnull）
      },
    });

    // メール検証トークンを生成して送信
    try {
      emailSent = await issueVerificationEmail(normalizedEmail);

      if (!emailSent) {
        logger.error({ email: maskEmail(normalizedEmail) }, 'Failed to send verification email');
      }
    } catch (emailError) {
      // メール送信失敗してもユーザー登録は成功させる
      if (!logDatabaseError(emailError, { action: 'signup', email: maskEmail(normalizedEmail) })) {
        logger.error(
          { email: maskEmail(normalizedEmail), error: emailError },
          'Email sending error during signup',
        );
      }
    }
  } catch (error) {
    if (logDatabaseError(error, { action: 'signup' })) {
      return 'ユーザーの作成に失敗しました。時間をおいて再度お試しください。';
    }

    logger.error({ error }, 'Signup error');

    // Prisma Known Request Error (P2002, P2003, P2025 等)
    if (error instanceof Prisma.PrismaClientKnownRequestError) {
      switch (error.code) {
        case 'P2002': {
          // Unique constraint violation
          // error.meta の形は driver adapter の有無とバージョンで変わるため、
          // meta.target を直接読まない（#161）
          if (isViolationOf(error, CONSTRAINTS.usersEmail)) {
            return 'このメールアドレスは既に使用されています。';
          }
          return 'このデータは既に登録されています。';
        }

        case 'P2003': {
          // Foreign key constraint violation
          logger.error({ code: error.code }, 'Foreign key constraint violation');
          return 'ユーザーの作成に失敗しました。時間をおいて再度お試しください。';
        }

        case 'P2025': {
          // Record not found
          logger.error({ code: error.code }, 'Required data not found');
          return 'ユーザーの作成に失敗しました。時間をおいて再度お試しください。';
        }

        default:
          logger.error({ code: error.code }, 'Unhandled Prisma error code');
          return 'ユーザーの作成に失敗しました。時間をおいて再度お試しください。';
      }
    }

    // Prisma Validation Error
    if (error instanceof Prisma.PrismaClientValidationError) {
      logger.error({ err: error }, 'Prisma validation error');
      return 'データの検証に失敗しました。入力内容を確認してください。';
    }

    // Generic error fallback
    if (error instanceof Error) {
      logger.error({ err: error }, 'Unexpected error');
    }

    return 'ユーザーの作成に失敗しました。時間をおいて再度お試しください。';
  }

  // 送れなかったときも登録は残る。ログインすると確認メールを送り直す
  redirect(emailSent ? '/auth/check-email' : '/auth/check-email?sent=0');
}

export async function authenticate(_prevState: string | undefined, formData: FormData) {
  try {
    await signIn('credentials', formData);
  } catch (error) {
    // Type guard: ensure error is an Error object
    if (!(error instanceof Error)) {
      return '予期しないエラーが発生しました。';
    }

    if (error instanceof AuthError) {
      switch (error.type) {
        case 'CredentialsSignin':
          if (error instanceof EmailNotVerifiedError) {
            return 'メールアドレスが確認できていません。確認メールのリンクを開いてください。';
          }
          if (error instanceof RateLimitedError) {
            return '試行回数が上限に達しました。時間をおいて再度お試しください。';
          }
          return 'メールアドレスまたはパスワードが正しくありません。';
        case 'CallbackRouteError': {
          // authorize の中で起きた例外は、Auth.js が cause.err に入れて届ける
          const cause = error.cause?.err;
          if (logDatabaseError(cause, { action: 'authenticate' })) {
            return '一時的に利用できません。時間をおいて再度お試しください。';
          }
          logger.error({ err: cause }, 'Login failed');
          return 'ログイン処理中にエラーが発生しました。';
        }
        default:
          return '予期しないエラーが発生しました。';
      }
    }
    throw error;
  }
  // 成功時は、signIn が自分で遷移の例外を投げる（遷移先は src/auth/config.ts の redirect コールバック）。
  // ここへは届かないので、遷移を書き足さない（ローカルで、この位置の遷移先を変えても、成功時の遷移が変わらないことを確かめた）
}
