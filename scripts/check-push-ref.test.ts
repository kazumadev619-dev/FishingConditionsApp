import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const script = resolve(import.meta.dirname, 'check-push-ref.sh');
// git の pre-push は stdin に「<local ref> <local sha> <remote ref> <remote sha>」を渡す
const push = (remoteRef: string) =>
  execFileSync('sh', [script], {
    input: `refs/heads/x ${'1'.repeat(40)} ${remoteRef} ${'2'.repeat(40)}\n`,
    stdio: 'pipe',
  });

describe('main・develop への直接 push を止める', () => {
  it.each(['refs/heads/main', 'refs/heads/develop'])('%s は拒否する', (ref) => {
    expect(() => push(ref)).toThrow();
  });

  it.each(['refs/heads/feat/#1_x', 'refs/heads/develop-notes', 'refs/tags/main'])(
    '%s は通す',
    (ref) => {
      expect(() => push(ref)).not.toThrow();
    },
  );
});
