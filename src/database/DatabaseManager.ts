import chalk from 'chalk';
import * as fs from 'fs';
import loki from 'lokijs';
import path from 'path';
import type { Meta } from '@/ai.js';
import config from '@/config/index.js';
import { bindThis } from '@/decorators.js';
import type { FriendDoc } from '@/friend.js';
import { stringifyError } from '@/services/errors.js';
import { CURRENT_SCHEMA_VERSION, migrate } from './migrations.js';
import {
  type ContextDoc,
  ContextRepository,
  FriendRepository,
  type ModuleDataDoc,
  ModuleDataRepository,
  type Repositories,
  type TimerDoc,
  TimerRepository,
} from './repositories.js';

/**
 * データベース管理クラス
 * LokiJSデータベースの初期化と管理を担当
 */
export default class DatabaseManager {
  public db!: loki;
  public meta!: loki.Collection<Meta>;
  public contexts!: loki.Collection<ContextDoc>;
  public timers!: loki.Collection<TimerDoc>;
  public friends!: loki.Collection<FriendDoc>;
  public moduleData!: loki.Collection<ModuleDataDoc>;
  public repositories!: Repositories;
  private log: (message: string) => void;
  private filePath?: string;

  constructor(
    onReady: () => void,
    onError: (err: Error) => void,
    log: (message: string) => void = console.log
  ) {
    this.log = log;

    let memoryDir = '.';
    if (config.bot.memoryDir) {
      memoryDir = config.bot.memoryDir;
    }

    try {
      if (!fs.existsSync(memoryDir)) {
        fs.mkdirSync(memoryDir, { recursive: true });
        this.log(chalk.blue(`Created memory directory: ${memoryDir}`));
      }
    } catch (e: unknown) {
      const error = new Error(
        `Failed to create memory directory: ${e instanceof Error ? e.message : String(e)}`
      );
      this.log(chalk.red(error.message));
      onError(error);
      return; // onErrorコールバックに処理を委譲
    }

    const file =
      process.env.NODE_ENV === 'test'
        ? path.resolve(memoryDir, 'test.memory.json')
        : path.resolve(memoryDir, 'memory.json');
    this.filePath = file;

    this.log(`Loading the memory from ${file}...`);

    this.db = new loki(file, {
      autoload: true,
      autosave: true,
      // 1秒ごとだと memory.json 全体を頻繁に書き出すため 5 秒に延ばす
      autosaveInterval: 5000,
      autoloadCallback: (err) => {
        if (err) {
          this.log(chalk.red(`Failed to load the memory: ${err}`));
          this.attemptRecovery(file, onReady, onError);
        } else {
          this.log(chalk.green('The memory loaded successfully'));
          this.initializeCollections();
          onReady();
        }
      },
    });
  }

  /**
   * データベースのリカバリーを試みる
   */
  @bindThis
  private attemptRecovery(
    file: string,
    onReady: () => void,
    onError: (err: Error) => void
  ) {
    try {
      this.log(chalk.yellow('Attempting to recover database...'));

      const backupFile = `${file}.bak.${Date.now()}`;
      if (fs.existsSync(file)) {
        fs.copyFileSync(file, backupFile);
        this.log(chalk.yellow(`Created backup at: ${backupFile}`));
        fs.unlinkSync(file);
      }

      this.db = new loki(file, {
        autoload: false,
        autosave: true,
        autosaveInterval: 5000,
      });

      this.initializeCollections();
      this.log(chalk.green('Database recovered successfully'));
      onReady();
    } catch (e: unknown) {
      const error = new Error(
        `Failed to recover database: ${e instanceof Error ? e.message : String(e)}`
      );
      this.log(chalk.red(error.message));
      onError(error);
    }
  }

  /**
   * データベースコレクションを初期化
   */
  @bindThis
  private initializeCollections() {
    this.meta = this.getCollection('meta', {});
    this.contexts = this.getCollection('contexts', {
      indices: ['key', 'noteId', 'userId', 'module'],
    });
    this.timers = this.getCollection('timers', {
      indices: ['module', 'insertedAt'],
    });
    this.friends = this.getCollection('friends', {
      indices: ['userId'],
    });
    this.moduleData = this.getCollection('moduleData', {
      indices: ['module'],
    });

    this.repositories = {
      friends: new FriendRepository(this.friends),
      contexts: new ContextRepository(this.contexts),
      timers: new TimerRepository(this.timers),
      moduleData: new ModuleDataRepository(this.moduleData),
    };

    // メタデータが存在することを保証する
    const meta = this.getMeta();

    // スキーマのマイグレーション（重複の掃除など）。必要なときだけ走る。
    try {
      // 不可逆な変換を行う前に、ディスク上の移行前ファイルを退避する。
      // autosave が走ると移行後の内容で上書きされるため、このタイミングでしか
      // 移行前の状態を残せない。バックアップに失敗した場合は移行自体を
      // 行わず起動を続ける(旧スキーマのままでも読み取りは可能なため)。
      const fromVersion = meta.schemaVersion ?? 1;
      if (
        fromVersion < CURRENT_SCHEMA_VERSION &&
        this.filePath != null &&
        fs.existsSync(this.filePath)
      ) {
        const backupPath = `${this.filePath}.v${fromVersion}.bak`;
        try {
          fs.copyFileSync(this.filePath, backupPath);
          this.log(chalk.blue(`Backed up the memory to ${backupPath}`));
        } catch (backupErr) {
          this.log(
            chalk.red(
              `Failed to back up the memory to ${backupPath}; skipping migration: ${String(backupErr)}`
            )
          );
          return;
        }
      }

      const applied = migrate({
        meta,
        collections: {
          contexts: this.contexts,
          friends: this.friends,
          moduleData: this.moduleData,
          timers: this.timers,
        },
        log: this.log,
      });
      if (applied) {
        this.log(
          chalk.blue(`Migrated the memory to schema v${CURRENT_SCHEMA_VERSION}`)
        );
        this.setMeta(meta);
      }
    } catch (err) {
      this.log(chalk.red(`Failed to migrate the memory: ${String(err)}`));
    }

    // 長期間インタラクションがなく関係値もない友達を起動時に掃除する。
    // friends は無期限に増え続ける唯一の大きいコレクションで、
    // memory.json は全量シリアライズのためサイズがそのまま書き込みコストになる。
    try {
      // アクティブなリマインダーがあるユーザーは通知が止まるため削除しない。
      // reminds コレクションは reminder モジュール所有だが、永続化ファイルに
      // 残っていればモジュール起動前でも参照できる(無ければリマインダーも無い)。
      const remindsCollection = this.db.getCollection<{ userId: string }>(
        'reminds'
      );
      const protectedUserIds = new Set(
        (remindsCollection?.find() ?? []).map((remind) => remind.userId)
      );
      const removed = this.repositories.friends.removeInactiveFriends(
        365 * 24 * 60 * 60 * 1000,
        Date.now(),
        protectedUserIds
      );
      if (removed > 0) {
        this.log(chalk.blue(`Removed ${removed} inactive friend(s)`));
      }
    } catch (err) {
      this.log(
        chalk.red(`Failed to clean up inactive friends: ${String(err)}`)
      );
    }
  }

  /**
   * メタデータを取得。なければ作成する。
   */
  @bindThis
  public getMeta(): Meta {
    const rec = this.meta.findOne({});

    if (rec) {
      return rec;
    } else {
      const initial: Meta = {
        lastWakingAt: Date.now(),
      };

      const inserted = this.meta.insertOne(initial);
      if (!inserted) {
        throw new Error('Failed to create initial meta document');
      }
      return inserted;
    }
  }

  /**
   * メタデータを更新
   */
  @bindThis
  public setMeta(meta: Partial<Meta>): void {
    const rec = this.getMeta();
    Object.assign(rec, meta);
    this.meta.update(rec);
  }

  /**
   * コレクションを取得、存在しない場合は作成
   */
  @bindThis
  public getCollection<T extends object = any>(
    name: string,
    opts?: { indices?: (keyof T)[] }
  ): loki.Collection<T> {
    let collection = this.db.getCollection<T>(name);

    if (collection === null) {
      collection = this.db.addCollection<T>(name, opts);
    }

    return collection;
  }

  /**
   * データベースを保存して閉じる。
   * LokiJS は保存開始時に dirty flag を消すため、close だけでは
   * 実行中の autosave を待てない。先に autosave を止めて保存完了を待つ。
   */
  @bindThis
  public async close(): Promise<void> {
    this.db.autosaveDisable();

    const internal = this.db as loki & { throttledSavePending?: boolean };
    while (internal.throttledSavePending) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }

    if (this.db.autosaveDirty()) {
      const saveError = await new Promise<unknown>((resolve) => {
        let settled = false;
        const finish = (err?: unknown) => {
          if (settled) return;
          settled = true;
          resolve(err);
        };

        try {
          this.db.saveDatabase(finish);
        } catch (err) {
          finish(err);
        }
      });
      if (saveError) {
        this.log(
          chalk.red(`Failed to save the memory: ${stringifyError(saveError)}`)
        );
      }
    }

    await new Promise<void>((resolve) => {
      let settled = false;
      const finish = (err?: unknown) => {
        if (settled) return;
        settled = true;
        if (err) {
          this.log(
            chalk.red(`Failed to close the memory: ${stringifyError(err)}`)
          );
        }
        resolve();
      };

      try {
        this.db.close(finish);
      } catch (err) {
        finish(err);
      }
    });
  }
}
