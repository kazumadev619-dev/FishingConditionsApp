import type { Meta, StoryObj } from '@storybook/nextjs-vite';
import { spyOn } from 'storybook/test';

import { PortSelectionTab } from './PortSelectionTab';

const meta = {
  title: 'organisms/LocationSearchTabs/PortSelectionTab',
  component: PortSelectionTab,
  parameters: { nextjs: { appDirectory: true } },
  decorators: [
    // メニューの中の幅に合わせる
    (Story) => (
      <div className="w-44">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof PortSelectionTab>;

export default meta;
type Story = StoryObj<typeof meta>;

/** 港の一覧の API が、決まった応答を返す（null は通信が切れたとき） */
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

const problem = (status: number) =>
  new Response(JSON.stringify({ type: 'about:blank', status, instance: '/errors/a1b2c3d4' }), {
    status,
    headers: { 'Content-Type': 'application/problem+json' },
  });

const enoshima = {
  id: 'enoshima',
  name: '江ノ島',
  prefecture_code: '14',
  prefecture_name: '神奈川県',
  port_code: '1',
  latitude: 35.3,
  longitude: 139.48,
};

export const NetworkFailure: Story = answering(() => null);
export const Unavailable: Story = answering(() => problem(503));
export const ServerError: Story = answering(() => problem(500));
export const Unauthorized: Story = answering(() => problem(401));
export const Loaded: Story = answering(() => Response.json({ ports: [enoshima] }));
