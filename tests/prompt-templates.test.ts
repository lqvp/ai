import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  PROMPT_TEMPLATE_NAMES,
  PromptTemplateLoader,
} from '../src/modules/aichat/prompt-templates.js';

const dirs: string[] = [];

function makeDir() {
  const dir = mkdtempSync(join(tmpdir(), 'ai-prompt-templates-'));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true });
});

describe('PromptTemplateLoader', () => {
  it('seeds task markdown templates and renders common variables', async () => {
    const dir = makeDir();
    const loader = new PromptTemplateLoader({
      directory: dir,
      aiName: 'ツナ',
      master: 'nya',
    });

    const text = await loader.load('keyword-composition', {
      keywords: '「寿司」',
    });

    for (const name of PROMPT_TEMPLATE_NAMES) {
      expect(readFileSync(join(dir, `${name}.md`), 'utf8')).not.toBe('');
    }
    expect(text).toContain('ツナ');
    expect(text).toContain('「寿司」');
    expect(text).not.toContain('{{aiName}}');
    expect(text).not.toContain('{{keywords}}');
  });

  it('does not re-expand placeholders contained in injected values', async () => {
    const dir = makeDir();
    const loader = new PromptTemplateLoader({
      directory: dir,
      aiName: 'Bot {{master}}',
      master: 'nya',
    });
    writeFileSync(join(dir, 'wander.md'), '{{aiName}} / {{master}}');

    expect(await loader.load('wander')).toBe('Bot {{master}} / nya');
  });

  it('hot-reloads edited markdown files', async () => {
    const dir = makeDir();
    const loader = new PromptTemplateLoader({ directory: dir, aiName: 'ツナ' });
    await loader.load('wander');

    writeFileSync(join(dir, 'wander.md'), 'カスタム巡回指示 {{aiName}}');
    const text = await loader.load('wander');

    expect(text).toBe('カスタム巡回指示 ツナ');
  });

  it('falls back to the default when a template cannot be read', async () => {
    const dir = makeDir();
    const loader = new PromptTemplateLoader({ directory: dir, aiName: 'ツナ' });
    await loader.ensureSeeded();
    writeFileSync(join(dir, 'reaction-followup.md'), 'カスタム追いリプ指示');
    expect(await loader.load('reaction-followup')).toBe('カスタム追いリプ指示');
    rmSync(join(dir, 'reaction-followup.md'));

    const text = await loader.load('reaction-followup');

    expect(text).toContain('リアクションへの追いリプ判定');
    expect(text).not.toContain('カスタム追いリプ指示');
  });
});
