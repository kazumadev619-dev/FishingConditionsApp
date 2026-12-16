import bcrypt from 'bcrypt';
import { CredentialsSignin } from 'next-auth';
import Credentials from 'next-auth/providers/credentials';
import { z } from 'zod';
import { logDatabaseError } from '@/lib/apiErrorUtils';
import { issueVerificationEmail } from '@/lib/email';
import { logger, maskEmail } from '@/lib/logger';
import { isResendRateLimited, reserveLoginAttempt } from '@/lib/rateLimit';
import { hasActiveVerificationToken } from '@/lib/token';
import { getUser } from '../utils/userRepository';

export class EmailNotVerifiedError extends CredentialsSignin {
  code = 'email_not_verified';
}

export class RateLimitedError extends CredentialsSignin {
  code = 'rate_limited';
}

// 利用者の行や password_hash が無いときも、同じ手順で bcrypt.compare を1回通す。どの平文とも一致しない値
const DUMMY_PASSWORD_HASH = '$2b$10$PrDN.k6Sy9yH.e/OD0Ajqu7L1T0NaMEoHdtVAiAPidbNNmxNzKq.a';

/** 有効なトークンがある間は送らない。ログインのたびに同じ宛先へメールが飛ばないように */
async function resendVerificationEmail(email: string): Promise<void> {
  try {
    if (await hasActiveVerificationToken(email)) {
      return;
    }
    // 送る直前に枠を取る。同時のログインでも、送るのは1通だけ
    if (await isResendRateLimited(email)) {
      logger.warn({ email: maskEmail(email) }, 'Verification email resend limit exceeded');
      return;
    }
    await issueVerificationEmail(email);
  } catch (error) {
    if (!logDatabaseError(error, { email: maskEmail(email) })) {
      logger.error({ email: maskEmail(email), error }, 'Failed to resend verification email');
    }
  }
}

export const credentialsProvider = Credentials({
  async authorize(credentials) {
    const parsedCredentials = z
      .object({ email: z.string().email(), password: z.string().min(8).max(128) })
      .safeParse(credentials);

    if (!parsedCredentials.success) {
      return null;
    }

    const { email, password } = parsedCredentials.data;

    const attempt = await reserveLoginAttempt(email);
    if (attempt.limited) {
      logger.warn({ email: maskEmail(email) }, 'Login rate limit exceeded');
      throw new RateLimitedError();
    }

    // 取った枠は、パスワードが違った失敗のときだけ返さない（成功・未確認・障害では返す）
    let failed = false;
    try {
      const user = await getUser(email);

      if (!user || !user.password_hash) {
        await bcrypt.compare(password, DUMMY_PASSWORD_HASH);
        failed = true;
        logger.warn(
          { email: maskEmail(email) },
          'User authentication failed: user not found or password hash missing',
        );
        return null;
      }

      const passwordsMatch = await bcrypt.compare(password, user.password_hash);

      if (passwordsMatch) {
        if (!user.email_verified_at) {
          await resendVerificationEmail(user.email);
          throw new EmailNotVerifiedError();
        }
        return user;
      }

      failed = true;
      logger.warn({ email: maskEmail(email) }, 'User authentication failed: invalid credentials');
      return null;
    } finally {
      if (!failed) {
        await attempt.release();
      }
    }
  },
});
