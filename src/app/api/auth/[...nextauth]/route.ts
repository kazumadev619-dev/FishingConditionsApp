import type { NextRequest } from 'next/server';
import { handlers } from '@/auth'; // Referring to the auth.ts we just created
import { withoutSessionCookie } from '@/auth/withoutSessionCookie';

/**
 * /api/auth/session は、読むたびにセッション Cookie を再発行する。proxy.ts を通らないので、ここで除く。
 * ログアウトのあとにその応答が届くと、ログインした状態に戻る（#553）。
 * ほかのパス（ログイン、ログアウト、コールバック）はセッション Cookie を発行・削除するのが仕事なので、そのまま通す。
 */
const SESSION_PATH = '/api/auth/session';

const withoutReissueOnSession =
  (handler: (request: NextRequest) => Promise<Response>) =>
  async (request: NextRequest): Promise<Response> => {
    const response = await handler(request);
    return request.nextUrl.pathname === SESSION_PATH ? withoutSessionCookie(response) : response;
  };

export const GET = withoutReissueOnSession(handlers.GET);
export const POST = withoutReissueOnSession(handlers.POST);
