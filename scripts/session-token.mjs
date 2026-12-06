// run-app-locally と E2E の session-cookie.mjs がセッショントークンに載せる項目。アプリが読む形（jwtCallback・sessionCallback）に合わせる。
// ずれは session-token.test.ts が検知する。.agents/ は Docker のビルドに含まれないので、ここに置く。
export const sessionTokenFor = (user) => ({ id: user.id, email: user.email, sub: user.id });
