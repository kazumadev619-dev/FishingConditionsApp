import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadPorts, type Port, type PortsState } from './usePortsData';

vi.mock('@/lib/logger', () => ({ logger: { error: vi.fn() } }));

/** 1回読み込むあいだに画面に渡るものを、順に全部残す */
async function load(fetchStub: () => Promise<Response>) {
  vi.stubGlobal('fetch', vi.fn(fetchStub));
  const shown: PortsState[] = [];
  await loadPorts((state) => shown.push(state));
  return shown;
}

const port = (id: string): Port => ({
  id,
  name: id,
  prefecture_code: '14',
  prefecture_name: '神奈川県',
  port_code: '1',
  latitude: 35.3,
  longitude: 139.5,
});

afterEach(() => {
  vi.unstubAllGlobals();
});

// 期待値の出どころ: issue #583 の「文の一覧」、ADR-014 の3節（応答の文は画面に出さない）
describe('港の一覧の失敗は、決めた文と、再試行の要否で渡す (#583)', () => {
  it.each<[string, () => Promise<Response>, string, boolean]>([
    [
      '通信が切れた',
      () => Promise.reject(new TypeError('Failed to fetch')),
      '通信できませんでした。接続を確かめて、もう一度お試しください。',
      true,
    ],
    [
      '401',
      async () => Response.json({ error: 'Unauthorized' }, { status: 401 }),
      'ログインが必要です。',
      false,
    ],
    [
      'DB につながらない 503',
      async () => Response.json({ error: '応答の文', code: 'DB_UNAVAILABLE' }, { status: 503 }),
      '一時的に利用できません。時間をおいて、もう一度お試しください。',
      true,
    ],
    [
      '500',
      async () => Response.json({ error: '港情報の取得に失敗しました' }, { status: 500 }),
      'サーバーで問題が発生しました。',
      false,
    ],
    [
      'JSON でない 200',
      async () => new Response('<html>', { status: 200 }),
      'サーバーで問題が発生しました。',
      false,
    ],
  ])('%s', async (_label, fetchStub, message, canRetry) => {
    const shown = await load(fetchStub);

    expect(shown.at(-1)).toMatchObject({
      ports: [],
      isLoading: false,
      error: { message, canRetry },
    });
  });
});

describe('港の一覧の読み込み', () => {
  it('読み込みを始めたら、前の失敗を消して読み込み中にし、届いた港を渡す', async () => {
    const ports = [port('江ノ島'), port('真鶴')];

    const shown = await load(async () => Response.json({ ports, total: 2 }));

    expect(shown).toEqual([
      { ports: [], isLoading: true, error: null },
      { ports, isLoading: false, error: null },
    ]);
  });
});
