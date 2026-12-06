// セッショントークンに載せる項目。アプリが読む形（jwtCallback・sessionCallback）に合わせる。
// ずれは scripts/session-token.test.ts が検知する。
export const sessionTokenFor = (user) => ({ id: user.id, email: user.email, sub: user.id });
