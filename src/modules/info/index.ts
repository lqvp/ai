import os from 'os';
import config from '@/config/index.js';
import { bindThis } from '@/decorators.js';
import type Message from '@/message.js';
import Module from '@/module.js';
import { parseInfoCommand } from './format.js';
import {
  renderInfoError,
  renderMasterInfo,
  renderPublicInfo,
} from './render.js';
import type {
  InfoDatabaseStats,
  InfoModuleStates,
  InfoSnapshot,
} from './types.js';
import {
  getGcStats,
  getVersion,
  initializeVersion,
  setupGCMonitoring,
} from './gc.js';

const DEFAULT_CONFIG = {
  eventLoopMonitoringInterval: 1000,
  enableGCMonitoring: true,
};

let eventLoopDelay = 0;

export default class InfoModule extends Module {
  public readonly name = 'info';
  private startTime = Date.now();
  private eventLoopMeasureInterval: ReturnType<typeof setInterval> | null =
    null;
  private restoreGC: (() => void) | null = null;

  @bindThis
  public install() {
    initializeVersion();
    this.restoreGC = setupGCMonitoring(config.info?.enableGCMonitoring ?? true);
    this.startEventLoopMonitoring();
    return { mentionHook: this.mentionHook };
  }

  @bindThis
  public uninstall() {
    this.stopEventLoopMonitoring();
    this.restoreGC?.();
    this.restoreGC = null;
  }

  protected onDispose(): void {
    this.uninstall();
  }

  private startEventLoopMonitoring() {
    if (this.eventLoopMeasureInterval) return;
    const interval =
      config.info?.eventLoopMonitoringInterval ??
      DEFAULT_CONFIG.eventLoopMonitoringInterval;
    let last = process.hrtime();
    this.eventLoopMeasureInterval = setInterval(() => {
      const start = process.hrtime();
      const diff = process.hrtime(last);
      const diffInMs = diff[0] * 1000 + diff[1] / 1e6;
      eventLoopDelay = Math.max(0, diffInMs - interval);
      last = start;
    }, interval);
  }

  private stopEventLoopMonitoring() {
    if (this.eventLoopMeasureInterval) {
      clearInterval(this.eventLoopMeasureInterval);
      this.eventLoopMeasureInterval = null;
    }
  }

  @bindThis
  private async mentionHook(msg: Message) {
    const command = parseInfoCommand(msg.extractedText);
    if (!command) return false;

    try {
      const isMaster =
        msg.user.username === config.bot.master && msg.user.host === null;
      const snapshot = this.collectSnapshot();
      const body = isMaster
        ? renderMasterInfo(snapshot, command)
        : renderPublicInfo(snapshot);
      if (isMaster && !msg.isChat && msg.channelId) {
        await this.ai.post({
          text: `@${msg.user.username}\n${body}`,
          visibility: 'specified',
          visibleUserIds: [msg.userId],
        });
        msg.reply('詳細な診断情報は指定公開ノートで送信しました。');
      } else {
        msg.reply(
          body,
          isMaster && !msg.isChat
            ? { visibility: 'specified', visibleUserIds: [msg.userId] }
            : undefined
        );
      }
      return { reaction: '💾' };
    } catch (error) {
      console.error(
        'Error in info mentionHook:',
        error instanceof Error ? error.message : String(error)
      );
      msg.reply(renderInfoError());
      return { reaction: '❌' };
    }
  }

  private collectSnapshot(): InfoSnapshot {
    const mem = process.memoryUsage();
    const cpus = os.cpus();
    const [load1 = 0, load5 = 0, load15 = 0] = os.loadavg();
    const gcEnabled =
      (config.info?.enableGCMonitoring ?? DEFAULT_CONFIG.enableGCMonitoring) &&
      typeof global.gc === 'function';

    return {
      botName: config.bot.names?.[0] || this.ai.account.name || '藍',
      version: getVersion(),
      host: config.server.host,
      serverName: config.server.name,
      startedAt: new Date(this.startTime),
      uptimeSeconds: (Date.now() - this.startTime) / 1000,
      nodeVersion: process.version,
      platform: os.platform(),
      arch: os.arch(),
      osRelease: os.release(),
      cpuModel: cpus[0]?.model,
      cpuCount: cpus.length,
      loadAverage: [load1, load5, load15],
      systemMemoryUsed: os.totalmem() - os.freemem(),
      systemMemoryTotal: os.totalmem(),
      eventLoopDelayMs: eventLoopDelay,
      eventLoopIntervalMs:
        config.info?.eventLoopMonitoringInterval ??
        DEFAULT_CONFIG.eventLoopMonitoringInterval,
      memory: {
        rss: mem.rss,
        heapUsed: mem.heapUsed,
        heapTotal: mem.heapTotal,
        external: mem.external,
      },
      database: this.collectDatabaseStats(),
      gc: gcEnabled ? { ...getGcStats() } : undefined,
      modules: this.collectModuleStates(),
    };
  }

  private collectDatabaseStats(): InfoDatabaseStats {
    try {
      return this.ai.getDatabaseStats();
    } catch {
      return { collections: 0, documents: 0, size: 0 };
    }
  }

  private collectModuleStates(): InfoModuleStates {
    const states: InfoModuleStates = {
      active: [],
      disabled: [],
      failed: [],
      notRun: [],
    };

    for (const module of [...this.ai.modules].sort((a, b) =>
      a.name.localeCompare(b.name)
    )) {
      switch (module.getInstallState()) {
        case 'active':
          states.active.push(module.name);
          break;
        case 'disabled':
          states.disabled.push(module.name);
          break;
        case 'failed':
          states.failed.push(module.name);
          break;
        default:
          states.notRun.push(module.name);
          break;
      }
    }

    return states;
  }
}
