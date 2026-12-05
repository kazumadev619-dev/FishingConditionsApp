#!/usr/bin/env node
// コミットした openapi/fishing-api.yaml から型を生成する（#495）。ネットワークは使わない。
// CLI ではなく Node API を使うのは、lint と整形を外すコメントを先頭に付けるためと、
// テストが同じ生成を呼んで、コミットした生成物と比べるため。
import { readFileSync, writeFileSync } from 'node:fs';
import process from 'node:process';
import { fileURLToPath, pathToFileURL, URL } from 'node:url';
import openapiTS, { astToString } from 'openapi-typescript';

const SPEC = fileURLToPath(new URL('../../openapi/fishing-api.yaml', import.meta.url));
const OUTPUT = fileURLToPath(new URL('../../src/lib/api/fishing-api.gen.ts', import.meta.url));

// リンターの設定ファイルは直接編集しない決まりなので、ファイル側のコメントで対象から外す
// ESLint は外さない。違反が無いので、eslint-disable を付けると「使われていない」と警告され、
// eslint --fix がコメントを消して、一致テストが落ちる
const HEADER = `/* oxlint-disable */
// biome-ignore-all lint: 生成物
// biome-ignore-all format: 生成物
// openapi/fishing-api.yaml から生成した。手で書き換えない（npm run openapi:gen）。

`;

/**
 * @param {string} spec OpenAPI の YAML
 * @returns {Promise<string>}
 */
export async function generateTypes(spec) {
  return HEADER + astToString(await openapiTS(spec, { emptyObjectsUnknown: true }));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  writeFileSync(OUTPUT, await generateTypes(readFileSync(SPEC, 'utf8')));
}
