import loki from 'lokijs';
import config from '@/config/index.js';
import { bindThis } from '@/decorators.js';
import Message from '@/message.js';
import Module from '@/module.js';
import serifs, { getSerif } from '@/serifs.js';
import { isHttpStatus } from '@/services/errors.js';
import { acct } from '@/utils/acct.js';

const NOTIFY_INTERVAL = 1000 * 60 * 60 * 12;

export default class extends Module {
  public readonly name = 'reminder';

  private reminds!: loki.Collection<{
    userId: string;
    id: string;
    isChat: boolean;
    thing: string | null;
    quoteId: string | null;
    times: number; // 催促した回数(使うのか？)
    createdAt: number;
  }>;

  @bindThis
  public install() {
    this.reminds = this.ai.getCollection('reminds', {
      indices: ['userId', 'id'],
    });

    return {
      mentionHook: this.mentionHook,
      contextHook: this.contextHook,
      timeoutCallback: this.timeoutCallback,
    };
  }

  @bindThis
  private async mentionHook(msg: Message) {
    let text = msg.extractedText.toLowerCase();
    if (
      !text.startsWith('remind') &&
      !text.startsWith('todo') &&
      !text.startsWith('リマインド') &&
      !text.startsWith('やること')
    )
      return false;

    if (
      text.startsWith('reminds') ||
      text.startsWith('todos') ||
      text.startsWith('リマインド一覧') ||
      text.startsWith('やること一覧') ||
      text.startsWith('やることリスト') ||
      text.startsWith('リマインドリスト')
    ) {
      const reminds = this.reminds.find({
        userId: msg.userId,
      });

      const getQuoteLink = (id: string | null) =>
        `[${id}](${config.server.host}/notes/${id})`;

      msg.reply(
        serifs.reminder.reminds +
          '\n' +
          reminds
            .map(
              (remind) =>
                `・${remind.thing ? remind.thing : getQuoteLink(remind.quoteId)}`
            )
            .join('\n')
      );
      return true;
    }

    if (text.match(/^(.+?)\s(.+)/)) {
      text = text.replace(/^(.+?)\s/, '');
    } else {
      text = '';
    }

    const separatorIndex =
      text.indexOf(' ') > -1 ? text.indexOf(' ') : text.indexOf('\n');
    const thing = text.substr(separatorIndex + 1).trim();

    if (
      (thing === '' && msg.quoteId == null) ||
      msg.visibility === 'followers'
    ) {
      msg.reply(serifs.reminder.invalid);
      return {
        reaction: '🆖',
        immediate: true,
      };
    }

    const remind = this.reminds.insertOne({
      id: msg.id,
      userId: msg.userId,
      isChat: msg.isChat,
      thing: thing === '' ? null : thing,
      quoteId: msg.quoteId,
      times: 0,
      createdAt: Date.now(),
    });

    // メンションをsubscribe
    this.subscribeReply(
      remind!.id,
      msg.isChat,
      msg.isChat ? msg.userId : msg.id,
      {
        id: remind!.id,
      }
    );

    if (msg.quoteId) {
      // 引用元をsubscribe
      this.subscribeReply(remind!.id, false, msg.quoteId, {
        id: remind!.id,
      });
    }

    // タイマーセット
    this.setTimeoutWithPersistence(NOTIFY_INTERVAL, {
      id: remind!.id,
    });

    return {
      reaction: '🆗',
      immediate: true,
    };
  }

  @bindThis
  private async contextHook(key: string | null, msg: Message, data: unknown) {
    const { id } = data as { id: string };
    if (msg.text == null) return;

    const remind = this.reminds.findOne({
      id,
    });

    if (remind == null) {
      this.unsubscribeReply(key);
      return;
    }

    const done = msg.includes(['done', 'やった', 'やりました', 'はい']);
    const cancel = msg.includes(['やめる', 'やめた', 'キャンセル']);
    const isOneself = msg.userId === remind.userId;

    if ((done || cancel) && isOneself) {
      this.unsubscribeReply(key);
      this.reminds.remove(remind);
      msg.reply(
        done
          ? getSerif(serifs.reminder.done(msg.friend.name))
          : serifs.reminder.cancel
      );
      return;
    } else if (isOneself === false) {
      msg.reply(serifs.reminder.doneFromInvalidUser);
      return;
    } else {
      if (msg.isChat) this.unsubscribeReply(key);
      return false;
    }
  }

  @bindThis
  private async timeoutCallback(data: unknown) {
    const { id } = data as { id: string };
    const remind = this.reminds.findOne({
      id,
    });
    if (remind == null) return;

    remind.times++;
    this.reminds.update(remind);

    const friend = this.ai.lookupFriend(remind.userId);
    if (friend == null) return; // 処理の流れ上、実際にnullになることは無さそうだけど一応

    let replyTargetId: string;
    if (remind.isChat) {
      this.ai.sendMessage(friend.userId, {
        text: serifs.reminder.notifyWithThing(remind.thing, friend.name),
      });
      replyTargetId = remind.userId;
    } else {
      try {
        const reply = await this.ai.post({
          renoteId:
            remind.thing == null && remind.quoteId ? remind.quoteId : remind.id,
          text:
            acct(friend.doc.user) + ' ' + serifs.reminder.notify(friend.name),
        });
        replyTargetId = reply.id;
      } catch (err: unknown) {
        // renote対象が消されていたらリマインダー解除
        if (isHttpStatus(err, 400)) {
          this.unsubscribeReply(
            remind.isChat
              ? remind.userId
              : remind.thing == null && remind.quoteId
                ? remind.quoteId
                : remind.id
          );
          this.reminds.remove(remind);
          return;
        }
        return;
      }
    }

    this.subscribeReply(remind.id, remind.isChat, replyTargetId, {
      id: remind.id,
    });

    // タイマーセット
    this.setTimeoutWithPersistence(NOTIFY_INTERVAL, {
      id: remind.id,
    });
  }
}
