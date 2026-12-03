import {
  isFullOrchestratorMode,
  isOrchestratorEnabled,
} from '@/capabilities/mode.js';
import type { ModuleCapability } from '@/capabilities/types.js';
import { bindThis } from '@/decorators.js';
import Message from '@/message.js';
import Module from '@/module.js';
import serifs from '@/serifs.js';

const MAX_TIMER_MS = 86_400_000;

export type TimerParts = {
  seconds?: number;
  minutes?: number;
  hours?: number;
};

export type TimerSpec = {
  ms: number;
  label: string;
  parts: Required<TimerParts>;
};

export function createTimerSpec(parts: TimerParts): TimerSpec | null {
  const seconds = parts.seconds ?? 0;
  const minutes = parts.minutes ?? 0;
  const hours = parts.hours ?? 0;
  if (!Number.isInteger(seconds) || seconds < 0) return null;
  if (!Number.isInteger(minutes) || minutes < 0) return null;
  if (!Number.isInteger(hours) || hours < 0) return null;
  const ms = 1000 * seconds + 1000 * 60 * minutes + 1000 * 60 * 60 * hours;
  if (ms <= 0 || ms > MAX_TIMER_MS) return null;
  const normalized = { seconds, minutes, hours };
  const label = `${hours ? `${hours}時間` : ''}${minutes ? `${minutes}分` : ''}${seconds ? `${seconds}秒` : ''}`;
  return { ms, label, parts: normalized };
}

export function isCanonicalTimerCommand(text: string): boolean {
  return /^(?=.*[0-9])(?:[0-9]+時間)?(?:[0-9]+分)?(?:[0-9]+秒)?$/.test(
    text.trim()
  );
}

export function parseTimerText(text: string): TimerSpec | 'invalid' | null {
  const secondsQuery = text.match(/([0-9]+)秒/);
  const minutesQuery = text.match(/([0-9]+)分/);
  const hoursQuery = text.match(/([0-9]+)時間/);
  if (!(secondsQuery || minutesQuery || hoursQuery)) return null;
  const spec = createTimerSpec({
    seconds: secondsQuery ? parseInt(secondsQuery[1], 10) : 0,
    minutes: minutesQuery ? parseInt(minutesQuery[1], 10) : 0,
    hours: hoursQuery ? parseInt(hoursQuery[1], 10) : 0,
  });
  if (spec == null) return 'invalid';
  return {
    ...spec,
    label: `${hoursQuery ? hoursQuery[0] : ''}${minutesQuery ? minutesQuery[0] : ''}${secondsQuery ? secondsQuery[0] : ''}`,
  };
}

export default class extends Module {
  public readonly name = 'timer';

  public getModuleCapabilities(): ModuleCapability[] {
    return [
      {
        name: 'timer_set',
        moduleName: this.name,
        description:
          '指定時間後に本人へ通知する一回限りのタイマーを設定します。最大24時間です。リマインダやtodoではなく、単発の時間経過通知だけに使ってください。',
        examples: ['10分後に起こして', '1時間30分後に教えて'],
        parameters: {
          type: 'object',
          properties: {
            hours: {
              type: 'integer',
              minimum: 0,
              maximum: 24,
              description: '時間。省略時0',
            },
            minutes: {
              type: 'integer',
              minimum: 0,
              maximum: 1440,
              description: '分。省略時0',
            },
            seconds: {
              type: 'integer',
              minimum: 0,
              maximum: 86400,
              description: '秒。省略時0',
            },
          },
          required: [],
        },
        risk: 'private-write',
        getDedupeKey: (args) => {
          const spec = createTimerSpec({
            hours: typeof args.hours === 'number' ? args.hours : 0,
            minutes: typeof args.minutes === 'number' ? args.minutes : 0,
            seconds: typeof args.seconds === 'number' ? args.seconds : 0,
          });
          return spec ? { durationMs: spec.ms } : args;
        },
        execute: async (args, ctx) => {
          const spec = createTimerSpec({
            hours: typeof args.hours === 'number' ? args.hours : 0,
            minutes: typeof args.minutes === 'number' ? args.minutes : 0,
            seconds: typeof args.seconds === 'number' ? args.seconds : 0,
          });
          if (spec == null) {
            return {
              status: 'error',
              summary:
                'タイマー時間が不正です。1秒以上24時間以内で指定する必要があります。',
            };
          }
          this.scheduleTimer(spec, ctx.msg);
          return {
            status: 'ok',
            summary: `${spec.label}後に通知するタイマーを設定しました。`,
            data: {
              durationMs: spec.ms,
              durationLabel: spec.label,
              target: ctx.msg.isChat ? 'chat' : 'note_reply',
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
      timeoutCallback: this.timeoutCallback,
    };
  }

  private scheduleTimer(spec: TimerSpec, msg: Message): void {
    this.setTimeoutWithPersistence(spec.ms, {
      isChat: msg.isChat,
      msgId: msg.id,
      userId: msg.friend.userId,
      time: spec.label,
      visibility: msg.visibility,
      visibleUserIds: msg.visibleUserIds,
    });
  }

  @bindThis
  private async mentionHook(msg: Message) {
    if (isFullOrchestratorMode()) return false;
    if (
      isOrchestratorEnabled() &&
      !isCanonicalTimerCommand(msg.extractedText)
    ) {
      return false;
    }
    const parsed = parseTimerText(msg.text || '');
    if (parsed == null) return false;

    if (parsed === 'invalid') {
      const secondsQuery = (msg.text || '').match(/([0-9]+)秒/);
      const minutesQuery = (msg.text || '').match(/([0-9]+)分/);
      const hoursQuery = (msg.text || '').match(/([0-9]+)時間/);
      const seconds = secondsQuery ? parseInt(secondsQuery[1], 10) : 0;
      const minutes = minutesQuery ? parseInt(minutesQuery[1], 10) : 0;
      const hours = hoursQuery ? parseInt(hoursQuery[1], 10) : 0;
      const time =
        1000 * seconds + 1000 * 60 * minutes + 1000 * 60 * 60 * hours;
      msg.reply(
        time > MAX_TIMER_MS ? serifs.timer.tooLong : serifs.timer.invalid
      );
      return true;
    }

    msg.reply(serifs.timer.set);
    this.scheduleTimer(parsed, msg);
    return true;
  }

  @bindThis
  private timeoutCallback(data: unknown) {
    const { isChat, msgId, userId, time, visibility, visibleUserIds } =
      data as {
        isChat: boolean;
        msgId: string;
        userId: string;
        time: string;
        visibility?: string;
        visibleUserIds?: string[];
      };
    const friend = this.ai.lookupFriend(userId);
    if (friend == null) return; // 処理の流れ上、実際にnullになることは無さそうだけど一応
    const text = serifs.timer.notify(time, friend.name);
    if (isChat) {
      this.ai.sendMessage(friend.userId, {
        text: text,
      });
    } else {
      this.ai.post({
        replyId: msgId,
        text: text,
        visibility,
        visibleUserIds,
      });
    }
  }
}
