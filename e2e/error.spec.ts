import { expect, expectDashboard, getPortId, test } from './fixtures';

test.describe('上流 API エラー時の表示（docs/reference/api-error-handling.md）', () => {
  test('E2E-ERR-01 上流 API が失敗したときエラー画面が表示され、上流の応答本文は漏れない（docs/reference/api-error-handling.md）', async ({
    authenticatedPage: page,
  }) => {
    // scripts/perf/stub.mjs で 0,24（千島列島・伽藍埼）だけ潮汐の上流 503 を返す
    const failingPortId = await getPortId('0', '24');
    const errorMessage = page
      .getByRole('main')
      .getByText('一時的に利用できません。時間をおいて、もう一度お試しください。', { exact: true });

    await page.goto(`/dashboard?portId=${failingPortId}`);

    // ApiClient は 503 に対し指数バックオフ（100ms + 200ms + 400ms）で最大 3 回リトライする
    await expect(errorMessage).toBeVisible({ timeout: 15_000 });
    const retryButton = page.getByRole('button', { name: '再試行' });
    await expect(retryButton).toBeVisible();

    const mainContent = page.locator('main');
    const assertNoLeakedErrorDetails = async () => {
      await expect(mainContent).not.toContainText('STUB_UPSTREAM_ERROR_BODY_DO_NOT_LEAK');
      // Next.js 16 + React 19 本番ビルドでは ErrorBoundary の error.message が Minified React error になる
      await expect(mainContent).not.toContainText('Minified React error');
      await expect(mainContent).not.toContainText('https://react.dev/errors/');
      await expect(mainContent).not.toContainText(
        'An error occurred in the Server Components render',
      );
    };

    await assertNoLeakedErrorDetails();

    // 「再試行」押下で /dashboard への RSC 再取得が走り、引き続きエラー画面が表示される（#189）
    const retryResponsePromise = page.waitForResponse(
      (res) => new URL(res.url()).pathname === '/dashboard' && res.request().headers().rsc === '1',
      { timeout: 10_000 },
    );
    await retryButton.click();
    await retryResponsePromise;

    await expect(errorMessage).toBeVisible({ timeout: 15_000 });
    await expect(retryButton).toBeVisible();
    await assertNoLeakedErrorDetails();
  });

  test('E2E-ERR-02 想定外の例外のエラー画面から別の地点を選ぶと、その地点に切り替わる（docs/reference/api-error-handling.md, #583）', async ({
    authenticatedPage: page,
  }) => {
    // scripts/perf/stub.mjs で 0,22（床丹島）と 0,23（吉野浜）は日ごとの潮汐が空になり、描画が例外で終わる
    const failingPortId = await getPortId('0', '22');
    let reports = 0;
    page.on('request', (request) => {
      if (new URL(request.url()).pathname === '/api/client-errors') reports += 1;
    });
    const errorMessage = page.getByRole('main').getByText('サーバーで問題が発生しました。');
    const selectPort = async (name: string) => {
      await page.getByRole('combobox', { name: '港' }).click();
      await page.getByRole('option', { name, exact: true }).click();
    };
    // 1回の失敗で記録は1件。エラー画面を外して出し直すことを繰り返すと、件数が増え続ける
    const expectFailure = async (count: number) => {
      await expect(errorMessage).toBeVisible();
      await expect.poll(() => reports).toBe(count);
      await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 500)));
      expect(reports).toBe(count);
    };

    await page.goto(`/dashboard?portId=${failingPortId}`);
    await expectFailure(1);
    await expect(page.getByRole('button', { name: '再試行' })).toHaveCount(0);

    await page.getByRole('button', { name: '釣り場' }).click();
    await page.getByRole('tab', { name: '港' }).click();
    await page.getByRole('combobox', { name: '都道府県' }).click();
    await page.getByRole('option', { name: '千島列島' }).click();

    // 切り替えた先も失敗する。最初に失敗した地点に戻しても、もう一度描き直す
    await selectPort('吉野浜');
    await expectFailure(2);
    await selectPort('床丹島');
    await expect(page).toHaveURL(`/dashboard?portId=${failingPortId}`);
    await expectFailure(3);

    await page.getByRole('combobox', { name: '都道府県' }).click();
    await page.getByRole('option', { name: '神奈川県' }).click();
    await selectPort('江ノ島');

    await expect(page.getByRole('heading', { name: '江ノ島 の釣り条件' })).toBeVisible();
    await expect(errorMessage).toHaveCount(0);
    await expectDashboard(page);
    expect(reports).toBe(3);
  });

  test('E2E-ERR-03 無い港を指定すると場所を表示できないことだけを伝え、別の地点を選ぶと切り替わる（docs/reference/api-error-handling.md, #583）', async ({
    authenticatedPage: page,
  }) => {
    await page.goto('/dashboard?portId=99999999-9999-4999-8999-999999999999');

    const main = page.getByRole('main');
    const errorMessage = main.getByText('この場所を表示できませんでした。', { exact: true });
    await expect(errorMessage).toBeVisible();
    await expect(main.getByRole('button', { name: '再試行' })).toHaveCount(0);
    await expect(main.getByText('東京湾（芝浦）')).toHaveCount(0);

    await page.getByRole('button', { name: '釣り場' }).click();
    await page.getByRole('tab', { name: '港' }).click();
    await page.getByRole('combobox', { name: '都道府県' }).click();
    await page.getByRole('option', { name: '神奈川県' }).click();
    await page.getByRole('combobox', { name: '港' }).click();
    await page.getByRole('option', { name: '江ノ島', exact: true }).click();

    await expect(page.getByRole('heading', { name: '江ノ島 の釣り条件' })).toBeVisible();
    await expect(errorMessage).toHaveCount(0);
    await expectDashboard(page);
  });
});
