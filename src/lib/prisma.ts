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
// pg-pool の内部に依存する: 'release' の emit の後で private の client._ending を見て接続を外す（pg-pool 3.14.0）。
// 接続を捨てると指定できる公開 API はここに無い（adapter が release() を引数なしで呼ぶ）。
// pg-pool の更新で順番が変わると壊れる。prisma.test.ts の「次のクエリに使わない」が検知する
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
