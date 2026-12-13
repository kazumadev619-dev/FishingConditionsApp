import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const apiMock = vi.hoisted(() => ({
  googleMapsClient: { isAvailable: vi.fn(), get: vi.fn() },
}));

vi.mock('../src/lib/api/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/lib/api/client')>()),
  ...apiMock,
}));
vi.mock('../src/lib/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

import { ApiError } from '../src/lib/api/types';
import { geocode } from '../src/lib/googleMapsClient';

// Geocoding の status の扱いを変えたのに docs/reference/api-error-handling.md を更新しない、
// という失敗を繰り返したので、コードの分類と仕様（正）の記載のずれを機械で検出する。

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

// 正常応答の status は、文書に分類を書かない。
const NORMAL_STATUS = 'OK';

/** google.maps.ts の GeocodingStatus に並ぶ status（OK を除く）。 */
function statusesInType(source: string): string[] {
  const body = source.match(/export type GeocodingStatus =([^;]+);/)?.[1] ?? '';
  return [...body.matchAll(/'([A-Z_]+)'/g)].map((m) => m[1]).filter((s) => s !== NORMAL_STATUS);
}

/** googleMapsClient.ts が個別に扱う status（case ラベルと === の比較）。 */
function statusesInClient(source: string): string[] {
  const found = [
    ...[...source.matchAll(/case\s+'([A-Z_]+)'/g)].map((m) => m[1]),
    ...[...source.matchAll(/status\s*===\s*'([A-Z_]+)'/g)].map((m) => m[1]),
  ].filter((s) => s !== NORMAL_STATUS);
  return [...new Set(found)];
}

/** api-error-handling.md の「Google Maps Geocoding API は…」の段落と、表の前までの箇条書きに書かれた status。 */
function statusesInDoc(markdown: string): string[] {
  const start = markdown.indexOf('Google Maps Geocoding API は');
  if (start < 0) return [];
  const section = markdown.slice(start).split(/\n(?=\|)/)[0];
  // ApiErrorType の名前（`ApiErrorType.RATE_LIMITED` など）は status ではないので、単独のコード片だけを拾う
  const tokens = [...section.matchAll(/`([A-Z]+(?:_[A-Z]+)+)`/g)].map((m) => m[1]);
  return [...new Set(tokens)];
}

type Classification = { statuses: string[]; type: string; retryable: boolean };

/** 文書の箇条書き「- `A` / `B`: `ApiErrorType.X`（`retryable: false`…）」を、status ごとの分類にする。 */
function classificationsInDoc(markdown: string): Classification[] {
  const start = markdown.indexOf('Google Maps Geocoding API は');
  const section = start < 0 ? '' : markdown.slice(start).split(/\n(?=\|)/)[0];
  return section.split('\n').flatMap((line) => {
    const head = line.match(/^- ((?:`[A-Z]+(?:_[A-Z]+)+`(?: \/ )?)+)/);
    const type = line.match(/`ApiErrorType\.([A-Z_]+)`/)?.[1];
    const retryable = line.match(/`retryable: (true|false)`/)?.[1];
    if (!head || !type || !retryable) return [];
    const statuses = [...head[1].matchAll(/`([A-Z_]+)`/g)].map((m) => m[1]);
    return [{ statuses, type, retryable: retryable === 'true' }];
  });
}

/** geocode が、上流の status に対して投げる ApiError の分類。 */
async function classify(status: string): Promise<{ type: string; retryable: boolean }> {
  apiMock.googleMapsClient.get.mockResolvedValue({ status, results: [] });
  const error = await geocode('x').catch((e: unknown) => e);
  if (!(error instanceof ApiError)) throw new Error(`${status} は ApiError にならなかった`);
  return { type: error.type, retryable: error.retryable };
}

describe('Geocoding の status の分類と api-error-handling.md の記載', () => {
  const doc = read('docs/reference/api-error-handling.md');
  const documented = statusesInDoc(doc);

  it('文書が status の分類を書いている（取り出しが空振りしていない）', () => {
    expect(documented.length).toBeGreaterThanOrEqual(4);
  });

  it('コードが個別に扱う status は、すべて文書に書いてある', () => {
    const client = statusesInClient(read('src/lib/googleMapsClient.ts'));
    expect(client.length).toBeGreaterThan(0);
    expect(client.filter((s) => !documented.includes(s))).toEqual([]);
  });

  it('GeocodingStatus の status（OK 以外）は、すべて文書に書いてある', () => {
    const all = statusesInType(read('src/types/google.maps.ts'));
    expect(all.length).toBeGreaterThan(0);
    expect(all.filter((s) => !documented.includes(s))).toEqual([]);
  });

  it('文書に書いた status は、GeocodingStatus に存在する', () => {
    const all = statusesInType(read('src/types/google.maps.ts'));
    expect(documented.filter((s) => !all.includes(s))).toEqual([]);
  });

  describe('status ごとの ApiErrorType と retryable が、文書と実装で一致する', () => {
    beforeEach(() => {
      vi.clearAllMocks();
      apiMock.googleMapsClient.isAvailable.mockReturnValue(true);
    });

    const classifications = classificationsInDoc(doc);

    it('文書の箇条書きから分類を取り出せる（空振り防止）', () => {
      expect(classifications.flatMap((c) => c.statuses)).toEqual(
        expect.arrayContaining([
          'OVER_QUERY_LIMIT',
          'REQUEST_DENIED',
          'INVALID_REQUEST',
          'UNKNOWN_ERROR',
        ]),
      );
    });

    it('文書に書いた status の分類は、実装の ApiError と同じ', async () => {
      const mismatches: string[] = [];
      for (const { statuses, type, retryable } of classifications) {
        for (const status of statuses) {
          const actual = await classify(status);
          if (actual.type !== type || actual.retryable !== retryable) {
            mismatches.push(
              `${status}: 文書 ${type}/retryable=${retryable}、実装 ${actual.type}/retryable=${actual.retryable}`,
            );
          }
        }
      }
      expect(mismatches).toEqual([]);
    });

    it('文書が「UNKNOWN_ERROR 等」と書く、ほかの status も同じ分類になる', async () => {
      const unknown = classifications.find((c) => c.statuses.includes('UNKNOWN_ERROR'));
      expect(unknown).toBeDefined();
      expect(await classify('SOME_FUTURE_STATUS')).toEqual({
        type: unknown?.type,
        retryable: unknown?.retryable,
      });
    });
  });
});
