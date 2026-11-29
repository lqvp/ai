import { describe, expect, it } from 'vitest';
import { cmd } from '../src/modules/keyword/mecab.js';

describe('mecab cmd', () => {
  it('kills and rejects a hung child process after the timeout', async () => {
    await expect(
      cmd(
        process.execPath,
        ['-e', 'setInterval(() => {}, 1000)'],
        'input\n',
        50
      )
    ).rejects.toThrow('mecab timed out after 50ms');
  });

  it('rejects after the timeout even when a wrapper leaves stdio open', async () => {
    const startedAt = Date.now();

    await expect(
      cmd('/bin/sh', ['-c', 'sleep 1 & wait'], 'input\n', 50)
    ).rejects.toThrow('mecab timed out after 50ms');
    expect(Date.now() - startedAt).toBeLessThan(500);
  });
});
