import { describe, expect, it } from 'vitest';
import ReactionConfigModule from '../src/modules/reaction-config/index.js';
import {
  createFakeAi,
  createFakeMessage,
  installModule,
  makeFriendDoc,
} from './module-harness.js';

function setup() {
  const doc = makeFriendDoc('user-1');
  const fake = createFakeAi([doc]);
  const { module, hooks } = installModule(new ReactionConfigModule(), fake.ai);
  const send = async (text: string) => {
    const { asMessage, message, reply } = createFakeMessage(fake.ai, {
      text,
      friendDoc: doc,
    });
    const handled = await hooks.mentionHook!(asMessage);
    return { handled, reply, friend: message.friend };
  };
  return { ...fake, doc, module, send };
}

describe('ReactionConfigModule', () => {
  it('reports auto reactions as enabled by default', async () => {
    const { send } = setup();

    const { handled, reply } = await send('reaction status');

    expect(handled).toBe(true);
    expect(reply).toHaveBeenCalledWith('リアクション機能: 有効');
  });

  it('persists toggles per friend and reflects them in status', async () => {
    const { ai, doc, module, send } = setup();

    const off = await send('Reaction OFF');
    expect(off.handled).toBe(true);
    expect(off.reply).toHaveBeenCalledWith('リアクション機能を無効にしました');
    expect(doc.perModulesData).toEqual({
      'reaction-config': { autoReactionEnabled: false },
    });
    expect(ai.repos.friends.save).toHaveBeenCalledWith(doc);
    expect(module.isReactionEnabled(off.friend)).toBe(false);

    const status = await send('reaction status');
    expect(status.reply).toHaveBeenCalledWith('リアクション機能: 無効');

    const on = await send('reaction オン');
    expect(on.reply).toHaveBeenCalledWith('リアクション機能を有効にしました');
    expect(module.isReactionEnabled(on.friend)).toBe(true);
  });

  it('matches toggle keywords as whole words only', async () => {
    const { doc, send } = setup();

    const { handled, reply } = await send('reaction offline');

    expect(handled).toBe(false);
    expect(reply).not.toHaveBeenCalled();
    expect(doc.perModulesData?.['reaction-config']?.autoReactionEnabled).toBe(
      undefined
    );
  });

  it('ignores mentions that are not about reactions', async () => {
    const { send } = setup();

    await expect(send('status on')).resolves.toMatchObject({
      handled: false,
    });
  });
});
