import { expect, expectDashboard, getPortId, test } from './fixtures';

test.describe('お気に入り（#439, #78）', () => {
  test('E2E-FAV-01 お気に入りに追加・削除し、再読み込み後も状態が保たれる（#439, #78）', async ({
    testUserPage: page,
  }) => {
    await page.goto('/dashboard');
    await expect(page).toHaveURL((url) => url.pathname === '/dashboard');

    await test.step('お気に入りに追加し、再読み込み後も登録済みが保たれる', async () => {
      const addButton = page.getByRole('button', { name: 'お気に入りに追加' });
      await expect(addButton).toBeEnabled();
      await addButton.click();

      await expect(page).toHaveURL(/\/dashboard\?locationId=[0-9a-f-]+/);
      await expect(page.getByRole('button', { name: 'お気に入りから削除' })).toBeVisible();

      await page.reload();
      await expect(page.getByRole('button', { name: 'お気に入りから削除' })).toBeVisible();
    });

    await test.step('お気に入りから削除し、再読み込み後も未登録が保たれる', async () => {
      const removeButton = page.getByRole('button', { name: 'お気に入りから削除' });
      await expect(removeButton).toBeEnabled();

      // removeFavorite は楽観更新の直後に DELETE を投げるため、完了を待ってから reload する
      const deleteResponsePromise = page.waitForResponse(
        (res) => res.url().includes('/api/favorites') && res.request().method() === 'DELETE',
      );
      await removeButton.click();
      const deleteResponse = await deleteResponsePromise;
      expect(deleteResponse.ok()).toBe(true);

      await expect(page.getByRole('button', { name: 'お気に入りに追加' })).toBeVisible();

      await page.reload();
      await expect(page.getByRole('button', { name: 'お気に入りに追加' })).toBeVisible();
    });
  });

  test('E2E-FAV-02 お気に入り一覧から場所を選ぶとその場所のダッシュボードに切り替わる（#439）', async ({
    testUserPage: page,
  }) => {
    const enoshimaPortId = await getPortId('14', '19');

    await page.goto(`/dashboard?portId=${enoshimaPortId}`);
    await expect(page.getByRole('heading', { name: '江ノ島 の釣り条件' })).toBeVisible();

    const addButton = page.getByRole('button', { name: 'お気に入りに追加' });
    await expect(addButton).toBeEnabled();
    await addButton.click();
    await expect(page).toHaveURL(/\/dashboard\?locationId=[0-9a-f-]+/);
    await expect(page.getByRole('button', { name: 'お気に入りから削除' })).toBeVisible();

    await page.goto('/dashboard');
    await expect(page.getByRole('heading', { name: '東京湾（芝浦） の釣り条件' })).toBeVisible();

    await page.getByRole('button', { name: '釣り場' }).click();
    await page.getByRole('button', { name: 'お気に入り', exact: true }).click();

    const dialog = page.getByRole('dialog', { name: 'お気に入り' });
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: /江ノ島/ }).click();

    await expect(page).toHaveURL(/\/dashboard\?locationId=[0-9a-f-]+/);
    await dialog.getByRole('button', { name: 'Close' }).click();
    await expect(dialog).toBeHidden();

    await expect(page.getByRole('heading', { name: '江ノ島 の釣り条件' })).toBeVisible();
    await expectDashboard(page, { isFavorite: true });
  });

  test('E2E-FAV-03 一覧の読み込みが 503 のとき、応答の文ではなく決めた文が出て、「再試行」で一覧が出る（ADR-014 の3節、#583 の文の一覧）', async ({
    testUserPage: page,
  }) => {
    await page.goto('/dashboard');
    const addButton = page.getByRole('button', { name: 'お気に入りに追加' });
    await expect(addButton).toBeEnabled();
    await addButton.click();
    await expect(page).toHaveURL(/\/dashboard\?locationId=[0-9a-f-]+/);

    let available = false;
    await page.route('**/api/favorites', (route) =>
      available
        ? route.fallback()
        : route.fulfill({ status: 503, json: { error: '応答の文', code: 'DB_UNAVAILABLE' } }),
    );
    await page.reload();
    await page.getByRole('button', { name: '釣り場' }).click();
    await page.getByRole('button', { name: 'お気に入り', exact: true }).click();

    const dialog = page.getByRole('dialog', { name: 'お気に入り' });
    const message = dialog.getByText(
      '一時的に利用できません。時間をおいて、もう一度お試しください。',
      { exact: true },
    );
    await expect(message).toBeVisible();
    await expect(dialog.getByText('応答の文')).toHaveCount(0);

    available = true;
    await dialog.getByRole('button', { name: '再試行' }).click();

    await expect(dialog.getByRole('button', { name: /芝浦/ })).toBeVisible();
    await expect(message).toHaveCount(0);
    // 同じ一覧を使うダッシュボードのハートも、登録済みに戻る
    await dialog.getByRole('button', { name: 'Close' }).click();
    await expect(page.getByRole('button', { name: 'お気に入りから削除' })).toBeVisible();
  });

  test('E2E-FAV-04 ハートでの追加の失敗が、決めた文で出る。登録できたのに通信が切れたときは、「再試行」で登録済みになる（ADR-015 の1節、#583）', async ({
    testUserPage: page,
  }) => {
    await page.goto('/dashboard');
    const addButton = page.getByRole('button', { name: 'お気に入りに追加' });
    await expect(addButton).toBeEnabled();

    await page.route('**/api/favorites', (route) =>
      route.request().method() === 'POST'
        ? route.fulfill({
            status: 503,
            json: { error: '応答の文', instance: '/errors/e2e-trace-1' },
          })
        : route.fallback(),
    );
    await addButton.click();
    const unavailable = page.getByText(
      '一時的に利用できません。時間をおいて、もう一度お試しください。',
      { exact: true },
    );
    await expect(unavailable).toBeVisible();
    await expect(page.getByText('応答の文')).toHaveCount(0);
    // 番号は「お問い合わせ番号: …」と出す（ADR-015 の2節）
    await expect(page.getByText('お問い合わせ番号: e2e-trace-1')).toBeVisible();
    await expect(addButton).toBeVisible();

    // サーバーでは登録が済み、応答だけが届かない。
    // 取り直せれば表示がすぐ合い、「再試行」が要らないので、取り直しも切る
    await page.unroute('**/api/favorites');
    await page.route('**/api/favorites', async (route) => {
      if (route.request().method() === 'POST') await route.fetch();
      await route.abort();
    });
    await page.getByRole('button', { name: '再試行' }).click();
    const disconnected = page.getByText(
      '通信できませんでした。接続を確かめて、もう一度お試しください。',
      { exact: true },
    );
    await expect(disconnected).toBeVisible();
    await expect(unavailable).toHaveCount(0);

    await page.unroute('**/api/favorites');
    await page.getByRole('button', { name: '再試行' }).click();
    await expect(page).toHaveURL(/\/dashboard\?locationId=[0-9a-f-]+/);
    await expect(page.getByRole('button', { name: 'お気に入りから削除' })).toBeVisible();
    await expect(
      page.getByText('既にお気に入りに追加されています。', { exact: true }),
    ).toBeVisible();
    await expect(disconnected).toHaveCount(0);
    // 押し直しても変わらない失敗には「再試行」を出さない
    await expect(page.getByRole('button', { name: '再試行' })).toHaveCount(0);
  });

  test('E2E-FAV-05 一覧からの削除の失敗が、閉じて開き直しても行の下に出る。削除できたのに通信が切れたときは、「再試行」で行が消える（ADR-015 の1節、#583）', async ({
    testUserPage: page,
  }) => {
    await page.goto('/dashboard');
    const addButton = page.getByRole('button', { name: 'お気に入りに追加' });
    await expect(addButton).toBeEnabled();
    await addButton.click();
    await expect(page).toHaveURL(/\/dashboard\?locationId=[0-9a-f-]+/);

    let answer = () => {};
    const closed = new Promise<void>((resolve) => {
      answer = resolve;
    });
    await page.route('**/api/favorites?*', async (route) => {
      await closed;
      await route.fulfill({ status: 503, json: { error: '応答の文' } });
    });
    const openList = page.getByRole('button', { name: 'お気に入り', exact: true });
    await page.getByRole('button', { name: '釣り場' }).click();
    await openList.click();
    const dialog = page.getByRole('dialog', { name: 'お気に入り' });
    await dialog.getByRole('button', { name: 'お気に入りから削除', exact: true }).click();
    await expect(dialog.getByText('お気に入りはまだありません')).toBeVisible();

    // 答えが届く前に閉じる
    await dialog.getByRole('button', { name: 'Close' }).click();
    await expect(dialog).toBeHidden();
    const failed = page.waitForResponse((res) => res.request().method() === 'DELETE');
    answer();
    await failed;
    await openList.click();
    const unavailable = dialog.getByText(
      '一時的に利用できません。時間をおいて、もう一度お試しください。',
      { exact: true },
    );
    await expect(unavailable).toBeVisible();
    await expect(dialog.getByText('応答の文')).toHaveCount(0);
    await expect(dialog.getByRole('button', { name: /芝浦/ })).toBeVisible();

    // サーバーでは削除が済み、応答だけが届かない。
    // 取り直せれば行がすぐ消え、「再試行」が要らないので、取り直しも失敗させる
    await page.route('**/api/favorites', (route) => route.fulfill({ status: 500 }));
    await page.unroute('**/api/favorites?*');
    await page.route('**/api/favorites?*', async (route) => {
      await route.fetch();
      await route.abort();
    });
    await dialog.getByRole('button', { name: '再試行' }).click();
    const disconnected = dialog.getByText(
      '通信できませんでした。接続を確かめて、もう一度お試しください。',
      { exact: true },
    );
    await expect(disconnected).toBeVisible();
    await expect(unavailable).toHaveCount(0);

    // 見終わった失敗は、閉じると消える
    await dialog.getByRole('button', { name: 'Close' }).click();
    await expect(dialog).toBeHidden();
    await openList.click();
    await expect(dialog.getByRole('button', { name: /芝浦/ })).toBeVisible();
    await expect(disconnected).toHaveCount(0);

    // 削除の再試行は 404 になる。もう登録されていないので、失敗にしない
    await dialog.getByRole('button', { name: 'お気に入りから削除', exact: true }).click();
    await expect(disconnected).toBeVisible();
    await page.unroute('**/api/favorites?*');
    await page.unroute('**/api/favorites');
    const missing = page.waitForResponse((res) => res.request().method() === 'DELETE');
    await dialog.getByRole('button', { name: '再試行' }).click();
    expect((await missing).status()).toBe(404);
    await expect(dialog.getByText('お気に入りはまだありません')).toBeVisible();
    await expect(dialog.getByText('見つかりませんでした。')).toHaveCount(0);
  });

  test('E2E-FAV-06 一覧を読めず未登録に見えるハートを押すと、登録済みになって 409 の文が出る。一覧から削除すると文が消える（ADR-015 の1節、#583）', async ({
    testUserPage: page,
  }) => {
    await page.goto('/dashboard');
    const addButton = page.getByRole('button', { name: 'お気に入りに追加' });
    await expect(addButton).toBeEnabled();
    await addButton.click();
    await expect(page).toHaveURL(/\/dashboard\?locationId=[0-9a-f-]+/);
    await expect(page.getByRole('button', { name: 'お気に入りから削除' })).toBeVisible();

    // 一覧を読めないので、登録済みでもハートは未登録に見える
    await page.route('**/api/favorites', (route) =>
      route.request().method() === 'GET'
        ? route.fulfill({ status: 503, json: { error: '応答の文' } })
        : route.fallback(),
    );
    await page.reload();
    await expect(addButton).toBeEnabled();
    await addButton.click();
    const already = page.getByText('既にお気に入りに追加されています。', { exact: true });
    await expect(already).toBeVisible();
    // 409 で登録済みと分かるので、一覧を読めないままでもハートは登録済みになる
    await expect(
      page.getByRole('button', { name: 'お気に入りから削除', exact: true }),
    ).toBeVisible();

    await page.unroute('**/api/favorites');
    await page.getByRole('button', { name: '釣り場' }).click();
    await page.getByRole('button', { name: 'お気に入り', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'お気に入り' });
    await dialog.getByRole('button', { name: '再試行' }).click();
    await dialog.getByRole('button', { name: 'お気に入りから削除', exact: true }).click();
    await expect(dialog.getByText('お気に入りはまだありません')).toBeVisible();
    await dialog.getByRole('button', { name: 'Close' }).click();
    await expect(addButton).toBeVisible();
    await expect(already).toHaveCount(0);
  });

  test('E2E-FAV-07 追加の答えを待つ行は押せず、消せない。追加と削除が両方失敗したら、仮の行もハートの登録済みも残らない（#583）', async ({
    testUserPage: page,
  }) => {
    // 登録の無い、ID のある場所を作る
    await page.goto('/dashboard');
    const addButton = page.getByRole('button', { name: 'お気に入りに追加' });
    const heartRemove = page.getByRole('button', { name: 'お気に入りから削除', exact: true });
    await expect(addButton).toBeEnabled();
    await addButton.click();
    await expect(page).toHaveURL(/\/dashboard\?locationId=[0-9a-f-]+/);
    const removed = page.waitForResponse((res) => res.request().method() === 'DELETE');
    await heartRemove.click();
    expect((await removed).ok()).toBe(true);
    await expect(addButton).toBeVisible();

    let answer = () => {};
    const ready = new Promise<void>((resolve) => {
      answer = resolve;
    });
    await page.route(/\/api\/favorites(\?|$)/, async (route) => {
      if (route.request().method() === 'GET') return route.fallback();
      await ready;
      await route.fulfill({ status: 503, json: { error: '応答の文' } });
    });
    await addButton.click();
    await page.getByRole('button', { name: '釣り場' }).click();
    const openList = page.getByRole('button', { name: 'お気に入り', exact: true });
    await openList.click();
    const dialog = page.getByRole('dialog', { name: 'お気に入り' });
    await expect(dialog.getByRole('button', { name: /芝浦/ })).toBeDisabled();
    await expect(
      dialog.getByRole('button', { name: 'お気に入りから削除', exact: true }),
    ).toBeDisabled();
    await dialog.getByRole('button', { name: 'Close' }).click();
    await expect(dialog).toBeHidden();

    await heartRemove.click();
    const failed = ['POST', 'DELETE'].map((method) =>
      page.waitForResponse((res) => res.request().method() === method),
    );
    answer();
    await Promise.all(failed);
    await openList.click();
    await expect(dialog.getByText('お気に入りはまだありません')).toBeVisible();
    await dialog.getByRole('button', { name: 'Close' }).click();
    await expect(addButton).toBeVisible();
  });

  test('E2E-FAV-08 一覧の取り直しが失敗しても、前の一覧とハートが残り、文と「再試行」が一覧の上に出る（#583）', async ({
    testUserPage: page,
  }) => {
    const addButton = page.getByRole('button', { name: 'お気に入りに追加' });
    const heartRemove = page.getByRole('button', { name: 'お気に入りから削除', exact: true });
    await page.goto('/dashboard');
    await expect(addButton).toBeEnabled();
    await addButton.click();
    await expect(page).toHaveURL(/\/dashboard\?locationId=[0-9a-f-]+/);

    await page.goto(`/dashboard?portId=${await getPortId('14', '19')}`);
    await expect(addButton).toBeEnabled();
    await page.route('**/api/favorites', (route) =>
      route.request().method() === 'GET'
        ? route.fulfill({ status: 503, json: { error: '応答の文' } })
        : route.fallback(),
    );
    const failed = page.waitForResponse(
      (res) => res.url().endsWith('/api/favorites') && res.status() === 503,
    );
    await addButton.click();
    await failed;
    await expect(page).toHaveURL(/\/dashboard\?locationId=[0-9a-f-]+/);
    await expect(heartRemove).toBeVisible();

    await page.getByRole('button', { name: '釣り場' }).click();
    await page.getByRole('button', { name: 'お気に入り', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'お気に入り' });
    const unavailable = dialog.getByText(
      '一時的に利用できません。時間をおいて、もう一度お試しください。',
      { exact: true },
    );
    await expect(unavailable).toBeVisible();
    await expect(dialog.getByRole('button', { name: /江ノ島/ })).toBeEnabled();
    await expect(dialog.getByRole('button', { name: /芝浦/ })).toBeEnabled();

    await page.unroute('**/api/favorites');
    await dialog.getByRole('button', { name: '再試行' }).click();
    await expect(unavailable).toHaveCount(0);
    await expect(dialog.getByRole('button', { name: /江ノ島/ })).toBeVisible();
    await expect(dialog.getByRole('button', { name: /芝浦/ })).toBeVisible();
  });

  test('E2E-FAV-09 一覧からの削除の失敗は、取り直しのあとも残る。登録し直した行には出さない（#583）', async ({
    testUserPage: page,
  }) => {
    await page.goto('/dashboard');
    const addButton = page.getByRole('button', { name: 'お気に入りに追加' });
    const heartRemove = page.getByRole('button', { name: 'お気に入りから削除', exact: true });
    await expect(addButton).toBeEnabled();

    // 追加のあとの取り直しだけ失敗させ、行の id が仮のままの間に削除する
    await page.route('**/api/favorites', (route) =>
      route.request().method() === 'GET' ? route.fulfill({ status: 503 }) : route.fallback(),
    );
    await addButton.click();
    await expect(page).toHaveURL(/\/dashboard\?locationId=[0-9a-f-]+/);
    await page.getByRole('button', { name: '釣り場' }).click();
    const openList = page.getByRole('button', { name: 'お気に入り', exact: true });
    await openList.click();
    const dialog = page.getByRole('dialog', { name: 'お気に入り' });
    await expect(dialog.getByRole('button', { name: /芝浦/ })).toBeEnabled();
    await page.unroute('**/api/favorites');

    let answer = () => {};
    let ready = Promise.resolve();
    await page.route('**/api/favorites?*', async (route) => {
      await ready;
      await route.fulfill({ status: 500 });
    });
    const serverError = dialog.getByText('サーバーで問題が発生しました。', { exact: true });
    const refetched = page.waitForResponse(
      (res) => res.request().method() === 'GET' && res.url().endsWith('/api/favorites'),
    );
    await dialog.getByRole('button', { name: 'お気に入りから削除', exact: true }).click();
    expect((await refetched).ok()).toBe(true);
    // 取り直しで一覧の失敗の文が消えたあとも、行の失敗は残る
    await expect(dialog.getByText(/一時的に利用できません/)).toHaveCount(0);
    await expect(serverError).toBeVisible();

    // 答えが届く前に閉じ、失敗を次に開くまで残す
    ready = new Promise<void>((resolve) => {
      answer = resolve;
    });
    await dialog.getByRole('button', { name: 'お気に入りから削除', exact: true }).click();
    await expect(serverError).toHaveCount(0);
    await dialog.getByRole('button', { name: 'Close' }).click();
    await expect(dialog).toBeHidden();
    answer();
    await expect(heartRemove).toBeVisible();
    await page.unroute('**/api/favorites?*');

    // 開く前に、ハートで登録し直す
    await heartRemove.click();
    await expect(addButton).toBeVisible();
    await addButton.click();
    await expect(heartRemove).toBeVisible();
    await openList.click();
    await expect(dialog.getByRole('button', { name: /芝浦/ })).toBeEnabled();
    await expect(serverError).toHaveCount(0);
  });

  test('E2E-FAV-10 一覧で削除し、答えを待つ間にハートで登録し直したら、前の削除の失敗を出さない（#583）', async ({
    testUserPage: page,
  }) => {
    await page.goto('/dashboard');
    const addButton = page.getByRole('button', { name: 'お気に入りに追加' });
    const heartRemove = page.getByRole('button', { name: 'お気に入りから削除', exact: true });
    await expect(addButton).toBeEnabled();
    await addButton.click();
    await expect(page).toHaveURL(/\/dashboard\?locationId=[0-9a-f-]+/);

    // サーバーでは削除が済み、失敗の答えだけが遅れて届く
    let answer = () => {};
    const ready = new Promise<void>((resolve) => {
      answer = resolve;
    });
    let processed = () => {};
    const removed = new Promise<void>((resolve) => {
      processed = resolve;
    });
    await page.route('**/api/favorites?*', async (route) => {
      await route.fetch();
      processed();
      await ready;
      await route.fulfill({ status: 503 });
    });
    await page.getByRole('button', { name: '釣り場' }).click();
    const openList = page.getByRole('button', { name: 'お気に入り', exact: true });
    await openList.click();
    const dialog = page.getByRole('dialog', { name: 'お気に入り' });
    await dialog.getByRole('button', { name: 'お気に入りから削除', exact: true }).click();
    await removed;
    await dialog.getByRole('button', { name: 'Close' }).click();
    await expect(dialog).toBeHidden();

    const added = page.waitForResponse((res) => res.request().method() === 'POST');
    await addButton.click();
    expect((await added).status()).toBe(200);
    await expect(heartRemove).toBeVisible();
    const failed = page.waitForResponse((res) => res.request().method() === 'DELETE');
    const refetched = page.waitForResponse(
      (res) => res.request().method() === 'GET' && res.url().endsWith('/api/favorites'),
    );
    answer();
    await failed;
    await refetched;
    await openList.click();
    await expect(dialog.getByRole('button', { name: /芝浦/ })).toBeEnabled();
    await expect(dialog.getByText(/一時的に利用できません/)).toHaveCount(0);
  });

  test('E2E-FAV-11 当てはまらなくなったハートの失敗は、状態が戻っても出さない。あとから当てはまる失敗は出す（#583）', async ({
    testUserPage: page,
  }) => {
    // 登録の無い、ID のある場所を作る
    await page.goto('/dashboard');
    const addButton = page.getByRole('button', { name: 'お気に入りに追加' });
    const heartRemove = page.getByRole('button', { name: 'お気に入りから削除', exact: true });
    await expect(addButton).toBeEnabled();
    await addButton.click();
    await expect(page).toHaveURL(/\/dashboard\?locationId=[0-9a-f-]+/);
    await heartRemove.click();
    await expect(addButton).toBeVisible();
    await page.reload();
    await expect(addButton).toBeEnabled();

    await page.getByRole('button', { name: '釣り場' }).click();
    const openList = page.getByRole('button', { name: 'お気に入り', exact: true });
    const dialog = page.getByRole('dialog', { name: 'お気に入り' });
    const listRemove = dialog.getByRole('button', { name: 'お気に入りから削除', exact: true });
    const close = dialog.getByRole('button', { name: 'Close' });

    await test.step('登録できたのに応答が届かず、文が出る。取り直しで登録済みになると消え、一覧から削除しても戻らない', async () => {
      let read = () => {};
      const ready = new Promise<void>((resolve) => {
        read = resolve;
      });
      await page.route('**/api/favorites', async (route) => {
        if (route.request().method() === 'POST') {
          await route.fetch();
          return route.abort();
        }
        await ready;
        return route.fallback();
      });
      await addButton.click();
      const disconnected = page.getByText(/通信できませんでした/);
      await expect(disconnected).toBeVisible();
      read();
      await expect(heartRemove).toBeVisible();
      await expect(disconnected).toHaveCount(0);
      await page.unroute('**/api/favorites');

      await openList.click();
      await listRemove.click();
      await expect(dialog.getByText('お気に入りはまだありません')).toBeVisible();
      await close.click();
      await expect(addButton).toBeVisible();
      await expect(disconnected).toHaveCount(0);
    });

    await test.step('一覧での削除の答えを待つ間に追加が失敗し、そのあと削除が済んだら、追加の失敗を出す', async () => {
      await page.reload();
      await expect(addButton).toBeEnabled();
      await addButton.click();
      await expect(heartRemove).toBeVisible();
      await page.reload();
      await expect(heartRemove).toBeEnabled();

      let answer = () => {};
      const ready = new Promise<void>((resolve) => {
        answer = resolve;
      });
      await page.route('**/api/favorites?*', async (route) => {
        await ready;
        await route.fallback();
      });
      await page.route('**/api/favorites', (route) =>
        route.request().method() === 'POST' ? route.fulfill({ status: 503 }) : route.fallback(),
      );
      await page.getByRole('button', { name: '釣り場' }).click();
      await openList.click();
      await listRemove.click();
      await close.click();
      const failed = page.waitForResponse((res) => res.request().method() === 'POST');
      const refetched = page.waitForResponse(
        (res) => res.request().method() === 'GET' && res.url().endsWith('/api/favorites'),
      );
      await addButton.click();
      await failed;
      await refetched;
      await expect(heartRemove).toBeVisible();
      answer();
      await expect(addButton).toBeVisible();
      await expect(page.getByText(/一時的に利用できません/)).toBeVisible();
    });
  });

  test('E2E-FAV-12 ほかの場所へ移って戻っても、あとから当てはまるハートの失敗を出す（#583）', async ({
    testUserPage: page,
  }) => {
    const addButton = page.getByRole('button', { name: 'お気に入りに追加' });
    const heartRemove = page.getByRole('button', { name: 'お気に入りから削除', exact: true });
    for (const url of [`/dashboard?portId=${await getPortId('14', '19')}`, '/dashboard']) {
      await page.goto(url);
      await expect(addButton).toBeEnabled();
      await addButton.click();
      await expect(page).toHaveURL(/\/dashboard\?locationId=[0-9a-f-]+/);
      await expect(heartRemove).toBeVisible();
    }

    let answer = () => {};
    const ready = new Promise<void>((resolve) => {
      answer = resolve;
    });
    await page.route('**/api/favorites?*', async (route) => {
      await ready;
      await route.fallback();
    });
    await page.route('**/api/favorites', (route) =>
      route.request().method() === 'POST' ? route.fulfill({ status: 503 }) : route.fallback(),
    );
    await page.getByRole('button', { name: '釣り場' }).click();
    const openList = page.getByRole('button', { name: 'お気に入り', exact: true });
    const dialog = page.getByRole('dialog', { name: 'お気に入り' });
    const close = dialog.getByRole('button', { name: 'Close' });
    await openList.click();
    await dialog
      .getByRole('button', { name: /芝浦/ })
      .getByRole('button', { name: 'お気に入りから削除' })
      .click();
    await close.click();
    const failed = page.waitForResponse((res) => res.request().method() === 'POST');
    await addButton.click();
    await failed;
    await expect(heartRemove).toBeVisible();

    for (const [row, title] of [
      [/江ノ島/, '江ノ島 の釣り条件'],
      [/芝浦/, '東京湾（芝浦） の釣り条件'],
    ] as const) {
      await openList.click();
      await dialog.getByRole('button', { name: row }).click();
      await close.click();
      await expect(page.getByRole('heading', { name: title })).toBeVisible();
    }
    const unavailable = page.getByText(/一時的に利用できません/);
    await expect(unavailable).toHaveCount(0);
    answer();
    await expect(addButton).toBeVisible();
    await expect(unavailable).toBeVisible();
  });
});
