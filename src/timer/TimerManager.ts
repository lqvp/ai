import { randomUUID } from 'node:crypto';
import chalk from 'chalk';
import type { TimeoutCallback } from '@/ai.js';
import type DatabaseManager from '@/database/DatabaseManager.js';
import { bindThis } from '@/decorators.js';
import { captureSentryException, startSentrySpan } from '@/sentry.js';
import log from '@/utils/log.js';

/** タイマー登録に必要なモジュール情報 */
type ModuleRef = {
  name: string;
};

/**
 * タイマー管理クラス
 * 永続化されたタイマーの管理と監視を担当
 */
export default class TimerManager {
  private dbManager: DatabaseManager;
  private timeoutCallbacks: { [moduleName: string]: TimeoutCallback };
  private monitoringInterval?: NodeJS.Timeout;

  constructor(
    dbManager: DatabaseManager,
    timeoutCallbacks: { [moduleName: string]: TimeoutCallback }
  ) {
    this.dbManager = dbManager;
    this.timeoutCallbacks = timeoutCallbacks;
  }

  @bindThis
  private log(msg: string) {
    log(`[${chalk.yellow('TimerManager')}]: ${msg}`);
  }

  /**
   * タイマー監視を開始します
   */
  @bindThis
  public startMonitoring() {
    // 初回実行
    this.crawleTimer();

    // 1秒間隔で監視
    this.monitoringInterval = setInterval(this.crawleTimer, 1000);
    this.log('Timer monitoring started');
  }

  /**
   * タイマー監視を停止します
   */
  @bindThis
  public stopMonitoring() {
    if (this.monitoringInterval) {
      clearInterval(this.monitoringInterval);
      this.monitoringInterval = undefined;
      this.log('Timer monitoring stopped');
    }
  }

  /**
   * 指定したミリ秒経過後に、そのモジュールのタイムアウトコールバックを呼び出します。
   * このタイマーは記憶に永続化されるので、途中でプロセスを再起動しても有効です。
   * @param module モジュール名
   * @param delay ミリ秒
   * @param data オプションのデータ
   */
  @bindThis
  public setTimeoutWithPersistence(
    module: ModuleRef,
    delay: number,
    data?: unknown
  ) {
    const id = randomUUID();

    this.dbManager.repositories.timers.insert({
      id,
      module: module.name,
      insertedAt: Date.now(),
      delay,
      data,
    });

    this.log(`Timer persisted: ${module.name} ${id} ${delay}ms`);
  }

  /**
   * タイマーをチェックし、期限切れのタイマーを実行します
   */
  @bindThis
  private crawleTimer() {
    const timers = this.dbManager.repositories.timers;

    for (const timer of timers.due()) {
      this.log(`Timer expired: ${timer.module} ${timer.id}`);
      timers.remove(timer);

      // コールバックが存在する場合のみ実行
      const callback = this.timeoutCallbacks[timer.module];
      if (callback) {
        void startSentrySpan(
          {
            name: `timer ${timer.module}`,
            op: 'bot.timer',
            module: timer.module,
          },
          async () => {
            try {
              await callback(timer.data);
            } catch (err) {
              this.log(
                `Timer callback failed for module ${timer.module}: ${String(err)}`
              );
              captureSentryException(err, {
                source: 'timer.callback',
                module: timer.module,
              });
            }
          }
        );
      } else {
        this.log(`Warning: No timeout callback for module ${timer.module}`);
      }
    }
  }

  /**
   * タイムアウトコールバックを更新します
   */
  @bindThis
  public updateTimeoutCallbacks(timeoutCallbacks: {
    [moduleName: string]: TimeoutCallback;
  }) {
    this.timeoutCallbacks = timeoutCallbacks;
  }
}
