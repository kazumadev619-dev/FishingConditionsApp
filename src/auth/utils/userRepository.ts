import prisma from '@/lib/prisma';

// DB の失敗は握らない。null にすると「パスワードが違う」と見える。分類は authenticate（src/lib/actions.ts）
export async function getUser(email: string) {
  return prisma.users.findUnique({
    where: { email: email.toLowerCase().trim() },
  });
}
