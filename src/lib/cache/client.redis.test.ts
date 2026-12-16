import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

// 実 Redis でだけ確かめられる（Lua の中の判定）。TEST_REDIS_URL を指定したときだけ走る。
// 例: docker run --rm -p 16399:6379 redis:7-alpine → TEST_REDIS_URL=redis://localhost:16399
// CI では必ず指定する（ci.yml の quality-check の services）。指定が消えたら skip で通さず落とす
const redisUrl = process.env.TEST_REDIS_URL;

it.runIf(process.env.CI && !redisUrl)('CI では TEST_REDIS_URL を指定する', () => {
  expect.fail('TEST_REDIS_URL が無いので、実 Redis のテストが走らない');
});

describe.skipIf(!redisUrl)('CacheClient.decrement（実 Redis）', () => {
  let cache: typeof import('./client').cache;
  let raw: import('ioredis').default;

  beforeAll(async () => {
    vi.stubEnv('REDIS_URL', redisUrl as string);
    vi.resetModules();
    ({ cache } = await import('./client'));
    const { default: Redis } = await import('ioredis');
    raw = new Redis(redisUrl as string);
    await vi.waitFor(() => expect(cache.isAvailable()).toBe(true));
    await raw.del('t:missing', 't:two', 't:one', 't:fresh', 't:zero');
  });

  afterAll(async () => {
    await raw?.del('t:missing', 't:two', 't:one', 't:fresh', 't:zero');
    cache?.disconnect();
    await raw?.quit();
    vi.unstubAllEnvs();
  });

  it('キーが無いときは作らず null を返す', async () => {
    await expect(cache.decrement('t:missing')).resolves.toBeNull();
    await expect(raw.exists('t:missing')).resolves.toBe(0);
  });

  it('2 以上なら TTL を保ったまま1減らす', async () => {
    await cache.increment('t:two', 900);
    await cache.increment('t:two', 900);

    await expect(cache.decrement('t:two')).resolves.toBe(1);
    expect(await raw.ttl('t:two')).toBeGreaterThan(0);
  });

  it('1 を減らして 0 になるときはキーを消し、TTL 付きの 0 を残さない', async () => {
    await cache.increment('t:one', 900);

    await expect(cache.decrement('t:one')).resolves.toBe(0);
    await expect(raw.exists('t:one')).resolves.toBe(0);
  });

  it('消したあとの次の数え直しは、新しい窓（TTL いっぱい）から始まる', async () => {
    await cache.increment('t:fresh', 900);
    await cache.decrement('t:fresh');

    await expect(cache.increment('t:fresh', 900)).resolves.toBe(1);
    expect(await raw.ttl('t:fresh')).toBeGreaterThan(800);
  });

  it('0 のキーは負にしない', async () => {
    await raw.set('t:zero', 0, 'EX', 900);

    await expect(cache.decrement('t:zero')).resolves.toBeNull();
    await expect(raw.get('t:zero')).resolves.toBe('0');
  });
});
