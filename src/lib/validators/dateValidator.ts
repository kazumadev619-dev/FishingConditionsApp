import { formatDateInJapan } from '../utils/dateUtils';

export const DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;

/**
 * YYYY-MM-DD 形式であり、かつ実在する日付であることを検証する。
 *
 * DATE_REGEX だけでは形が合っているだけの `2026-99-99` や `2026-02-30` が
 * 通り、`new Date()` に渡すと Invalid Date になる。それを検出せず計算に
 * 進むと 400 ではなく NaN 混じりの結果が返る。
 */
export function isValidDateString(value: string): boolean {
  if (!DATE_REGEX.test(value)) {
    return false;
  }

  const parsed = new Date(`${value}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime())) {
    return false;
  }

  // 2026-02-30 は Date が 2026-03-02 へ繰り上げるため、往復させて一致を見る
  return parsed.toISOString().startsWith(value);
}

/** 潮汐とスコアの API が受け付ける日付の幅（日本時間の今日から前後の日数） */
export const DATE_RANGE_DAYS = 7;

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * 日付が、日本時間の今日の前後 DATE_RANGE_DAYS 日に入るか。
 * 実在する日付であること（isValidDateString）を先に確かめてから使う。
 */
export function isDateWithinRange(value: string, now: Date = new Date()): boolean {
  // どちらも日付だけの文字列なので UTC 0 時として読まれ、差はちょうど日数になる
  const days = (Date.parse(value) - Date.parse(formatDateInJapan(now))) / DAY_MS;
  return Math.abs(days) <= DATE_RANGE_DAYS;
}

// 日本時間の今日の日付文字列（YYYY-MM-DD）。潮汐データの日付は JST なので、
// toISOString()（UTC）だと JST の 0〜9 時に前日になる（#296）
export function getTodayDateString(): string {
  return formatDateInJapan(new Date());
}
