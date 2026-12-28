// 失敗から、画面に出す文・お問い合わせ番号・再試行ボタンの要否を選ぶ。
// 文と出し分けは issue #583「39-1b〜39-3」の「文の一覧」、選び方は ADR-014 の3節による。
// 応答の detail・title は開発者向けなので受け取らず、返さない。ブラウザでも動かすため、サーバー専用の import をしない。

export type FailureInput = {
  /** problem+json の `type`。応答が読めないときは省く */
  type?: string;
  /** HTTP ステータス。通信が切れて応答そのものが無いときは null */
  status: number | null;
  /** `Retry-After` ヘッダーの値。無ければ省く */
  retryAfter?: string | null;
};

export type FailureMessage = {
  message: string;
  /** 「お問い合わせ番号」を出すか */
  showReference: boolean;
  /** 「再試行」ボタンを出すか */
  canRetry: boolean;
};

const OTHER_4XX = '受け付けられませんでした。内容を確かめて、もう一度お試しください。';

const BY_TYPE: Record<string, string> = {
  '/problems/favorites-limit': 'お気に入りに登録できる件数の上限に達しています。',
  '/problems/already-favorited': '既にお気に入りに追加されています。',
  // 欄ごとの文は未決定。欄に結び付けられないときの全体の文として、ほかの 4xx と同じ文を返す
  '/problems/validation': OTHER_4XX,
};

const BY_STATUS: Record<number, string> = {
  400: '送信した内容を読み取れませんでした。ページを読み込み直してください。',
  401: 'ログインが必要です。',
  404: '見つかりませんでした。',
  413: '送信した内容が大きすぎます。',
};

const TEMPORARY = '一時的に利用できません。時間をおいて、もう一度お試しください。';
const SERVER = 'サーバーで問題が発生しました。';
const NETWORK = '通信できませんでした。接続を確かめて、もう一度お試しください。';

const user = (message: string): FailureMessage => ({
  message,
  showReference: false,
  canRetry: false,
});

// shortcut: 1以上の整数の秒だけ読む。日付の形は「無い」と同じ扱い。要るようになったら足す
function retryAfterSeconds(value: string | null | undefined): number | null {
  if (!value || !/^\d+$/.test(value)) return null;
  const seconds = Number(value);
  return Number.isSafeInteger(seconds) && seconds >= 1 ? seconds : null;
}

export function getFailureMessage({ type, status, retryAfter }: FailureInput): FailureMessage {
  if (status === null) return { message: NETWORK, showReference: false, canRetry: true };

  // 応答の JSON は信用できない。文字列で、BY_TYPE 自身のキーだけを type として扱う（constructor・配列などを除く）
  if (typeof type === 'string' && Object.hasOwn(BY_TYPE, type)) return user(BY_TYPE[type]);

  if (status === 429) {
    const seconds = retryAfterSeconds(retryAfter);
    return user(
      seconds === null
        ? '回数が多すぎます。しばらく時間をおいて、もう一度お試しください。'
        : `回数が多すぎます。${seconds}秒後にもう一度お試しください。`,
    );
  }
  if (BY_STATUS[status] !== undefined) return user(BY_STATUS[status]);
  if (status >= 400 && status < 500) return user(OTHER_4XX);
  if (status === 502 || status === 503 || status === 504) {
    return { message: TEMPORARY, showReference: true, canRetry: true };
  }
  // 500 と、一覧に無い 5xx・想定外のステータス
  return { message: SERVER, showReference: true, canRetry: false };
}
