import { describe, expect, it } from 'vitest';
import { sessionTokenFor } from '../.agents/skills/run-app-locally/session-token.mjs';
import { jwtCallback } from '../src/auth/callbacks/jwtCallback';
import { sessionCallback } from '../src/auth/callbacks/sessionCallback';

// run-app-locally の session-cookie.mjs が作るトークンが、アプリの読む項目とずれないことを確かめる
describe('検証用のセッショントークン', () => {
  it('jwtCallback と sessionCallback を通すと、そのユーザーのセッションになる', async () => {
    const user = { id: '7b0c1d7e-0000-4000-8000-000000000001', email: 'e2e@example.invalid' };
    const token = await jwtCallback({ token: sessionTokenFor(user) } as never);
    const session = await sessionCallback({
      session: { user: {}, expires: '' },
      token,
    } as never);
    expect(session.user.id).toBe(user.id);
    // 画面に出す email は、Auth.js がトークンの email から session に写す
    expect(token.email).toBe(user.email);
  });
});
