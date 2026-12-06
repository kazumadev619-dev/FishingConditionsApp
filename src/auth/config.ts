import type { NextAuthConfig } from 'next-auth';

/**
 * Auth.js基本設定
 * Edge/Node Runtime共通で使用
 * ❌ Prisma Adapter、DB操作callbacks含まない
 * ❌ authorized callback（Edge専用なのでedge.tsに配置）
 * ✅ session戦略、pages、runtime非依存callbacks のみ
 */
export const baseAuthConfig = {
  // JWTセッション戦略（Edge Runtime対応）
  session: {
    strategy: 'jwt',
    // ログインから7日。使っても延びない（#553）。Auth.js は JWT でも読むたびにトークンを
    // 署名し直して期限を延ばすが、その再発行は proxy.ts と /api/auth/session の応答から除く。
    // updateAge は JWT では使われないので置かない
    maxAge: 7 * 24 * 60 * 60,
  },
  pages: {
    signIn: '/login',
    error: '/login',
  },
  providers: [
    // auth/index.tsでCredentials/Googleプロバイダーを追加
  ],
  callbacks: {
    async redirect({ baseUrl }) {
      return `${baseUrl}/dashboard`;
    },
  },
} satisfies NextAuthConfig;
