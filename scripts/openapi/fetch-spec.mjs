#!/usr/bin/env node
// openapi/fishing-api.lock のコミットから Fishing-api の仕様を取得する（#495）。
// 上げ方は docs/guides/fishing-api-types.md。
import console from 'node:console';
import { readFileSync, writeFileSync } from 'node:fs';
import process from 'node:process';
import { fileURLToPath, pathToFileURL, URL } from 'node:url';

const LOCK = fileURLToPath(new URL('../../openapi/fishing-api.lock', import.meta.url));
const SPEC = fileURLToPath(new URL('../../openapi/fishing-api.yaml', import.meta.url));

/**
 * ブランチ名やタグはあとから中身が変わるので、40 桁の SHA だけを受け付ける。
 * @param {string} lock openapi/fishing-api.lock の中身
 * @returns {string}
 */
export function specUrl(lock) {
  const sha = lock.trim();
  if (!/^[0-9a-f]{40}$/.test(sha)) {
    throw new Error('openapi/fishing-api.lock には 40 桁のコミット SHA を 1 つだけ書く');
  }
  return `https://raw.githubusercontent.com/kazumadev619-dev/Fishing-api/${sha}/api/openapi.yaml`;
}

/**
 * 接続の失敗、タイムアウト、5xx は一時的なことがあるので、3 回まで試す。4xx はやり直さない。
 * @param {string} url
 * @param {number} [delayMs] 1 回目の失敗のあとに待つ時間。回を追って延ばす
 * @returns {Promise<string>}
 */
export async function fetchSpec(url, delayMs = 1000) {
  for (let attempt = 1; ; attempt++) {
    let permanent = false;
    try {
      const response = await globalThis.fetch(url, {
        signal: globalThis.AbortSignal.timeout(30_000),
      });
      if (response.ok) return await response.text();
      permanent = response.status < 500;
      throw new Error(`仕様を取得できない（HTTP ${response.status}）: ${url}`);
    } catch (error) {
      if (permanent || attempt === 3) throw error;
      await new Promise((resolve) => globalThis.setTimeout(resolve, delayMs * attempt));
    }
  }
}

async function main() {
  const url = specUrl(readFileSync(LOCK, 'utf8'));
  writeFileSync(SPEC, await fetchSpec(url));
  console.log(`openapi/fishing-api.yaml <- ${url}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
