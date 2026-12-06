import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// Geocoding の status の扱いを変えたのに docs/reference/api-error-handling.md を更新しない、
// という失敗を繰り返したので、コードの分類と仕様（正）の記載のずれを機械で検出する。

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

// 'OK' は _ を含まないので STATUS_RE に掛からない。正常応答の status はドキュメントに分類を書かない。
const NORMAL_STATUSES = new Set(['OK']);

/** google.maps.ts の GeocodingStatus に並ぶ status（OK を除く）。 */
function statusesInType(source: string): string[] {
  const body = source.match(/export type GeocodingStatus =([^;]+);/)?.[1] ?? '';
  return [...body.matchAll(/'([A-Z_]+)'/g)].map((m) => m[1]).filter((s) => !NORMAL_STATUSES.has(s));
}

/** googleMapsClient.ts が個別に扱う status（case ラベルと === の比較）。 */
function statusesInClient(source: string): string[] {
  const found = [
    ...[...source.matchAll(/case\s+'([A-Z_]+)'/g)].map((m) => m[1]),
    ...[...source.matchAll(/status\s*===\s*'([A-Z_]+)'/g)].map((m) => m[1]),
  ].filter((s) => !NORMAL_STATUSES.has(s));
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
});
