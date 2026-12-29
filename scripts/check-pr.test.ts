import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { checkPr, highRiskPaths } from './check-pr.mjs';

const root = resolve(import.meta.dirname, '..');
const policy = readFileSync(resolve(root, 'docs/guides/testing-policy.md'), 'utf8');
const template = readFileSync(resolve(root, '.github/pull_request_template.md'), 'utf8');

const raw = (over: Partial<Parameters<typeof checkPr>[0]>) =>
  checkPr({ base: 'develop', head: 'feat/x', body: '', changedFiles: [], policy, ...over });

// 3つの欄を埋めた本文。欄以外の検査を見るテストが、欄のエラーを拾わないように足す
const FILLED = [
  '## テスト項目',
  '- 単体テストを流した',
  '## テストで保証していること',
  '| 保証すること | テスト名 |',
  '|---|---|',
  '| x | y |',
  '## 変異テストの結果',
  '| 条件を外す | y | 検知 |',
].join('\n');
const run = (over: Partial<Parameters<typeof checkPr>[0]>) =>
  raw({ ...over, body: `${over.body ?? ''}\n${FILLED}` });

describe('ベースブランチと issue の閉じ方', () => {
  it('main 向けは head が develop の昇格 PR だけ', () => {
    expect(run({ base: 'main', head: 'feat/x' }).errors).toHaveLength(1);
    expect(run({ base: 'main', head: 'develop' }).errors).toEqual([]);
  });

  it('develop・作業ブランチ向けはどの head でもよい', () => {
    expect(run({ base: 'feat/parent' }).errors).toEqual([]);
  });

  it.each(['Closes #1', 'fixes #12', 'Resolves: #3'])(
    'develop 向けの %s は閉じないので警告する',
    (body) => {
      const result = run({ body });
      expect(result.errors).toEqual([]);
      expect(result.warnings).toHaveLength(1);
    },
  );

  it('HTML コメントの中と Refs は警告しない', () => {
    expect(run({ body: '<!-- Closes #1 -->\nRefs #2' }).warnings).toEqual([]);
  });

  it.each(['Closes #129 #133', 'Closes #129, #133'])(
    'main 向けの %s は番号ごとにキーワードが無いので落とす',
    (body) => {
      expect(run({ base: 'main', head: 'develop', body }).errors).toHaveLength(1);
    },
  );

  it('fork の develop から main への PR は昇格とみなさない', () => {
    expect(run({ base: 'main', head: 'develop', fromFork: true }).errors).toHaveLength(1);
  });

  it.each([
    '`Closes #1 #2` の形は使わない',
    '  ```\nCloses #1 #2\n  ```',
    '- 例\n\n  ```\n  Closes #1 #2\n  ```',
    '~~~\nCloses #1 #2\n~~~',
  ])('コードの中の %s は閉じ方の指定とみなさない', (body) => {
    expect(run({ base: 'main', head: 'develop', body }).errors).toEqual([]);
  });

  it('字下げした閉じフェンスの後ろの指定は見る', () => {
    const body = '```\nx\n  ```\nCloses #1 #2\n```\ny\n```';
    expect(run({ base: 'main', head: 'develop', body }).errors).toHaveLength(1);
  });

  it('コードブロックの中の書き方の例は、閉じ方の指定とみなさない', () => {
    const body = '悪い例:\n```\nCloses #1 #2\n```\nCloses #3';
    expect(run({ base: 'main', head: 'develop', body }).errors).toEqual([]);
  });

  it('main 向けで1行1件なら通る', () => {
    const body = 'Closes #129\nCloses #133, closes #134\n\nRefs #110 #111';
    expect(run({ base: 'main', head: 'develop', body }).errors).toEqual([]);
  });
});

describe('CI から呼ぶとき', () => {
  const exec = (env: Record<string, string>) =>
    execFileSync('node', ['scripts/check-pr.mjs'], {
      cwd: root,
      stdio: 'pipe',
      env: {
        PATH: process.env.PATH,
        BASE_REF: 'main',
        HEAD_REF: 'develop',
        CHANGED_FILES: '',
        GITHUB_REPOSITORY: 'o/r',
        ...env,
      } as unknown as NodeJS.ProcessEnv,
    });

  it('head のリポジトリが同じときだけ昇格 PR とみなす', () => {
    expect(() => exec({ HEAD_REPO: 'o/r' })).not.toThrow();
    expect(() => exec({ HEAD_REPO: 'fork/r' })).toThrow();
    expect(() => exec({})).toThrow();
  });
});

describe('高リスク箇所の一覧は testing-policy 7節から読む', () => {
  it('4つの役割のパスを取り出す', () => {
    const paths = highRiskPaths(policy);
    expect(paths.mutation).toEqual(
      expect.arrayContaining(['src/auth/', 'src/lib/scoring/', 'src/lib/rateLimit.ts']),
    );
    expect(paths.seed).toEqual(
      expect.arrayContaining(['prisma/migrations/', 'scripts/verify-seed-rerun.sh']),
    );
    expect(paths.mutation).not.toContain('prisma/seed.ts');
  });

  it('表が読めなければ例外にする（黙って素通りしない）', () => {
    expect(() => highRiskPaths('## 7. 高リスク箇所\n')).toThrow();
  });
});

describe('追加要件の掲載', () => {
  const evidence = '| 変異 | KILLED |\n反証テスト: 別エージェント（別モデル）が提案';

  it('①②④を変えた PR は mutate.py の結果と反証テストの出典が要る', () => {
    const changedFiles = ['src/lib/rateLimit.ts'];
    expect(run({ changedFiles }).errors).toHaveLength(2);
    expect(run({ changedFiles, body: evidence }).errors).toEqual([]);
  });

  it('テンプレートを埋めずに出した本文は、掲載とみなさない', () => {
    const changedFiles = ['src/lib/rateLimit.ts', 'prisma/seed.ts'];
    // 高リスクの3件（変異・反証・seed）に、欄の2件が足される。変異の欄は同じ原因なので足さない
    expect(raw({ changedFiles, body: template }).errors).toHaveLength(5);
  });

  it('③は verify-seed-rerun の結果が要る', () => {
    const changedFiles = ['prisma/migrations/20260101_x/migration.sql'];
    expect(run({ changedFiles }).errors).toHaveLength(1);
    expect(run({ changedFiles, body: '`verify-seed-rerun.sh`: OK' }).errors).toEqual([]);
  });

  it.each(['src/lib/foo.test.ts', '.github/workflows/ci.yml'])(
    'テストや CI のガード（%s）を変えた PR は mutate.py の結果が要る',
    (file) => {
      expect(run({ changedFiles: [file] }).errors).toHaveLength(1);
      expect(run({ changedFiles: [file], body: 'KILLED 3' }).errors).toEqual([]);
    },
  );

  it('理由を書いた対象外の行は認め、理由の無い行は認めない', () => {
    const changedFiles = ['src/lib/foo.test.ts'];
    expect(run({ changedFiles, body: '変異テスト: 対象外（名前の変更だけ）' }).errors).toEqual([]);
    expect(run({ changedFiles, body: '変異テスト: 対象外（）' }).errors).toHaveLength(1);
    expect(
      run({
        changedFiles: ['src/lib/rateLimit.ts'],
        body: '高リスク追加要件: 対象外（コメントだけの変更）',
      }).errors,
    ).toEqual([]);
  });

  it('空白だけの理由は認めない', () => {
    const changedFiles = ['src/lib/foo.test.ts'];
    for (const body of ['変異テスト: 対象外（ ）', '変異テスト: 対象外（　）']) {
      expect(run({ changedFiles, body }).errors).toHaveLength(1);
    }
  });

  it.each([
    '```\n変異テスト: 対象外（例）\n```',
    '  ```\n  変異テスト: 対象外（例）\n  ```',
    '`変異テスト: 対象外（理由）` と書けば対象外になる',
  ])('書き方の例（%s）は対象外の指定とみなさない', (body) => {
    expect(run({ changedFiles: ['src/lib/foo.test.ts'], body }).errors).toHaveLength(1);
  });

  it('コードブロックの中の反証テストの語は、出典の掲載とみなさない', () => {
    const body = 'KILLED\n```\n反証テスト\n```';
    expect(run({ changedFiles: ['src/lib/rateLimit.ts'], body }).errors).toHaveLength(1);
  });

  it('高リスク箇所とテストを変えたとき、案内した対象外の行で通る', () => {
    const changedFiles = ['src/lib/rateLimit.ts', 'src/lib/rateLimit.test.ts'];
    const { errors } = run({ changedFiles, body: '変異テスト: 対象外（x）\n反証テスト: y' });
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain('高リスク追加要件: 対象外');
    expect(errors[0]).not.toContain('変異テスト: 対象外');
    const both = '高リスク追加要件: 対象外（x）\n変異テスト: 対象外（x）';
    expect(run({ changedFiles, body: both }).errors).toEqual([]);
  });

  it.each([
    '.agents/hooks/test_secret_guard.py',
    '.agents/skills/mutation-test/test_mutate.py',
    'scripts/check-pr.mjs',
    'scripts/check-push-ref.sh',
  ])('Python のテストと CI のガードのスクリプト（%s）も mutate.py の結果が要る', (file) => {
    expect(run({ changedFiles: [file] }).errors).toHaveLength(1);
  });

  it('hook の本体はテストでも CI のガードでもないので、それだけでは求めない', () => {
    expect(run({ changedFiles: ['.agents/hooks/secret_guard.py'] }).errors).toEqual([]);
  });

  it('高リスク箇所のテストファイルだけの変更は、追加要件の対象にしない', () => {
    expect(run({ changedFiles: ['src/lib/scoring/wind.test.ts'], body: 'KILLED' }).errors).toEqual(
      [],
    );
  });

  it('昇格 PR と bot の PR には掲載を求めない', () => {
    const changedFiles = ['src/lib/rateLimit.ts'];
    expect(run({ base: 'main', head: 'develop', changedFiles }).errors).toEqual([]);
    expect(run({ isBot: true, changedFiles }).errors).toEqual([]);
  });

  it('*.stories.tsx を変えた PR はスクリーンショットか対象外の理由が要る', () => {
    const changedFiles = ['src/components/ui/button.stories.tsx'];
    expect(run({ changedFiles }).errors).toHaveLength(1);
    expect(raw({ changedFiles, body: template }).errors).toContainEqual(
      expect.stringContaining('スクリーンショット'),
    );
    expect(
      run({ changedFiles, body: '![Default](https://example.com/button.png)' }).errors,
    ).toEqual([]);
    expect(
      run({ changedFiles, body: '![Default](https://example.com/button.png "Light")' }).errors,
    ).toEqual([]);
    expect(
      run({ changedFiles, body: '<img src="https://example.com/button.png" />' }).errors,
    ).toEqual([]);
    expect(
      run({ changedFiles, body: 'スクリーンショット: 対象外（title の整理のみ）' }).errors,
    ).toEqual([]);
    expect(run({ changedFiles, body: 'スクリーンショット: 対象外（）' }).errors).toHaveLength(1);
    expect(run({ changedFiles, body: '![Default](   )' }).errors).toHaveLength(1);
  });

  it('コードブロック・行内コード・コメントの中の画像はスクリーンショットの掲載とみなさない', () => {
    const changedFiles = ['src/components/ui/button.stories.tsx'];
    expect(
      run({ changedFiles, body: '```\n![Default](https://example.com/a.png)\n```' }).errors,
    ).toHaveLength(1);
    expect(
      run({ changedFiles, body: '`![Default](https://example.com/a.png)` を貼る' }).errors,
    ).toHaveLength(1);
    expect(
      run({ changedFiles, body: '`<img src="https://example.com/a.png" />` に対応' }).errors,
    ).toHaveLength(1);
    expect(
      run({ changedFiles, body: '<!-- ![Default](https://example.com/a.png) -->' }).errors,
    ).toHaveLength(1);
  });
});

// PR の本文に3つの欄を書く決まり（オーナーの決定。docs/guides/testing-policy.md の「PR 本文の3つの欄」）
describe('コードを変えた PR は、本文の3つの欄を書く', () => {
  const changedFiles = ['src/lib/foo.ts'];
  const SECTIONS = [
    ['テスト項目', 'テスト項目'],
    ['テストで保証していること', 'テストで保証していること'],
    ['変異テストの結果', '変異テスト'],
  ] as const;
  const bodyWith = (title: string, content: string | null) =>
    SECTIONS.map(([t]) =>
      t === title ? (content === null ? '' : `## ${t}\n${content}`) : `## ${t}\n- 書いた`,
    ).join('\n\n');
  const errorsOf = (body: string, files: string[] = changedFiles) =>
    raw({ changedFiles: files, body }).errors;

  it('3つとも書いてあれば通る', () => {
    expect(errorsOf(FILLED)).toEqual([]);
  });

  it('本文が空なら、欄ごとに落とし、書く欄と対象外の書き方を出す', () => {
    const errors = errorsOf('');
    expect(errors).toHaveLength(3);
    SECTIONS.forEach(([title, label], i) => {
      expect(errors[i]).toContain(`## ${title}`);
      expect(errors[i]).toContain(`${label}: 対象外（理由）`);
    });
  });

  it('テンプレートのまま出したら、3つとも落とす', () => {
    expect(errorsOf(template)).toHaveLength(3);
  });

  describe.each(SECTIONS)('%s', (title, label) => {
    it.each([
      ['欄が無い', null],
      ['空', ''],
      ['コメントだけ', '<!-- 書き方の例\n| a | b | -->'],
      ['空の表', '| a | b |\n|---|---|\n|  |  |'],
      ['区切りの無い空の行', '|  |  |'],
      ['空の箇条書きとチェック欄', '-\n- [ ]\n* \n- [x] '],
      ['下の見出しだけ', '### 手動'],
      ['空のコードブロック', '```text\n```'],
      ['理由が空の対象外', `${label}: 対象外（）`],
      ['理由が空白だけの対象外', `- ${label}: 対象外（ \u3000）`],
      ['理由が見本のままの対象外', `${label}: 対象外（理由）`],
      ['理由が見本のまま（半角括弧）', `${label}: 対象外( 理由 )`],
      ['理由の無い対象外', '対象外'],
    ])('%sなら落とす', (_name, content) => {
      const errors = errorsOf(bodyWith(title, content));
      expect(errors).toHaveLength(1);
      expect(errors[0]).toContain(`## ${title}`);
    });

    it('理由を書いた対象外の行があれば、欄が無くても通る', () => {
      const body = `${bodyWith(title, null)}\n\n${label}: 対象外（名前の変更だけ）`;
      expect(errorsOf(body)).toEqual([]);
    });

    it('コードブロックの中の見出しは、欄とみなさない', () => {
      const body = `${bodyWith(title, null)}\n\n\`\`\`\n## ${title}\n- 例\n\`\`\``;
      expect(errorsOf(body)).toHaveLength(1);
    });
  });

  it.each([
    ['テスト項目', '対象外（文言だけ）'],
    ['テスト項目', 'テスト項目: 対象外（foo() の改名だけ）'],
    ['テストで保証していること', '- 対象外(理由は設定だけのため)'],
    ['変異テストの結果', '変異テストの結果: 対象外（設定だけ）'],
  ])('%s の欄の中に理由つきで書いた「%s」は通る', (title, content) => {
    expect(errorsOf(bodyWith(title, content))).toEqual([]);
  });

  it.each([
    ['テスト項目', '変異テスト: 対象外（x）'],
    ['テストで保証していること', 'テスト項目: 対象外（x）'],
    ['変異テストの結果', 'テストで保証していること: 対象外（x）'],
  ])('%s の欄に書いた別の欄の対象外の行（%s）は、中身に数えない', (title, content) => {
    const errors = errorsOf(bodyWith(title, content));
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain(`## ${title}`);
  });

  it.each([
    ['src/lib/foo.test.ts', '変異テスト: 対象外'],
    ['src/lib/rateLimit.ts', '高リスク追加要件: 対象外'],
  ])('欄の中の「対象外（理由）」だけでは、%s の KILLED の検査を外せない', (file, hint) => {
    const body = `${bodyWith('変異テストの結果', '対象外（設定だけ）')}\n反証テスト: y`;
    const errors = errorsOf(body, [file]);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain(hint);
  });

  // 「変異テストの結果: 対象外（理由）」は見出しと同じ名前なので、「変異テスト: 対象外」と同じに扱う
  const resultLabel = (reason: string) =>
    bodyWith('変異テストの結果', `変異テストの結果: 対象外（${reason}）`);

  it.each(['src/lib/foo.test.ts', '.github/workflows/ci.yml'])(
    '%s を変えた PR は「変異テストの結果: 対象外（理由あり）」で通る',
    (file) => {
      expect(errorsOf(resultLabel('設定だけ'), [file])).toEqual([]);
    },
  );

  it.each(['', '理由'])(
    '「変異テストの結果: 対象外（%s）」は、KILLED の検査を外せない',
    (reason) => {
      const errors = errorsOf(resultLabel(reason), ['src/lib/foo.test.ts']);
      expect(errors).toHaveLength(1);
      expect(errors[0]).toContain('変異テスト: 対象外');
    },
  );

  it('高リスク箇所は、「変異テストの結果: 対象外」だけでは通らない', () => {
    const body = `${resultLabel('x')}\n反証テスト: y`;
    const errors = errorsOf(body, ['src/lib/rateLimit.ts']);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain('高リスク追加要件: 対象外');
  });

  it('文の終わりが「対象外」でも、中身に数える', () => {
    expect(errorsOf(bodyWith('テスト項目', '- 地図の画面は対象外'))).toEqual([]);
  });

  it('記入した箇条書きの下に空の - が残っても通る', () => {
    expect(errorsOf(bodyWith('テスト項目', '- 起動した\n-'))).toEqual([]);
  });

  it('| を含む箇条書きの下に空の - が残っても通る', () => {
    expect(errorsOf(bodyWith('テスト項目', '- `a | b` を確かめた\n-'))).toEqual([]);
  });

  it('区切りの行の上にある | の無い文は、中身に数える', () => {
    expect(errorsOf(bodyWith('テスト項目', '起動した\n|---|'))).toEqual([]);
  });

  it('1行で閉じた ``` は、コードブロックの始まりとみなさない', () => {
    const body = [
      '## テスト項目',
      '```npm test```',
      '## テストで保証していること',
      '- x',
      '## 変異テストの結果',
      '```',
      'KILLED a',
      '```',
    ].join('\n');
    expect(errorsOf(body)).toEqual([]);
  });

  it.each([
    ['````', '````'],
    ['~~~', '~~~'],
    ['~~~ `x`', '~~~'],
    ['```ts', '```'],
  ])('%s で開いたコードブロックの中の見出しは、欄とみなさない', (open, close) => {
    const body = `${bodyWith('テスト項目', null)}\n\n${open}\n## テスト項目\n- 例\n${close}`;
    expect(errorsOf(body)).toHaveLength(1);
  });

  it('コードブロックに貼った結果は、欄の中身とみなす', () => {
    const body = bodyWith('変異テストの結果', '```\n# 出力\nKILLED a\n```');
    expect(errorsOf(body)).toEqual([]);
  });

  it.each(['#', '###', '######'])('見出しの深さ（%s）と順番は問わない', (hashes) => {
    const body = [...SECTIONS]
      .reverse()
      .map(([title]) => `${hashes} ${title}\n- 書いた`)
      .join('\n');
    expect(errorsOf(body)).toEqual([]);
  });

  it('同じ深さの次の見出しより下は、欄の中身とみなさない', () => {
    const body = `${bodyWith('テスト項目', '')}\n\n## テスト項目\n\n## 関連Issue\nRefs #1`;
    expect(errorsOf(body)).toHaveLength(1);
  });

  it('深い見出しで書いた次の欄の中身は、前の欄に数えない', () => {
    const body = bodyWith('テスト項目', '').replace('## テストで保証', '### テストで保証');
    expect(errorsOf(body)).toHaveLength(1);
  });

  it('下の見出しに分けて書いた中身は数える', () => {
    expect(errorsOf(bodyWith('テスト項目', '### 手動\n- 起動した'))).toEqual([]);
  });

  it('改行が CRLF でも同じ判定になる', () => {
    expect(errorsOf(FILLED.replaceAll('\n', '\r\n'))).toEqual([]);
    expect(errorsOf(template.replaceAll('\n', '\r\n'))).toHaveLength(3);
    const noReason = bodyWith('テスト項目', '対象外（）');
    expect(errorsOf(noReason.replaceAll('\n', '\r\n'))).toHaveLength(1);
  });

  it.each([
    ['README.md'],
    ['docs/guides/ci-cd.md'],
    ['docs/perf/result.png'],
    ['.github/pull_request_template.md'],
  ])('文書だけの PR（%s）は求めない', (file) => {
    expect(errorsOf('', [file])).toEqual([]);
  });

  it.each(['src/docs/a.ts', 'docs.ts', 'a.mdx', 'package.json', 'public/icon.png'])(
    '文書でないファイル（%s）が1つでもあれば求める',
    (file) => {
      expect(errorsOf('', ['README.md', file])).toHaveLength(3);
    },
  );

  it('bot の PR と昇格 PR には求めない', () => {
    expect(raw({ isBot: true, changedFiles }).errors).toEqual([]);
    expect(raw({ base: 'main', head: 'develop', changedFiles }).errors).toEqual([]);
  });

  it('積み上げた作業ブランチ向けの PR にも求める', () => {
    expect(raw({ base: 'feat/parent', changedFiles }).errors).toHaveLength(3);
  });

  it('テストを変えて欄が空のとき、変異テストのエラーは1つだけ出す', () => {
    const errors = errorsOf('', ['src/lib/foo.test.ts']);
    expect(errors).toHaveLength(3);
    expect(errors.filter((e) => e.includes('変異テスト'))).toHaveLength(1);
  });

  it('KILLED を欄の外に書いても、欄が空なら落とす', () => {
    const body = `KILLED\n${bodyWith('変異テストの結果', '')}`;
    expect(errorsOf(body, ['src/lib/foo.test.ts'])).toHaveLength(1);
  });

  it('高リスク箇所は、「変異テスト: 対象外」だけでは通らない', () => {
    const body = `${bodyWith('変異テストの結果', '')}\n変異テスト: 対象外（x）\n反証テスト: y`;
    const errors = errorsOf(body, ['src/lib/rateLimit.ts']);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain('高リスク追加要件: 対象外');
  });

  it('エラーの文に、本文の中身を出さない', () => {
    const body = '## テスト項目\n::error::injected\n## 変異テスト: 対象外（::stop-commands::x）';
    const { errors } = raw({ changedFiles, body });
    expect(errors.join('\n')).not.toMatch(/injected|stop-commands/);
  });

  it('見出しの行に空白が長く続いても、すぐ終わる', () => {
    const body = `# ${' '.repeat(65000)}\u2028`;
    const started = performance.now();
    raw({ changedFiles, body });
    expect(performance.now() - started).toBeLessThan(2000);
  });

  // GitHub の本文の上限は 65536 文字
  it.each([
    ['', '\n'],
    ['対象外', '\n'],
    ['', ' \n'],
    ['', '<!--'],
    ['', '```x\n'],
    ['', '!['],
    ['', '<img '],
    ['', '# '],
    ['', '|'],
    ['', '- '],
  ])(
    '%j のあとに %j を上限まで並べた本文でも、すぐ終わる',
    (head, unit) => {
      // 末尾の U+2028 は、. が越えられない文字
      const body = `${head}${unit.repeat(65536)}`.slice(0, 65535) + '\u2028';
      const started = performance.now();
      raw({ changedFiles: [...changedFiles, 'src/a.stories.tsx'], body });
      // 今の FENCE_RE だけで約2秒かかる入力がある。CI の遅さを見込んだ上限
      expect(performance.now() - started).toBeLessThan(10_000);
    },
    60_000,
  );
});
