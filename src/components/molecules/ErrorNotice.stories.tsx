import type { Meta, StoryObj } from '@storybook/nextjs-vite';

import { ErrorNotice } from './ErrorNotice';

const retry = () => {};
const LONG =
  '一時的に利用できません。時間をおいて、もう一度お試しください。'.repeat(3) +
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';

const meta = {
  title: 'molecules/ErrorNotice',
  component: ErrorNotice,
  args: {
    variant: 'section',
    message: '通信できませんでした。接続を確かめて、もう一度お試しください。',
  },
} satisfies Meta<typeof ErrorNotice>;

export default meta;
type Story = StoryObj<typeof meta>;

// 番号の有無 × 再試行の有無 を、3つの形それぞれに並べる
const combos = [
  { label: '文だけ', props: {} },
  { label: '番号あり', props: { reference: 'a1b2c3d4' } },
  { label: '再試行あり', props: { onRetry: retry } },
  { label: '番号と再試行あり', props: { reference: 'a1b2c3d4', onRetry: retry } },
];

const grid: Story['render'] = (args) => (
  <div className="grid max-w-xl gap-4">
    {combos.map(({ label, props }) => (
      <div key={label}>
        <p className="mb-1 text-label text-muted-foreground">{label}</p>
        <ErrorNotice {...args} {...props} />
      </div>
    ))}
  </div>
);

export const Action: Story = { args: { variant: 'action' }, render: grid };
export const Section: Story = { args: { variant: 'section' }, render: grid };
export const Page: Story = { args: { variant: 'page' }, render: grid };

export const LongMessageNarrow: Story = {
  args: { variant: 'section', message: LONG, reference: 'a1b2c3d4-'.repeat(6), onRetry: retry },
  render: (args) => (
    <div className="w-60">
      <ErrorNotice {...args} />
    </div>
  ),
};

export const LongMessagePage: Story = {
  args: { variant: 'page', message: LONG, reference: 'a1b2c3d4-'.repeat(6), onRetry: retry },
  render: (args) => (
    <div className="max-w-xl">
      <ErrorNotice {...args} />
    </div>
  ),
};
