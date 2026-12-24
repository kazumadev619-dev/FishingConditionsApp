import type { ReactElement } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { ApiUnavailable } from './UnavailableCard';

const refresh = vi.hoisted(() => vi.fn());
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }));

describe('ApiUnavailable（#482）', () => {
  // node 環境には DOM が無いので、返す要素の onRetry を呼んで確かめる
  it('再試行で router.refresh() を呼び、サーバーの描画をやり直す', () => {
    const element = ApiUnavailable({}) as ReactElement<{ onRetry: () => void }>;
    expect(refresh).not.toHaveBeenCalled();

    element.props.onRetry();

    expect(refresh).toHaveBeenCalled();
  });
});
