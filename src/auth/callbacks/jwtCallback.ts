import type { Account, User } from 'next-auth';
import type { JWT } from 'next-auth/jwt';
import { logDatabaseError } from '@/lib/apiErrorUtils';
import { logger, maskEmail } from '@/lib/logger';
import prisma from '@/lib/prisma';
import { isValidUUID } from '@/lib/validators';

const findUserId = (email: string | null | undefined) =>
  prisma.users.findUnique({
    where: { email: email?.toLowerCase().trim() },
    select: { id: true },
  });

const logContext = (email: string | null | undefined) => ({
  email: email ? maskEmail(email) : 'unknown',
});

export async function jwtCallback({
  token,
  user,
  account,
}: {
  token: JWT;
  user?: User;
  account?: Account | null;
}): Promise<JWT> {
  if (user && account) {
    token.email = user.email;
    if (account.provider === 'google') {
      const dbUser = await findUserId(user.email).catch((error: unknown) => {
        logDatabaseError(error, logContext(user.email));
        throw error;
      });
      if (dbUser) {
        token.id = dbUser.id;
      } else {
        logger.error(
          logContext(user.email),
          'JWT callback: User not found in DB after Google sign-in',
        );
        token.id = '';
      }
    } else {
      token.id = user.id;
    }
  } else if (token.email && !isValidUUID(token.id as string)) {
    // id が無い・空・UUID でないトークンは、メールで users の id に引き直す（#375）
    // DB 障害は認証の失敗ではない。投げると Auth.js が Cookie を消すので、トークンをそのまま返し、
    // 次の要求で引き直す（#482）
    const dbUser = await findUserId(token.email).catch((error: unknown) => {
      if (!logDatabaseError(error, logContext(token.email))) throw error;
      return null;
    });
    if (dbUser) {
      token.id = dbUser.id;
    }
  }
  return token;
}
