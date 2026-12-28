import { describe, expect, it } from 'vitest';
import { getFailureMessage } from './failureMessage';

// 期待値は issue #583「39-1b〜39-3」(2026-12-28) の「文の一覧」から写した文字列と、
// ADR-014 の「3. 画面は type を見て、知らない値ならステータスで文を選ぶ」から決める。
// 守る状態: type を先に見る／番号を出すのは 500 と 502・503・504／再試行を出すのは 502・503・504 と通信切れ。
const OTHER_4XX = '受け付けられませんでした。内容を確かめて、もう一度お試しください。';
const TEMPORARY = '一時的に利用できません。時間をおいて、もう一度お試しください。';
const SERVER = 'サーバーで問題が発生しました。';
const NETWORK = '通信できませんでした。接続を確かめて、もう一度お試しください。';

describe('getFailureMessage: 一覧の行', () => {
  it.each([
    [
      '400 読み取れない',
      { status: 400 },
      '送信した内容を読み取れませんでした。ページを読み込み直してください。',
      false,
      false,
    ],
    ['401', { status: 401 }, 'ログインが必要です。', false, false],
    ['404', { status: 404 }, '見つかりませんでした。', false, false],
    ['413', { status: 413 }, '送信した内容が大きすぎます。', false, false],
    ['ほかの 4xx（405）', { status: 405 }, OTHER_4XX, false, false],
    ['ほかの 4xx（418）', { status: 418 }, OTHER_4XX, false, false],
    ['ほかの 4xx（499）', { status: 499 }, OTHER_4XX, false, false],
    ['type なしの 422', { status: 422 }, OTHER_4XX, false, false],
    ['type なしの 409', { status: 409 }, OTHER_4XX, false, false],
    ['502', { status: 502 }, TEMPORARY, true, true],
    ['503', { status: 503 }, TEMPORARY, true, true],
    ['504', { status: 504 }, TEMPORARY, true, true],
    ['500', { status: 500 }, SERVER, true, false],
    ['通信が切れた（応答が無い）', { status: null }, NETWORK, false, true],
  ])('%s', (_name, input, message, showReference, canRetry) => {
    expect(getFailureMessage(input)).toEqual({ message, showReference, canRetry });
  });

  it.each([
    [
      '422 件数の上限',
      '/problems/favorites-limit',
      422,
      'お気に入りに登録できる件数の上限に達しています。',
    ],
    ['409 登録済み', '/problems/already-favorited', 409, '既にお気に入りに追加されています。'],
  ])('%s', (_name, type, status, message) => {
    expect(getFailureMessage({ type, status })).toEqual({
      message,
      showReference: false,
      canRetry: false,
    });
  });

  it('422 入力の誤り（/problems/validation）は、欄に結び付けられない全体の文として「ほかの 4xx」の文を返す', () => {
    expect(getFailureMessage({ type: '/problems/validation', status: 422 })).toEqual({
      message: OTHER_4XX,
      showReference: false,
      canRetry: false,
    });
  });
});

describe('getFailureMessage: type を先に見る', () => {
  it('known な type は、ステータスより優先する（500 でも件数の上限の文）', () => {
    expect(getFailureMessage({ type: '/problems/favorites-limit', status: 500 }).message).toBe(
      'お気に入りに登録できる件数の上限に達しています。',
    );
  });

  it('知らない type は、ステータスで選ぶ', () => {
    expect(getFailureMessage({ type: '/problems/unknown', status: 404 }).message).toBe(
      '見つかりませんでした。',
    );
  });

  it('about:blank は、ステータスで選ぶ', () => {
    expect(getFailureMessage({ type: 'about:blank', status: 401 }).message).toBe(
      'ログインが必要です。',
    );
  });
});

describe('getFailureMessage: type が信用できない値のとき', () => {
  // 応答の JSON は信用できない。知らない type として、ステータスで選ぶ
  it.each(['constructor', 'toString', '__proto__', 'hasOwnProperty'])(
    'Object.prototype の名前 %s は知らない type',
    (type) => {
      expect(getFailureMessage({ type, status: 500 })).toEqual({
        message: SERVER,
        showReference: true,
        canRetry: false,
      });
      expect(getFailureMessage({ type, status: 404 }).message).toBe('見つかりませんでした。');
    },
  );

  it.each([123, null, {}, ['/problems/favorites-limit'], true])(
    '文字列でない type（%j）は知らない type',
    (type) => {
      expect(getFailureMessage({ type: type as unknown as string, status: 404 }).message).toBe(
        '見つかりませんでした。',
      );
    },
  );
});

describe('getFailureMessage: 一覧に無いステータス（500 と同じ扱い）', () => {
  it.each([501, 505, 599, 200, 302, 0])('%s', (status) => {
    expect(getFailureMessage({ status })).toEqual({
      message: SERVER,
      showReference: true,
      canRetry: false,
    });
  });
});

describe('getFailureMessage: 429 と Retry-After', () => {
  const WITHOUT = '回数が多すぎます。しばらく時間をおいて、もう一度お試しください。';

  it.each([
    ['30', '回数が多すぎます。30秒後にもう一度お試しください。'],
    ['1', '回数が多すぎます。1秒後にもう一度お試しください。'],
    ['120', '回数が多すぎます。120秒後にもう一度お試しください。'],
  ])('Retry-After: %s', (retryAfter, message) => {
    expect(getFailureMessage({ status: 429, retryAfter })).toEqual({
      message,
      showReference: false,
      canRetry: false,
    });
  });

  it.each([
    ['ヘッダーが無い（undefined）', undefined],
    ['ヘッダーが無い（null）', null],
    ['空文字', ''],
    ['0', '0'],
    ['負', '-5'],
    ['数字でない', 'abc'],
    ['小数', '1.5'],
    ['日付の形', 'Wed, 21 Oct 2026 07:28:00 GMT'],
    ['符号つき', '+5'],
    ['安全な整数を超える', '99999999999999999999'],
  ])('Retry-After が %s のときは「無い」と同じ', (_name, retryAfter) => {
    expect(getFailureMessage({ status: 429, retryAfter })).toEqual({
      message: WITHOUT,
      showReference: false,
      canRetry: false,
    });
  });

  it('429 以外では、Retry-After で文は変わらない', () => {
    expect(getFailureMessage({ status: 503, retryAfter: '30' }).message).toBe(TEMPORARY);
  });
});
