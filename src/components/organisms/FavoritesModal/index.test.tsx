import { expect, it } from 'vitest';
import { dropUnlisted } from './index';

const failure = { message: '前の失敗', canRetry: true, errors: [] };
const row = (id: string, locationId: string) => ({
  id,
  locationId,
  name: locationId,
  latitude: 0,
  longitude: 0,
  createdAt: '2026-01-01T00:00:00.000Z',
});

// 期待値の出どころ: docs/reference/api-error-handling.md の「画面の文の選び方」（登録し直した行には、前の失敗を出さない）。画面を通した確認は E2E-FAV-09
it('削除の失敗は、行の id が変わっても残し、一覧から消えた場所の分だけ捨てる (#583)', () => {
  const failures = { A: failure, B: failure };

  expect(dropUnlisted(failures, [row('temp-1', 'A'), row('fav-B', 'B')])).toEqual(failures);
  expect(dropUnlisted(failures, [row('fav-A', 'A')])).toEqual({ A: failure });
  expect(dropUnlisted(failures, [])).toEqual({});
});
