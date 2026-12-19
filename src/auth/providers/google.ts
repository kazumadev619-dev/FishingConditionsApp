import Google from 'next-auth/providers/google';

export const googleProvider = Google({
  clientId: process.env.AUTH_GOOGLE_ID as string,
  clientSecret: process.env.AUTH_GOOGLE_SECRET as string,
  // 毎回アカウントの選択画面を出す（#554）。scope などの既定値は、Auth.js が params に足す
  authorization: { params: { prompt: 'select_account' } },
});
