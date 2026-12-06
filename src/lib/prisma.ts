import { PrismaPg } from '@prisma/adapter-pg';
import { Pool } from 'pg';
import { PrismaClient } from '../generated/prisma/client';

// 値の根拠は docs/reference/api-error-handling.md「DB のタイムアウト」
const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  connectionTimeoutMillis: 10_000,
  query_timeout: 10_000,
});
// query_timeout は未送信の ROLLBACK を取り消すので、トランザクションが開いたままの接続が返ることがある。
// 次のリクエストに使わせると書き込みが確定しないので閉じる（end すると pg-pool がプールから外す）
pool.on('release', (_error, client) => {
  if (client.getTransactionStatus() !== 'I') {
    void client.end();
  }
});
const adapter = new PrismaPg(pool);
const prisma = new PrismaClient({
  adapter,
  log: process.env.NODE_ENV === 'development' ? ['query', 'error', 'warn'] : ['error'],
});

// export { prisma };
export default prisma;
