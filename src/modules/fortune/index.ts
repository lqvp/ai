import seedrandom from 'seedrandom';
import {
  isFullOrchestratorMode,
  isOrchestratorEnabled,
} from '@/capabilities/mode.js';
import type { ModuleCapability } from '@/capabilities/types.js';
import { bindThis } from '@/decorators.js';
import Message from '@/message.js';
import Module from '@/module.js';
import serifs from '@/serifs.js';
import { todayKey } from '@/services/clock.js';
import { genItem } from '@/vocabulary.js';

export const blessing = [
  '藍吉',
  'ヨタ吉',
  'ゼタ吉',
  'エクサ吉',
  'ペタ吉',
  'テラ吉',
  'ギガ吉',
  'メガ吉',
  'キロ吉',
  'ヘクト吉',
  'デカ吉',
  'デシ吉',
  'センチ吉',
  'ミリ吉',
  'マイクロ吉',
  'ナノ吉',
  'ピコ吉',
  'フェムト吉',
  'アト吉',
  'ゼプト吉',
  'ヨクト吉',
  '超吉',
  '大大吉',
  '大吉',
  '吉',
  '中吉',
  '小吉',
  '凶',
  '大凶',
];

const CANONICAL_FORTUNE_COMMANDS = new Set([
  '占',
  '占い',
  'うらな',
  'うらない',
  '運勢',
  '今日の運勢',
  'おみくじ',
]);

export function isCanonicalFortuneCommand(text: string): boolean {
  const normalized = text.trim().replace(/[！!。.〜ー?？]+$/u, '');
  return CANONICAL_FORTUNE_COMMANDS.has(normalized);
}

export type FortuneResult = {
  omikuji: string;
  luckyItem: string;
  text: string;
  cw: string;
};

export function drawFortune(
  userId: string,
  friendName?: string | null
): FortuneResult {
  const seed = `${todayKey()}@${userId}`;
  const rng = seedrandom(seed);
  const omikuji = blessing[Math.floor(rng() * blessing.length)];
  const luckyItem = genItem(rng);
  return {
    omikuji,
    luckyItem,
    text: `**${omikuji}🎉**\nラッキーアイテム: ${luckyItem}`,
    cw: serifs.fortune.cw(friendName),
  };
}

export default class extends Module {
  public readonly name = 'fortune';

  public getModuleCapabilities(): ModuleCapability[] {
    return [
      {
        name: 'fortune_draw',
        moduleName: this.name,
        description:
          'ユーザーの今日の運勢とラッキーアイテムを決定論的に占います。占い、おみくじ、運勢を求められたときだけ使ってください。',
        examples: ['今日の運勢を占って', 'おみくじ引きたい'],
        parameters: {
          type: 'object',
          properties: {},
          required: [],
        },
        risk: 'read',
        execute: async (_args, ctx) => {
          const result = drawFortune(ctx.msg.userId, ctx.msg.friend.name);
          return {
            status: 'ok',
            summary: `今日の運勢は${result.omikuji}、ラッキーアイテムは${result.luckyItem}です。`,
            data: {
              omikuji: result.omikuji,
              luckyItem: result.luckyItem,
            },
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
    if (
      isOrchestratorEnabled() &&
      !isCanonicalFortuneCommand(msg.extractedText)
    ) {
      return false;
    }
    if (msg.includes(['占', 'うらな', '運勢', 'おみくじ'])) {
      const result = drawFortune(msg.userId, msg.friend.name);
      msg.reply(result.text, {
        cw: result.cw,
      });
      return true;
    } else {
      return false;
    }
  }
}
