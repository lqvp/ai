// AiOS bootstrapper

import process from 'node:process';
import chalk from 'chalk';
import got from 'got';
// import pkg from '../package.json' assert { type: 'json' };
import { createRequire } from 'module';
import promiseRetry from 'promise-retry';
import type { User } from '@/misskey/types.js';
import 藍 from './ai.js';
import config, { type Config, initConfig, loadConfig } from './config/index.js';
import { checkMissingConfigKeys } from './config-updater.js';
import { captureSentryException, closeSentry, initSentry } from './sentry.js';
import _log from './utils/log.js';

const require = createRequire(import.meta.url);
const pkg = require('../package.json');

import { createModules } from './modules/registry.js';

console.log('   __    ____  _____  ___ ');
console.log('  /__\\  (_  _)(  _  )/ __)');
console.log(' /(__)\\  _)(_  )(_)( \\__ \\');
console.log('(__)(__)(____)(_____)(___/\n');

function log(msg: string): void {
  _log(`[Boot]: ${msg}`);
}

log(chalk.bold(`Ai v${pkg._v}`));

// 設定はここ（composition root）で一度だけ読み込む。
// モジュールの import 時に config.toml を要求しない。
let appConfig: Config;
try {
  appConfig = initConfig(loadConfig());
} catch (err) {
  log(chalk.red('Failed to load config.toml'));
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
}

initSentry((message) => log(message));

const missingKeys = checkMissingConfigKeys(
  appConfig as unknown as Record<string, unknown>
);
if (missingKeys.length > 0) {
  log(
    chalk.yellow(
      `config.toml に ${missingKeys.length} 個の不足キーがあります（example.config.toml を参照）`
    )
  );
  for (const { key, defaultValue } of missingKeys.slice(0, 20)) {
    log(chalk.gray(`  - ${key} = ${String(defaultValue)}`));
  }
}

let ai: 藍 | undefined;
let stopPromise: Promise<void> | undefined;

process.on('uncaughtException', (err) => {
  try {
    console.error(`Uncaught exception: ${err.message}`);
    console.dir(err, { colors: true, depth: 2 });
  } catch {}

  // ログだけ吐いて握りつぶすとプロセスが壊れた状態で動き続けるため、
  // 終了コードを設定して graceful shutdown を試みる
  captureSentryException(err, { source: 'uncaughtException' });
  process.exitCode = 1;
  exitAfterStop(1);
});

process.on('unhandledRejection', (reason) => {
  try {
    console.error('Unhandled rejection:', reason);
  } catch {}
  captureSentryException(reason, { source: 'unhandledRejection' });
  process.exitCode = 1;
});

const stopAi = (): Promise<void> => {
  stopPromise ??= (ai?.stop() ?? Promise.resolve()).catch((err) => {
    log(`Shutdown error: ${err instanceof Error ? err.message : err}`);
  });
  return stopPromise;
};

const exitAfterStop = (exitCode: number): void => {
  const forceExit = setTimeout(() => {
    log('Shutdown timed out, forcing exit...');
    process.exit(exitCode);
  }, 8_000);
  forceExit.unref?.();

  void (async () => {
    await stopAi();
    await closeSentry().catch(() => {});
  })().finally(() => {
    clearTimeout(forceExit);
    process.exit(exitCode);
  });
};

const shutdown = (signal: string): void => {
  log(`Received ${signal}, shutting down...`);
  exitAfterStop(0);
};

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

promiseRetry(
  (retry) => {
    log(`Account fetching... ${chalk.gray(config.server.host)}`);

    // アカウントをフェッチ
    return got
      .post(`${config.server.apiUrl}/i`, {
        json: {
          i: config.bot.token,
        },
        headers: {
          'User-Agent':
            config.bot.userAgent?.http ||
            'Misskey-Ai-Bot(https://github.com/lqvp/ai)',
        },
      })
      .json<User>()
      .catch(retry);
  },
  {
    retries: 3,
  }
)
  .then((account) => {
    const acct = `@${account.username}`;
    log(chalk.green(`Account fetched successfully: ${chalk.underline(acct)}`));

    log('Starting AiOS...');

    // 藍起動
    ai = new 藍(account, createModules());
  })
  .catch((err) => {
    log(chalk.red('Failed to fetch the account'));
    console.error(err instanceof Error ? err.message : err);
    captureSentryException(err, { source: 'accountFetch' });
    // アカウントが取れないまま起動し続けても何もできないため、
    // Sentry送信だけ待って非ゼロで終了し、コンテナの再起動ポリシーに委ねる。
    void closeSentry().finally(() => process.exit(1));
  });
