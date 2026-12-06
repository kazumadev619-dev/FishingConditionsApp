/**
 * src/lib/prisma.ts のタイムアウト（#546）
 *
 * 仕様の出典: docs/reference/api-error-handling.md「DB のタイムアウト」。
 * 本物の pg と PrismaClient を、PostgreSQL の wire protocol を話す localhost の偽サーバに繋ぐ。
 */
import { type AddressInfo, createServer, type Server, type Socket } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';

function message(type: string, body = Buffer.alloc(0)) {
  const head = Buffer.alloc(5);
  head.write(type);
  head.writeInt32BE(body.length + 4, 1);
  return Buffer.concat([head, body]);
}

/**
 * `hang` を含む SQL には応答しない。`silent` なら接続の開始にも応答しない。
 * 受けた SQL は、接続ごとの番号を付けて記録する。
 */
function fakePostgres({ silent = false } = {}) {
  const received: { connection: number; sql: string }[] = [];
  const sockets: Socket[] = [];
  let connected = () => {};
  const firstConnection = new Promise<void>((resolve) => {
    connected = resolve;
  });
  let hung = () => {};
  const firstHang = new Promise<void>((resolve) => {
    hung = resolve;
  });

  const server = createServer((socket) => {
    const connection = sockets.push(socket);
    connected();
    let buffer = Buffer.alloc(0);
    let started = false;
    let stuck = false;
    let status = 'I';
    let sql = '';
    const ready = () => socket.write(message('Z', Buffer.from(status)));
    const run = () => {
      received.push({ connection, sql });
      if (sql.includes('hang')) {
        stuck = true;
        hung();
        return;
      }
      if (sql.startsWith('BEGIN')) status = 'T';
      if (sql.startsWith('COMMIT') || sql.startsWith('ROLLBACK')) status = 'I';
      socket.write(message('C', Buffer.from('SELECT 0\0')));
    };

    socket.on('error', () => {});
    socket.on('data', (chunk) => {
      if (silent) return;
      buffer = Buffer.concat([buffer, chunk as Buffer]);
      if (!started) {
        if (buffer.length < 4 || buffer.length < buffer.readInt32BE(0)) return;
        buffer = buffer.subarray(buffer.readInt32BE(0));
        started = true;
        socket.write(message('R', Buffer.alloc(4)));
        ready();
      }
      while (!stuck && buffer.length >= 5 && buffer.length > buffer.readInt32BE(1)) {
        const type = String.fromCharCode(buffer[0] as number);
        const body: Buffer = buffer.subarray(5, buffer.readInt32BE(1) + 1);
        buffer = buffer.subarray(buffer.readInt32BE(1) + 1);
        if (type === 'Q') {
          sql = body.toString('utf8', 0, body.indexOf(0));
          run();
          if (!stuck) ready();
        } else if (type === 'P') {
          const from = body.indexOf(0) + 1;
          sql = body.toString('utf8', from, body.indexOf(0, from));
          socket.write(message('1'));
        } else if (type === 'B') {
          socket.write(message('2'));
        } else if (type === 'D') {
          socket.write(message('n'));
        } else if (type === 'E') {
          run();
        } else if (type === 'S') {
          ready();
        }
      }
    });
  });

  return { server, sockets, received, firstConnection, firstHang };
}

let fake: ReturnType<typeof fakePostgres>;
let disconnect: (() => Promise<void>) | undefined;

async function connectPrisma(options?: { silent?: boolean }) {
  fake = fakePostgres(options);
  const server: Server = fake.server;
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  vi.stubEnv('DATABASE_URL', `postgresql://fake@127.0.0.1:${port}/fake`);
  vi.resetModules();
  const { default: prisma } = await import('./prisma');
  disconnect = () => prisma.$disconnect();
  return prisma;
}

/** `waitFor` のあと、9,999ms では終わらず、10,000ms で打ち切られることを確かめてエラーを返す */
async function expectCutOffAt10s(query: PromiseLike<unknown>, waitFor: Promise<void>) {
  let error: unknown;
  const settled = Promise.resolve(query).then(
    () => {},
    (e: unknown) => {
      error = e;
    },
  );
  await waitFor;
  await vi.advanceTimersByTimeAsync(9_999);
  expect(error).toBeUndefined();
  await vi.advanceTimersByTimeAsync(1);
  vi.useRealTimers();
  await settled;
  return error as Error;
}

afterEach(async () => {
  vi.useRealTimers();
  // 切断は $disconnect より先に届かせる（後だと pool の error を受ける人がいない）
  await Promise.all(
    fake.sockets.map(
      (socket) =>
        new Promise<void>((resolve) => (socket.closed ? resolve() : socket.end(() => resolve()))),
    ),
  );
  await new Promise((resolve) => setTimeout(resolve, 100));
  await disconnect?.();
  fake.server.close();
  vi.unstubAllEnvs();
});

describe('prisma のタイムアウト（#546）', () => {
  it('接続の開始に応答が無ければ 10,000ms で打ち切る', async () => {
    const prisma = await connectPrisma({ silent: true });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });

    const error = await expectCutOffAt10s(prisma.$queryRawUnsafe('SELECT 1'), fake.firstConnection);

    expect(error.message).toContain('Connection terminated due to connection timeout');
  });

  it('クエリに応答が無ければ 10,000ms で打ち切る', async () => {
    const prisma = await connectPrisma();
    await prisma.$executeRawUnsafe('SELECT 1');
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });

    const error = await expectCutOffAt10s(prisma.$executeRawUnsafe('SELECT hang'), fake.firstHang);

    expect(error.message).toContain('Query read timeout');
  });

  it('正常に終わったクエリとトランザクションの接続は、次のクエリに使い回す', async () => {
    const prisma = await connectPrisma();

    await prisma.$executeRawUnsafe('SELECT first');
    await prisma.$transaction((tx) => tx.$executeRawUnsafe('SELECT in_tx'));
    await prisma.$executeRawUnsafe('SELECT last');

    expect(new Set(fake.received.map((q) => q.connection))).toEqual(new Set([1]));
  });

  it('トランザクション中に打ち切った接続は、次のクエリに使わない', async () => {
    const prisma = await connectPrisma();
    await prisma.$executeRawUnsafe('SELECT 1');
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const transaction = prisma.$transaction((tx) => tx.$executeRawUnsafe('SELECT hang'), {
      timeout: 60_000,
    });
    const settled = transaction.catch((e: unknown) => e);
    await fake.firstHang;
    // クエリの打ち切りのあと、ROLLBACK も同じだけ待って打ち切られる
    await vi.advanceTimersByTimeAsync(10_000);
    await vi.advanceTimersByTimeAsync(10_000);
    vi.useRealTimers();
    await settled;

    await prisma.$executeRawUnsafe('SELECT next');

    const connectionOf = (sql: string) => fake.received.find((q) => q.sql === sql)?.connection;
    expect(connectionOf('SELECT next')).not.toBe(connectionOf('SELECT hang'));
  });
});
