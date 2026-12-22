import { NextRequest, NextResponse } from 'next/server';
import { handlers } from '@/auth'; // Referring to the auth.ts we just created
import { withoutSessionCookie } from '@/auth/withoutSessionCookie';
import { readBodyWithin, SMALL_BODY_LIMIT_BYTES } from '@/lib/requestBody';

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
export const POST = withoutReissueOnSession(async (request) => {
  const body = await readBodyWithin(request, SMALL_BODY_LIMIT_BYTES);
  if (body === null) {
    return NextResponse.json({ error: 'Payload too large' }, { status: 413 });
  }

  return handlers.POST(
    new NextRequest(request.url, {
      method: 'POST',
      headers: request.headers,
      body: body || undefined, // 空なら「本文なし」にする。空文字のままだと、Auth.js が JSON として読んで失敗する
    }),
  );
});
