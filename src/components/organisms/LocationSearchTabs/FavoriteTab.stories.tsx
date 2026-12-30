import type { Meta, StoryObj } from '@storybook/nextjs-vite';

import { FavoriteTab } from './FavoriteTab';

const meta = {
  title: 'organisms/LocationSearchTabs/FavoriteTab',
  component: FavoriteTab,
  parameters: { nextjs: { appDirectory: true } },
  args: {
    favorites: [],
    isLoading: false,
    hasLoaded: true,
    error: null,
    onRemove: async () => {},
    onRefresh: () => {},
  },
  decorators: [
    // お気に入りの画面（max-w-md）の中の幅に合わせる
    (Story) => (
      <div className="w-[400px]">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof FavoriteTab>;

export default meta;
type Story = StoryObj<typeof meta>;

export const NetworkFailure: Story = {
  args: {
    hasLoaded: false,
    error: {
      message: '通信できませんでした。接続を確かめて、もう一度お試しください。',
      canRetry: true,
      errors: [],
    },
  },
};
export const Unavailable: Story = {
  args: {
    hasLoaded: false,
    error: {
      message: '一時的に利用できません。時間をおいて、もう一度お試しください。',
      canRetry: true,
      reference: 'a1b2c3d4',
      errors: [],
    },
  },
};
export const ServerError: Story = {
  args: {
    hasLoaded: false,
    error: {
      message: 'サーバーで問題が発生しました。',
      canRetry: false,
      reference: 'a1b2c3d4',
      errors: [],
    },
  },
};
export const Unauthorized: Story = {
  args: {
    hasLoaded: false,
    error: { message: 'ログインが必要です。', canRetry: false, errors: [] },
  },
};
export const Empty: Story = {};
export const Loaded: Story = {
  args: {
    favorites: [
      {
        id: 'fav-1',
        locationId: 'enoshima',
        name: '江ノ島',
        latitude: 35.3,
        longitude: 139.48,
        prefecture: '神奈川県',
        region: null,
        createdAt: '2026-01-01T00:00:00.000Z',
      },
    ],
  },
};
export const RemoveFailed: Story = {
  args: {
    ...Loaded.args,
    removeFailures: {
      enoshima: {
        message: '一時的に利用できません。時間をおいて、もう一度お試しください。',
        canRetry: true,
        reference: 'a1b2c3d4',
        errors: [],
      },
    },
  },
};
export const AddPending: Story = {
  args: {
    favorites: [
      {
        id: 'temp-1',
        locationId: 'temp-1',
        name: '東京湾（芝浦）',
        latitude: 35.64,
        longitude: 139.76,
        createdAt: '2026-01-02T00:00:00.000Z',
        isPending: true,
      },
      ...(Loaded.args?.favorites ?? []),
    ],
  },
};
export const RefetchFailed: Story = {
  args: { ...Loaded.args, hasLoaded: true, error: Unavailable.args?.error },
};
export const RefetchFailedEmpty: Story = {
  args: { hasLoaded: true, error: Unavailable.args?.error },
};
