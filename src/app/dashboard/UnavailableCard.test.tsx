import type { ReactElement } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { UnavailableCard } from './UnavailableCard';

const refresh = vi.hoisted(() => vi.fn());
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }));

type Card = ReactElement<{ children: ReactElement<{ onRetry?: () => void }> }>;

beforeEach(() => {
  vi.clearAllMocks();
});

describe('UnavailableCard（#482、ADR-015 の2節）', () => {
  // node 環境には DOM が無いので、返す要素の onRetry を呼んで確かめる
  it('再試行で router.refresh() を呼び、サーバーの描画をやり直す', () => {
    const card = UnavailableCard({ message: '文', canRetry: true }) as Card;
    expect(refresh).not.toHaveBeenCalled();

    card.props.children.props.onRetry?.();

    // 回数の例外（testing-policy 5節）: 1回の再試行で、上流を余計に呼ばない
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('再試行できない失敗では、ErrorNotice に再試行を渡さない', () => {
    const card = UnavailableCard({ message: '文', canRetry: false }) as Card;

    expect(card.props.children.props.onRetry).toBeUndefined();
  });
});
