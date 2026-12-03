import {
  isFullOrchestratorMode,
  isOrchestratorEnabled,
} from '@/capabilities/mode.js';
import type { ModuleCapability } from '@/capabilities/types.js';
import { bindThis } from '@/decorators.js';
import Message from '@/message.js';
import Module from '@/module.js';
import serifs from '@/serifs.js';

export type DiceSpec = {
  times: number;
  sides: number;
};

export function parseDiceSpec(text: string): DiceSpec | null {
  const query = text.match(/([0-9]+)[dD]([0-9]+)/);
  if (query == null) return null;
  const times = parseInt(query[1], 10);
  const sides = parseInt(query[2], 10);
  if (times < 1 || times > 10) return null;
  if (sides < 2 || sides > 1000) return null;
  return { times, sides };
}

export function isCanonicalDiceCommand(text: string): boolean {
  return /^[0-9]+[dD][0-9]+\s*(?:を?振って)?[！!。.〜ー]*$/.test(text.trim());
}

export function rollDice(spec: DiceSpec): number[] {
  const results: number[] = [];
  for (let i = 0; i < spec.times; i++) {
    results.push(Math.floor(Math.random() * spec.sides) + 1);
  }
  return results;
}

export default class extends Module {
  public readonly name = 'dice';

  public getModuleCapabilities(): ModuleCapability[] {
    return [
      {
        name: 'dice_roll',
        moduleName: this.name,
        description:
          'nDm形式のダイスを振ります。timesは1〜10、sidesは2〜1000です。サイコロやダイスロールを求められたときだけ使ってください。',
        examples: ['2d6振って', '10面ダイスを3個振って'],
        parameters: {
          type: 'object',
          properties: {
            times: {
              type: 'integer',
              minimum: 1,
              maximum: 10,
              description: '振るダイスの個数',
            },
            sides: {
              type: 'integer',
              minimum: 2,
              maximum: 1000,
              description: 'ダイスの面数',
            },
          },
          required: ['times', 'sides'],
        },
        risk: 'read',
        execute: async (args) => {
          const spec = {
            times: args.times as number,
            sides: args.sides as number,
          };
          const results = rollDice(spec);
          const total = results.reduce((sum, value) => sum + value, 0);
          return {
            status: 'ok',
            summary: `${spec.times}d${spec.sides}の出目は ${results.join(' ')} です。合計は${total}です。`,
            data: { ...spec, results, total },
          };
        },
      },
    ];
  }

  @bindThis
  public install() {
    return {
      mentionHook: this.mentionHook,
    };
  }

  @bindThis
  private async mentionHook(msg: Message) {
    if (isFullOrchestratorMode()) return false;
    if (msg.text == null) return false;
    if (isOrchestratorEnabled() && !isCanonicalDiceCommand(msg.extractedText)) {
      return false;
    }

    const spec = parseDiceSpec(msg.text);
    if (spec == null) return false;

    const results = rollDice(spec);
    msg.reply(serifs.dice.done(results.join(' ')));

    return true;
  }
}
