import { readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// issue #538: スキーマの正を Fishing-api の goose に移すので、Prisma の migration はもう足さない。
// この一覧はガードを入れた時点の中身。通すために行を足さない。
const FROZEN = [
  '20260102151203',
  '20260107142230_add_prefecture_name_to_ports',
  '20260109153749_remove_user_search_history',
  '20260112024223_remove_unused_cache_tables',
  '20260907130000_fix_port_coordinates_degree_minutes',
  '20260923120000_unique_location_coordinates',
  'migration_lock.toml',
];

describe('prisma/migrations の凍結 (#538)', () => {
  it('新しい migration が足されていない', () => {
    const added = readdirSync(new URL('../prisma/migrations/', import.meta.url)).filter(
      (name) => !FROZEN.includes(name),
    );

    expect(
      added,
      'prisma/migrations/ には足さない。スキーマの変更は Fishing-api の goose で行う（#538）',
    ).toEqual([]);
  });
});
