import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { checkPr, highRiskPaths } from './check-pr.mjs';

const root = resolve(import.meta.dirname, '..');
const policy = readFileSync(resolve(root, 'docs/guides/testing-policy.md'), 'utf8');
const template = readFileSync(resolve(root, '.github/pull_request_template.md'), 'utf8');

const run = (over: Partial<Parameters<typeof checkPr>[0]>) =>
  checkPr({ base: 'develop', head: 'feat/x', body: '', changedFiles: [], policy, ...over });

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
    expect(run({ changedFiles, body: template }).errors).toHaveLength(3);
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
    expect(run({ changedFiles, body: template }).errors).toHaveLength(1);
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
