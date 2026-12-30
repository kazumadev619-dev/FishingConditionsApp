import type { Meta, StoryObj } from '@storybook/nextjs-vite';
import { spyOn, userEvent } from 'storybook/test';

import { FreeSearchTab } from './FreeSearchTab';

const meta = {
  title: 'organisms/LocationSearchTabs/FreeSearchTab',
  component: FreeSearchTab,
  parameters: { nextjs: { appDirectory: true } },
  decorators: [
    // メニューの中の幅に合わせる
    (Story) => (
      <div className="w-44">
        <Story />
      </div>
    ),
  ],
  play: async ({ canvas }) => {
    // Light & Dark の並列表示では、入力欄が2つ出る
    for (const input of canvas.getAllByRole('textbox')) await userEvent.type(input, '東京');
  },
} satisfies Meta<typeof FreeSearchTab>;

export default meta;
type Story = StoryObj<typeof meta>;

/** 検索の API が、決まった応答を返す（null は通信が切れたとき） */
const answering = (respond: () => Response | null): Pick<Story, 'beforeEach'> => ({
  beforeEach: () => {
    const fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(async () => {
      const response = respond();
      if (!response) throw new TypeError('Failed to fetch');
      return response;
    });
    return () => fetchSpy.mockRestore();
  },
});

const problem = (status: number, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify({ type: 'about:blank', status, instance: '/errors/a1b2c3d4' }), {
    status,
    headers: { 'Content-Type': 'application/problem+json', ...headers },
  });

export const NetworkFailure: Story = answering(() => null);
export const Unavailable: Story = answering(() => problem(503));
export const ServerError: Story = answering(() => problem(500));
export const TooManyRequests: Story = answering(() => problem(429, { 'Retry-After': '30' }));
export const Empty: Story = answering(() => Response.json({ data: [] }));
