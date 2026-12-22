// 番号の書き方は code.csv（先頭に 0 を付けない数字）に合わせ、1 つの港に 1 つの書き方だけを通す

// 都道府県コード（1〜2桁の数字）
export const PREFECTURE_CODE_REGEX = /^(0|[1-9][0-9]?)$/;

// 港コード（1〜4桁の数字。code.csv は最大 2 桁）
export const PORT_CODE_REGEX = /^(0|[1-9][0-9]{0,3})$/;
