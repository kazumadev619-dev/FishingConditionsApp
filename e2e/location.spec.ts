import { expect, expectDashboard, test } from './fixtures';

test.describe('場所選択（#439）', () => {
  test('E2E-LOC-01 「港から選ぶ」で都道府県と港を選ぶとその港のダッシュボードに切り替わる（#439, code.csv, docs/reference/scoring-algorithm.md）', async ({
    authenticatedPage: page,
  }) => {
    await page.goto('/dashboard');
    await expect(page).toHaveURL((url) => url.pathname === '/dashboard');

    await page.getByRole('button', { name: '釣り場' }).click();
    await page.getByRole('tab', { name: '港' }).click();

    await page.getByRole('combobox', { name: '都道府県' }).click();
    await page.getByRole('option', { name: '神奈川県' }).click();

    await page.getByRole('combobox', { name: '港' }).click();
    await page.getByRole('option', { name: '江ノ島' }).click();

    await expect(page).toHaveURL(/\/dashboard\?portId=[0-9a-f-]+/);
    await expect(page.getByRole('heading', { name: '江ノ島 の釣り条件' })).toBeVisible();
    await expectDashboard(page);
  });

  test('E2E-LOC-02 「自由検索」で候補を選ぶとその場所のダッシュボードに切り替わる（#439, scripts/perf/stub.mjs）', async ({
    authenticatedPage: page,
  }) => {
    await page.goto('/dashboard');
    await expect(page).toHaveURL((url) => url.pathname === '/dashboard');

    await page.getByRole('button', { name: '釣り場' }).click();
    await page.getByRole('tab', { name: '検索' }).click();

    await page.getByRole('textbox', { name: '場所を検索' }).fill('東京');

    const candidate = page.getByRole('button', { name: /スタブ地点0/ });
    await expect(candidate).toBeVisible();
    await candidate.click();

    await expect(page).toHaveURL(/\/dashboard\?lat=35\.6&lng=139\.7&name=/);
    await expect(page.getByRole('heading', { name: 'スタブ地点0 の釣り条件' })).toBeVisible();
    await expectDashboard(page);
  });

  test('E2E-LOC-03 「自由検索」が 502 のとき、応答の文ではなく決めた文と「再試行」が出る（ADR-014 の3節、#583 の文の一覧）', async ({
    authenticatedPage: page,
  }) => {
    await page.route('**/api/locations/search?*', (route) =>
      route.fulfill({
        status: 502,
        json: { error: '応答の文', code: 'RATE_LIMITED', retryable: false },
      }),
    );
    await page.goto('/dashboard');

    await page.getByRole('button', { name: '釣り場' }).click();
    await page.getByRole('tab', { name: '検索' }).click();
    await page.getByRole('textbox', { name: '場所を検索' }).fill('東京');

    await expect(
      page.getByText('一時的に利用できません。時間をおいて、もう一度お試しください。', {
        exact: true,
      }),
    ).toBeVisible();
    await expect(page.getByRole('button', { name: '再試行' })).toBeVisible();
    await expect(page.getByText('応答の文')).toHaveCount(0);
    await expect(page.getByText('検索結果が見つかりませんでした')).toHaveCount(0);
  });

  test('E2E-LOC-05 「自由検索」で通信が切れたら、「再試行」で同じ言葉をもう一度検索できる（#583 の文の一覧）', async ({
    authenticatedPage: page,
  }) => {
    let connected = false;
    await page.route('**/api/locations/search?*', (route) => {
      if (!connected) return route.abort();
      const query = new URL(route.request().url()).searchParams.get('q');
      const place = {
        place_id: 'retried',
        name: `${query}の釣り場`,
        formatted_address: '日本',
        latitude: 35.6,
        longitude: 139.7,
      };
      return route.fulfill({ json: { status: 200, data: [place] } });
    });
    await page.goto('/dashboard');

    await page.getByRole('button', { name: '釣り場' }).click();
    await page.getByRole('tab', { name: '検索' }).click();
    await page.getByRole('textbox', { name: '場所を検索' }).fill('東京');

    const message = page.getByText(
      '通信できませんでした。接続を確かめて、もう一度お試しください。',
      { exact: true },
    );
    await expect(message).toBeVisible();

    connected = true;
    await page.getByRole('button', { name: '再試行' }).click();

    await expect(page.getByRole('button', { name: /東京の釣り場/ })).toBeVisible();
    await expect(message).toHaveCount(0);
  });

  test('E2E-LOC-04 「自由検索」で打ち直すと、最後に打った言葉の結果だけが表示される', async ({
    authenticatedPage: page,
  }) => {
    let releaseTokyo = () => {};
    const tokyoHeld = new Promise<void>((resolve) => {
      releaseTokyo = resolve;
    });
    let releaseKawasaki = () => {};
    const kawasakiHeld = new Promise<void>((resolve) => {
      releaseKawasaki = resolve;
    });
    await page.route('**/api/locations/search?*', async (route) => {
      const query = new URL(route.request().url()).searchParams.get('q');
      if (query === '東京') await tokyoHeld;
      if (query === '川崎') await kawasakiHeld;
      const place = {
        place_id: 'yokohama',
        name: '横浜の釣り場',
        formatted_address: '神奈川県横浜市',
        latitude: 35.4,
        longitude: 139.6,
      };
      await route.fulfill({
        json: { status: 200, data: query === '横浜' || query === '川崎' ? [place] : [] },
      });
    });
    await page.goto('/dashboard');

    await page.getByRole('button', { name: '釣り場' }).click();
    await page.getByRole('tab', { name: '検索' }).click();
    const input = page.getByRole('textbox', { name: '場所を検索' });
    const notFound = page.getByText('検索結果が見つかりませんでした');

    const tokyoRequest = page.waitForRequest(/\/api\/locations\/search\?/);
    await input.fill('東京');
    // 待ち直さずに、打った直後の表示を見る
    expect(await notFound.count()).toBe(0);
    await tokyoRequest;

    await input.fill('横浜');
    const candidate = page.getByRole('button', { name: /横浜の釣り場/ });
    await expect(candidate).toBeVisible();

    const tokyoResponse = page.waitForResponse(/\/api\/locations\/search\?/);
    releaseTokyo();
    await (await tokyoResponse).finished();
    // 届いた答えが画面に反映される間を置く
    await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 200)));
    expect(await candidate.count()).toBe(1);

    // 1文字にしたら、約0.3秒を待たずに消える
    await input.fill('横');
    expect(await candidate.count()).toBe(0);

    await input.fill('該当なし');
    await expect(notFound).toBeVisible();
    await expect(candidate).toHaveCount(0);

    // 検索中に1文字へ減らし、画面の時計を止めて、約0.3秒の待ち時間のうちに答えを届かせる
    const searching = input.locator('..').locator('.animate-spin');
    await input.fill('川崎');
    await expect(searching).toBeVisible();
    await page.clock.install();
    await page.clock.pauseAt(Date.now() + 60_000);
    await input.fill('川');
    expect(await searching.count()).toBe(0);

    const kawasakiResponse = page.waitForResponse(/\/api\/locations\/search\?/);
    releaseKawasaki();
    await (await kawasakiResponse).finished();
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(await candidate.count()).toBe(0);
    expect(await notFound.count()).toBe(0);
    expect(await searching.count()).toBe(0);

    // 答えが届いていたことを、待ち時間のうちに同じ言葉へ戻して確かめる
    await input.fill('川崎');
    await expect(candidate).toBeVisible();
  });
});
