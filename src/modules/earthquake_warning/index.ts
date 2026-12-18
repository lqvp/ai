import got from 'got';
import type WebSocket from 'ws';
import config from '@/config/index.js';
import { bindThis } from '@/decorators.js';
import Module from '@/module.js';
import {
  appendSourceFooter,
  convertP2PScale,
  generateEarthquakeMessage as formatEarthquakeMessage,
  generateEarthquakeInfoMessage,
  generateP2PQuakeEarthquakeInfoMessage,
  generateTsunamiMessage,
  generateWolfxSpecialEqMessage,
  generateWolfxTsunamiMessage,
  getEarthquakeMagnitude,
  parseJSTDateTime,
  WOLFX_SOURCE_FOOTER,
} from './format.js';
import {
  formatJmaXmlSupplementMessage,
  isJmaXmlSupplementalReport,
  parseJmaXmlFeed,
  parseJmaXmlReport,
  type JmaXmlFeedEntry,
  type JmaXmlReport,
} from './jma_xml.js';
import { ManagedSocket, rawDataToString } from './socket.js';
import type {
  EarthquakeEvent,
  EarthquakeInfoEvent,
  HeartbeatData,
  P2PQuakeEarthquakeData,
  WolfxEarthquakeData,
  WolfxEarthquakeListData,
  WolfxEarthquakeListEntry,
  WolfxSpecialEqData,
  WolfxSpecialEqEvent,
  WolfxTsunamiData,
  WolfxTsunamiEvent,
} from './types.js';
import {
  earthquakeInfoSignature,
  earthquakeMinuteLocationKey,
  extractEarthquakeListEntries,
  shouldReportEarthquake,
  shouldReportEarthquakeInfo,
  shouldReportP2PQuakeEarthquake,
  validateEarthquakeData,
  isReportableWolfxTsunami,
  isTrustedWolfxTsunami,
  validateP2PQuakeEarthquakeData,
  validateTsunamiData,
  validateWolfxSpecialEqData,
  validateWolfxTsunamiData,
  wolfxSpecialEqReportSignature,
  wolfxTsunamiEventKey,
  wolfxTsunamiSignature,
} from './validation.js';
import { stringifyError } from '@/services/errors.js';

type PendingJmaXmlEntry = {
  entry: JmaXmlFeedEntry;
  report: JmaXmlReport;
  firstAttempt: number;
  lastAttempt: number;
};

type EarthquakeWarningData = {
  activeEvents?: Record<string, EarthquakeEvent>;
  lastEarthquakeData?: Record<string, WolfxEarthquakeData>;
  processedTsunamiIds?: Record<string, number>;
  processedEarthquakeIds?: Record<string, number>;
  detailedEarthquakeKeys?: Record<string, number>;
  earthquakeInfoEvents?: Record<string, EarthquakeInfoEvent>;
  wolfxTsunamiEvents?: Record<string, WolfxTsunamiEvent>;
  wolfxSpecialEqEvents?: Record<string, WolfxSpecialEqEvent>;
  detailedEarthquakePosts?: Record<string, string>;
  processedJmaXmlIds?: Record<string, number>;
  pendingJmaXmlEntries?: Record<string, PendingJmaXmlEntry>;
};

const STALE_NEW_EVENT_MS = 10 * 60 * 1000;
const TERMINAL_EVENT_TTL_MS = 60 * 60 * 1000;
const ACTIVE_EVENT_TTL_MS = 2 * 60 * 60 * 1000;
const EARTHQUAKE_INFO_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export default class extends Module<EarthquakeWarningData> {
  public readonly name = 'earthquake_warning';

  private readonly WOLFX_WEBSOCKET_URL =
    config.earthquakeWarning?.wolfxWebSocketUrl ??
    'wss://ws-api.wolfx.jp/jma_eew';
  private readonly WOLFX_EARTHQUAKE_INFO_WEBSOCKET_URL =
    config.earthquakeWarning?.wolfxEarthquakeInfoWebSocketUrl ??
    'wss://ws-api.wolfx.jp/jma_eqlist';
  private readonly WOLFX_EARTHQUAKE_INFO_SNAPSHOT_URL =
    config.earthquakeWarning?.wolfxEarthquakeInfoSnapshotUrl ??
    'https://api.wolfx.jp/jma_eqlist.json';
  private readonly WOLFX_TSUNAMI_WEBSOCKET_URL =
    config.earthquakeWarning?.wolfxTsunamiWebSocketUrl ??
    'wss://ws-api.wolfx.jp/jma_tsunami';
  private readonly WOLFX_SPECIAL_EQ_WEBSOCKET_URL =
    config.earthquakeWarning?.wolfxSpecialEqWebSocketUrl ??
    'wss://ws-api.wolfx.jp/jma_special_eq';
  private readonly WOLFX_SPECIAL_EQ_SNAPSHOT_URL =
    config.earthquakeWarning?.wolfxSpecialEqSnapshotUrl ??
    'https://api.wolfx.jp/jma_special_eq.json';
  private readonly JMA_XML_FEED_URL =
    config.earthquakeWarning?.jmaXmlFeedUrl ??
    'https://www.data.jma.go.jp/developer/xml/feed/eqvol.xml';
  private readonly P2P_WEBSOCKET_URL =
    config.earthquakeWarning?.p2pWebSocketUrl ?? 'wss://api.p2pquake.net/v2/ws';

  private wolfx: ManagedSocket | null = null;
  private wolfxEarthquakeInfo: ManagedSocket | null = null;
  private wolfxTsunami: ManagedSocket | null = null;
  private wolfxSpecialEq: ManagedSocket | null = null;
  private p2p: ManagedSocket | null = null;
  private lastHeartbeat = 0;
  private lastEarthquakeInfoHeartbeat = 0;
  private lastWolfxTsunamiHeartbeat = 0;
  private lastWolfxSpecialEqHeartbeat = 0;
  private wolfxTsunamiStartedAt = 0;
  private wolfxTsunamiTrustedUntil = 0;
  private activeEvents: Map<string, EarthquakeEvent> = new Map();
  private pendingEventProcessing = new Map<string, Promise<void>>();
  private lastEarthquakeData: Map<string, WolfxEarthquakeData> = new Map();
  private processedTsunamiIds: Map<string, number> = new Map();
  private processedEarthquakeIds: Map<string, number> = new Map();
  private detailedEarthquakeKeys: Map<string, number> = new Map();
  private detailedEarthquakePosts: Map<string, string> = new Map();
  private processedJmaXmlIds: Map<string, number> = new Map();
  private failedJmaXmlIds: Map<string, number> = new Map();
  private pendingJmaXmlEntries: Map<string, PendingJmaXmlEntry> = new Map();
  private jmaXmlProcessing: Promise<void> = Promise.resolve();
  private jmaXmlFeedEtag: string | null = null;
  private jmaXmlFeedLastModified: string | null = null;
  private jmaXmlFeedBody: string | null = null;
  private earthquakeInfoEvents: Map<string, EarthquakeInfoEvent> = new Map();
  private wolfxTsunamiEvents: Map<string, WolfxTsunamiEvent> = new Map();
  private wolfxTsunamiSkipLogSignatures: Map<string, string> = new Map();
  private wolfxTsunamiProcessing: Promise<void> = Promise.resolve();
  private wolfxSpecialEqEvents: Map<string, WolfxSpecialEqEvent> = new Map();
  private wolfxSpecialEqProcessing: Promise<void> = Promise.resolve();
  private hasWolfxSpecialEqBaseline = false;
  private earthquakeInfoBaselinePromise: Promise<boolean> | null = null;
  private earthquakeInfoProcessing: Promise<void> = Promise.resolve();
  private moduleDisposed = false;
  private hasEarthquakeInfoBaseline = false;
  private stateLoaded = false;

  @bindThis
  public install() {
    if (!config.earthquakeWarning?.enabled) {
      this.log('地震警報モジュールは無効になっています。');
      return false;
    }
    this.log('地震警報モジュールを初期化しています...');
    this.loadPersistedState();
    this.connectWolfx();

    if (config.earthquakeWarning?.earthquakeInfoEnabled ?? true) {
      this.earthquakeInfoBaselinePromise =
        this.initializeEarthquakeInfoBaseline();
      this.connectWolfxEarthquakeInfo();
    }

    if (config.earthquakeWarning?.wolfxTsunamiEnabled ?? true) {
      this.connectWolfxTsunami();
    }
    if (config.earthquakeWarning?.wolfxSpecialEqEnabled ?? true) {
      this.initializeWolfxSpecialEqBaseline().finally(() => {
        if (!this.moduleDisposed) this.connectWolfxSpecialEq();
      });
    }

    this.connectP2P();

    if (config.earthquakeWarning?.jmaXmlEnabled ?? true) {
      this.initializeJmaXmlBaseline().finally(() => {
        this.every(
          config.earthquakeWarning?.jmaXmlPollIntervalMs ?? 60_000,
          () =>
            this.pollJmaXml().catch((error) =>
              this.log(`気象庁XML pollingエラー: ${stringifyError(error)}`)
            )
        );
      });
    }

    this.every(10 * 60 * 1000, () => this.cleanupState(), {
      immediate: true,
    });
    return {};
  }

  private loadPersistedState(): void {
    if (this.stateLoaded) return;
    this.stateLoaded = true;

    const data = this.getData();
    this.activeEvents = new Map(Object.entries(data.activeEvents ?? {}));
    this.lastEarthquakeData = new Map(
      Object.entries(data.lastEarthquakeData ?? {})
    );
    this.processedTsunamiIds = new Map(
      Object.entries(data.processedTsunamiIds ?? {})
    );
    this.processedEarthquakeIds = new Map(
      Object.entries(data.processedEarthquakeIds ?? {})
    );
    this.detailedEarthquakeKeys = new Map(
      Object.entries(data.detailedEarthquakeKeys ?? {})
    );
    this.earthquakeInfoEvents = new Map(
      Object.entries(data.earthquakeInfoEvents ?? {})
    );
    this.wolfxTsunamiEvents = new Map(
      Object.entries(data.wolfxTsunamiEvents ?? {})
    );
    this.wolfxSpecialEqEvents = new Map(
      Object.entries(data.wolfxSpecialEqEvents ?? {})
    );
    this.detailedEarthquakePosts = new Map(
      Object.entries(data.detailedEarthquakePosts ?? {})
    );
    this.processedJmaXmlIds = new Map(
      Object.entries(data.processedJmaXmlIds ?? {})
    );
    this.pendingJmaXmlEntries = new Map(
      Object.entries(data.pendingJmaXmlEntries ?? {})
    );
  }

  private persistState(): void {
    this.setData({
      ...this.getData(),
      activeEvents: Object.fromEntries(this.activeEvents),
      lastEarthquakeData: Object.fromEntries(this.lastEarthquakeData),
      processedTsunamiIds: Object.fromEntries(this.processedTsunamiIds),
      processedEarthquakeIds: Object.fromEntries(this.processedEarthquakeIds),
      detailedEarthquakeKeys: Object.fromEntries(this.detailedEarthquakeKeys),
      earthquakeInfoEvents: Object.fromEntries(this.earthquakeInfoEvents),
      wolfxTsunamiEvents: Object.fromEntries(this.wolfxTsunamiEvents),
      wolfxSpecialEqEvents: Object.fromEntries(this.wolfxSpecialEqEvents),
      detailedEarthquakePosts: Object.fromEntries(this.detailedEarthquakePosts),
      processedJmaXmlIds: Object.fromEntries(this.processedJmaXmlIds),
      pendingJmaXmlEntries: Object.fromEntries(this.pendingJmaXmlEntries),
    });
  }

  private get reportThreshold() {
    return {
      minIntensity: config.earthquakeWarning?.minIntensityThreshold ?? 3,
      minMagnitudeForWeak: config.earthquakeWarning?.minMagnitudeForWeak ?? 4.0,
    };
  }

  private get socketOptions() {
    return {
      log: (message: string) => this.log(message),
      userAgent: config.bot.userAgent?.websocket,
      maxReconnectAttempts:
        config.earthquakeWarning?.websocketReconnectMaxAttempts ?? 10,
      reconnectDelay: config.earthquakeWarning?.websocketReconnectDelay ?? 5000,
      maxReconnectDelay: config.earthquakeWarning?.maxReconnectDelay ?? 300000,
    };
  }

  private get httpHeaders() {
    return {
      'User-Agent':
        config.bot.userAgent?.http ||
        'Misskey-Ai-Bot(https://github.com/lqvp/ai)',
    };
  }

  private async fetchJmaXmlFeed(): Promise<string | null> {
    const headers: Record<string, string> = { ...this.httpHeaders };
    if (this.jmaXmlFeedEtag) headers['If-None-Match'] = this.jmaXmlFeedEtag;
    if (this.jmaXmlFeedLastModified) {
      headers['If-Modified-Since'] = this.jmaXmlFeedLastModified;
    }

    const response = await got(this.JMA_XML_FEED_URL, {
      timeout: { request: 10_000 },
      headers,
      throwHttpErrors: false,
    });
    if (response.statusCode === 304) return this.jmaXmlFeedBody;
    if (response.statusCode >= 400) {
      throw new Error(`HTTP ${response.statusCode}`);
    }

    const etag = response.headers.etag;
    const lastModified = response.headers['last-modified'];
    if (typeof etag === 'string') this.jmaXmlFeedEtag = etag;
    if (typeof lastModified === 'string') {
      this.jmaXmlFeedLastModified = lastModified;
    }
    this.jmaXmlFeedBody = response.body;
    return response.body;
  }

  @bindThis
  private connectWolfx(): void {
    const heartbeatTimeoutMs =
      config.earthquakeWarning?.heartbeatTimeoutMs ?? 120_000;
    const heartbeatIntervalMs =
      config.earthquakeWarning?.heartbeatIntervalMs ?? 60_000;

    this.lastHeartbeat = Date.now();
    this.wolfx = new ManagedSocket({
      ...this.socketOptions,
      url: this.WOLFX_WEBSOCKET_URL,
      label: 'Wolfx',
      onOpen: () => this.onWolfxOpen(),
      onMessage: (data) => this.onWolfxMessage(data),
      onError: (error) => this.onWolfxError(error),
      onClose: (code, reason) => this.onWolfxClose(code, reason),
      heartbeat: {
        intervalMs: heartbeatIntervalMs,
        timeoutMs: heartbeatTimeoutMs,
        isAlive: () => Date.now() - this.lastHeartbeat <= heartbeatTimeoutMs,
        onTimeout: () => this.wolfx?.reconnectNow(),
      },
    });
    this.wolfx.connect();
  }

  @bindThis
  private connectWolfxEarthquakeInfo(): void {
    const heartbeatTimeoutMs =
      config.earthquakeWarning?.heartbeatTimeoutMs ?? 120_000;
    const heartbeatIntervalMs =
      config.earthquakeWarning?.heartbeatIntervalMs ?? 60_000;

    this.lastEarthquakeInfoHeartbeat = Date.now();
    this.wolfxEarthquakeInfo = new ManagedSocket({
      ...this.socketOptions,
      url: this.WOLFX_EARTHQUAKE_INFO_WEBSOCKET_URL,
      label: 'WolfxEqList',
      onOpen: () => this.log('Wolfx地震情報WebSocket接続が確立されました'),
      onMessage: (data) => this.onEarthquakeInfoMessage(data),
      onError: (error) =>
        this.log(`Wolfx地震情報WebSocketエラー: ${error.message}`),
      onClose: (code, reason) =>
        this.log(
          `Wolfx地震情報WebSocket接続が閉じられました: ${code} ${reason}`
        ),
      heartbeat: {
        intervalMs: heartbeatIntervalMs,
        timeoutMs: heartbeatTimeoutMs,
        isAlive: () =>
          Date.now() - this.lastEarthquakeInfoHeartbeat <= heartbeatTimeoutMs,
        onTimeout: () => this.wolfxEarthquakeInfo?.reconnectNow(),
      },
    });
    this.wolfxEarthquakeInfo.connect();
  }

  @bindThis
  private connectWolfxTsunami(): void {
    const heartbeatTimeoutMs =
      config.earthquakeWarning?.heartbeatTimeoutMs ?? 120_000;
    const heartbeatIntervalMs =
      config.earthquakeWarning?.heartbeatIntervalMs ?? 60_000;

    this.lastWolfxTsunamiHeartbeat = Date.now();
    this.wolfxTsunamiStartedAt = Date.now();
    this.wolfxTsunami = new ManagedSocket({
      ...this.socketOptions,
      url: this.WOLFX_TSUNAMI_WEBSOCKET_URL,
      label: 'WolfxTsunami',
      onOpen: () => this.log('Wolfx津波WebSocket接続が確立されました'),
      onMessage: (data) => this.onWolfxTsunamiMessage(data),
      onError: (error) =>
        this.log(`Wolfx津波WebSocketエラー: ${error.message}`),
      onClose: (code, reason) =>
        this.log(`Wolfx津波WebSocket接続が閉じられました: ${code} ${reason}`),
      heartbeat: {
        intervalMs: heartbeatIntervalMs,
        timeoutMs: heartbeatTimeoutMs,
        isAlive: () =>
          Date.now() - this.lastWolfxTsunamiHeartbeat <= heartbeatTimeoutMs,
        onTimeout: () => this.wolfxTsunami?.reconnectNow(),
      },
    });
    this.wolfxTsunami.connect();
  }

  @bindThis
  private connectWolfxSpecialEq(): void {
    const heartbeatTimeoutMs =
      config.earthquakeWarning?.heartbeatTimeoutMs ?? 120_000;
    const heartbeatIntervalMs =
      config.earthquakeWarning?.heartbeatIntervalMs ?? 60_000;
    this.lastWolfxSpecialEqHeartbeat = Date.now();
    this.wolfxSpecialEq = new ManagedSocket({
      ...this.socketOptions,
      url: this.WOLFX_SPECIAL_EQ_WEBSOCKET_URL,
      label: 'WolfxSpecialEq',
      onOpen: () => this.log('Wolfx特別地震情報WebSocket接続が確立されました'),
      onMessage: (data) => this.onWolfxSpecialEqMessage(data),
      onError: (error) =>
        this.log(`Wolfx特別地震情報WebSocketエラー: ${error.message}`),
      onClose: (code, reason) =>
        this.log(
          `Wolfx特別地震情報WebSocket接続が閉じられました: ${code} ${reason}`
        ),
      heartbeat: {
        intervalMs: heartbeatIntervalMs,
        timeoutMs: heartbeatTimeoutMs,
        isAlive: () =>
          Date.now() - this.lastWolfxSpecialEqHeartbeat <= heartbeatTimeoutMs,
        onTimeout: () => this.wolfxSpecialEq?.reconnectNow(),
      },
    });
    this.wolfxSpecialEq.connect();
  }

  @bindThis
  private connectP2P(): void {
    this.p2p = new ManagedSocket({
      ...this.socketOptions,
      url: this.P2P_WEBSOCKET_URL,
      label: 'P2PQuake',
      onOpen: () => this.onP2POpen(),
      onMessage: (data) => this.onP2PMessage(data),
      onError: (error) => this.onP2PError(error),
      onClose: (code, reason) => this.onP2PClose(code, reason),
    });
    this.p2p.connect();
  }

  @bindThis
  private onWolfxOpen(): void {
    this.log('WebSocket接続が確立されました');
  }

  private isHeartbeat(data: unknown): data is HeartbeatData {
    return (
      !!data &&
      typeof data === 'object' &&
      'type' in data &&
      data.type === 'heartbeat'
    );
  }

  @bindThis
  private onWolfxMessage(data: WebSocket.RawData): void {
    try {
      let message: { type?: string };
      try {
        message = JSON.parse(rawDataToString(data));
      } catch (parseError) {
        this.log(
          `JSON解析エラー: ${stringifyError(parseError)}、受信データ: ${rawDataToString(data).slice(0, 100)}`
        );
        return;
      }

      if (this.isHeartbeat(message)) {
        this.lastHeartbeat = Date.now();
        this.wolfx?.send('ping');
        return;
      }

      if (message.type === 'pong') {
        this.lastHeartbeat = Date.now();
        return;
      }

      if (message.type === 'jma_eew') {
        this.handleEarthquakeData(message).catch((error) => {
          this.log(`地震データ処理エラー: ${stringifyError(error)}`);
        });
      }
    } catch (error) {
      this.log(`メッセージ処理エラー: ${stringifyError(error)}`);
    }
  }

  @bindThis
  private onEarthquakeInfoMessage(data: WebSocket.RawData): void {
    try {
      const message = JSON.parse(rawDataToString(data)) as { type?: string };

      if (this.isHeartbeat(message)) {
        this.lastEarthquakeInfoHeartbeat = Date.now();
        this.wolfxEarthquakeInfo?.send('ping');
        return;
      }

      if (message.type === 'pong') {
        this.lastEarthquakeInfoHeartbeat = Date.now();
        return;
      }

      if (message.type !== 'jma_eqlist') return;

      this.handleEarthquakeInfoData(message as WolfxEarthquakeListData).catch(
        (error) => {
          this.log(`地震情報処理エラー: ${stringifyError(error)}`);
        }
      );
    } catch (error) {
      this.log(`Wolfx地震情報メッセージ処理エラー: ${stringifyError(error)}`);
    }
  }

  @bindThis
  private onWolfxError(error: Error): void {
    if (error.message.includes('ECONNREFUSED')) {
      this.log(`接続が拒否されました: ${error.message}`);
    } else if (error.message.includes('ETIMEDOUT')) {
      this.log(`接続がタイムアウトしました: ${error.message}`);
    } else if (error.message.includes('ENOTFOUND')) {
      this.log(`ホストが見つかりません: ${error.message}`);
    } else {
      this.log(`WebSocketエラー: ${error.message}`);
    }
  }

  @bindThis
  private onWolfxClose(code: number, reason: string): void {
    this.log(`WebSocket接続が閉じられました: ${code} ${reason}`);
  }

  @bindThis
  private onWolfxTsunamiMessage(data: WebSocket.RawData): void {
    try {
      const message = JSON.parse(rawDataToString(data)) as unknown;

      if (this.isHeartbeat(message)) {
        this.lastWolfxTsunamiHeartbeat = Date.now();
        this.wolfxTsunami?.send('ping');
        return;
      }

      if (
        message &&
        typeof message === 'object' &&
        'type' in message &&
        message.type === 'pong'
      ) {
        this.lastWolfxTsunamiHeartbeat = Date.now();
        return;
      }

      if (
        !message ||
        typeof message !== 'object' ||
        !('type' in message) ||
        message.type !== 'jma_tsunami'
      ) {
        return;
      }

      this.handleWolfxTsunamiData(message).catch((error) => {
        this.log(`Wolfx津波情報処理エラー: ${stringifyError(error)}`);
      });
    } catch (error) {
      this.log(`Wolfx津波メッセージ処理エラー: ${stringifyError(error)}`);
    }
  }

  private handleWolfxTsunamiData(data: unknown): Promise<void> {
    const run = this.wolfxTsunamiProcessing.then(() =>
      this.processWolfxTsunamiData(data)
    );
    this.wolfxTsunamiProcessing = run.catch(() => {
      // 各処理内でログ済みのため無視する
    });
    return run;
  }

  private findTsunamiReplyTarget(data: WolfxTsunamiData): string | undefined {
    for (const eventId of data.report?.eventIds ?? []) {
      const event = this.activeEvents.get(eventId);
      if (event) return event.latestPostId || event.initialPostId;
    }
    return undefined;
  }

  private async processWolfxTsunamiData(data: unknown): Promise<void> {
    if (!validateWolfxTsunamiData(data)) {
      this.log('無効なWolfx津波データを受信しました。処理をスキップします。');
      return;
    }

    if (data.trusted && data.validUntil) {
      const trustedUntil = Date.parse(data.validUntil);
      if (Number.isFinite(trustedUntil)) {
        this.wolfxTsunamiTrustedUntil = Math.max(
          this.wolfxTsunamiTrustedUntil,
          trustedUntil
        );
      }
    }

    const key = wolfxTsunamiEventKey(data);
    const signature = wolfxTsunamiSignature(data);
    const existing = this.wolfxTsunamiEvents.get(key);
    if (existing?.signature === signature) return;

    const isCancellation =
      data.report?.status === 'cancelled' && Boolean(existing?.latestPostId);
    if (!isCancellation) {
      let skipMessage: string | undefined;
      if (!isReportableWolfxTsunami(data)) {
        skipMessage = `投稿対象外の津波状態をスキップしました: ${data.status}`;
      } else if (!isTrustedWolfxTsunami(data)) {
        skipMessage = `信頼期限切れ/未確認の津波情報をスキップしました: ${data.status}`;
      }

      if (skipMessage) {
        const skipSignature = `${signature}:${skipMessage}`;
        if (this.wolfxTsunamiSkipLogSignatures.get(key) !== skipSignature) {
          this.log(skipMessage);
          this.wolfxTsunamiSkipLogSignatures.set(key, skipSignature);
        }
        return;
      }
    }

    const replyId =
      existing?.latestPostId ||
      existing?.initialPostId ||
      this.findTsunamiReplyTarget(data);
    const text = isCancellation
      ? appendSourceFooter(
          'さきほどの津波情報は取り消されました。最新の公式情報を確認してください。',
          WOLFX_SOURCE_FOOTER
        )
      : generateWolfxTsunamiMessage(data);

    try {
      const post = await this.ai.post({ text, replyId });
      this.wolfxTsunamiSkipLogSignatures.delete(key);
      this.wolfxTsunamiEvents.set(key, {
        key,
        signature,
        initialPostId: existing?.initialPostId ?? post.id,
        latestPostId: post.id,
        lastUpdate: Date.now(),
        status: data.status,
      });
      this.persistState();
      this.log(
        `Wolfx津波情報を送信しました: ${data.report?.title ?? data.status}`
      );
    } catch (error) {
      this.log(`Wolfx津波情報送信エラー: ${stringifyError(error)}`);
    }
  }

  private async initializeWolfxSpecialEqBaseline(): Promise<void> {
    try {
      const payload = await got(this.WOLFX_SPECIAL_EQ_SNAPSHOT_URL, {
        timeout: { request: 10_000 },
        headers: this.httpHeaders,
      }).json<WolfxSpecialEqData>();
      for (const report of payload.reports ?? []) {
        if (!report.product) continue;
        const existing = this.wolfxSpecialEqEvents.get(report.product);
        this.wolfxSpecialEqEvents.set(report.product, {
          product: report.product,
          signature: wolfxSpecialEqReportSignature(
            report,
            typeof report.appendix === 'number'
              ? payload.appendices?.[report.appendix]
              : undefined
          ),
          initialPostId: existing?.initialPostId,
          latestPostId: existing?.latestPostId,
          lastUpdate: existing?.lastUpdate ?? Date.now(),
        });
      }
      this.hasWolfxSpecialEqBaseline = true;
      this.persistState();
    } catch (error) {
      this.log(
        `Wolfx特別地震情報の初期状態取得に失敗しました: ${stringifyError(error)}`
      );
    }
  }

  @bindThis
  private onWolfxSpecialEqMessage(data: WebSocket.RawData): void {
    try {
      const message = JSON.parse(rawDataToString(data)) as unknown;
      if (this.isHeartbeat(message)) {
        this.lastWolfxSpecialEqHeartbeat = Date.now();
        this.wolfxSpecialEq?.send('ping');
        return;
      }
      if (
        message &&
        typeof message === 'object' &&
        'type' in message &&
        message.type === 'pong'
      ) {
        this.lastWolfxSpecialEqHeartbeat = Date.now();
        return;
      }
      if (
        !message ||
        typeof message !== 'object' ||
        !('type' in message) ||
        message.type !== 'jma_special_eq'
      ) {
        return;
      }
      const run = this.wolfxSpecialEqProcessing.then(() =>
        this.processWolfxSpecialEqData(message)
      );
      this.wolfxSpecialEqProcessing = run.catch(() => {});
      run.catch((error) =>
        this.log(`Wolfx特別地震情報処理エラー: ${stringifyError(error)}`)
      );
    } catch (error) {
      this.log(
        `Wolfx特別地震情報メッセージ処理エラー: ${stringifyError(error)}`
      );
    }
  }

  private async processWolfxSpecialEqData(data: unknown): Promise<void> {
    if (!validateWolfxSpecialEqData(data)) return;
    const payload = data as WolfxSpecialEqData;
    if (!this.hasWolfxSpecialEqBaseline) {
      for (const report of payload.reports ?? []) {
        if (!report.product) continue;
        this.wolfxSpecialEqEvents.set(report.product, {
          product: report.product,
          signature: wolfxSpecialEqReportSignature(
            report,
            typeof report.appendix === 'number'
              ? payload.appendices?.[report.appendix]
              : undefined
          ),
          lastUpdate: Date.now(),
        });
      }
      this.hasWolfxSpecialEqBaseline = true;
      this.persistState();
      return;
    }

    for (const report of payload.reports ?? []) {
      if (!report.product) continue;
      const appendix =
        typeof report.appendix === 'number'
          ? payload.appendices?.[report.appendix]
          : undefined;
      const signature = wolfxSpecialEqReportSignature(report, appendix);
      const existing = this.wolfxSpecialEqEvents.get(report.product);
      if (existing?.signature === signature) continue;

      try {
        const post = await this.ai.post({
          text: generateWolfxSpecialEqMessage(report, appendix),
          replyId: existing?.latestPostId || existing?.initialPostId,
        });
        this.wolfxSpecialEqEvents.set(report.product, {
          product: report.product,
          signature,
          initialPostId: existing?.initialPostId ?? post.id,
          latestPostId: post.id,
          lastUpdate: Date.now(),
        });
        this.persistState();
        this.log(
          `Wolfx特別地震情報を送信しました: ${report.title ?? report.product}`
        );
      } catch (error) {
        this.log(`Wolfx特別地震情報送信エラー: ${stringifyError(error)}`);
      }
    }
  }

  /** Wolfx津波が使えない間だけP2P津波へ落とす。復旧直後の重複よりも警報欠落を優先する。 */
  private shouldUseP2PTsunamiFallback(now = Date.now()): boolean {
    if (!(config.earthquakeWarning?.wolfxTsunamiEnabled ?? true)) return true;
    if (now - this.wolfxTsunamiStartedAt < 10_000) return false;

    const heartbeatTimeoutMs =
      config.earthquakeWarning?.heartbeatTimeoutMs ?? 120_000;
    const wolfxAlive =
      this.wolfxTsunami?.isOpen() &&
      now - this.lastWolfxTsunamiHeartbeat <= heartbeatTimeoutMs &&
      now < this.wolfxTsunamiTrustedUntil;
    return !wolfxAlive;
  }

  @bindThis
  private onP2POpen(): void {
    this.log('P2PQuake WebSocket接続が確立されました');
  }

  @bindThis
  private onP2PMessage(data: WebSocket.RawData): void {
    try {
      const parsed = JSON.parse(rawDataToString(data)) as unknown;

      if (!parsed || typeof parsed !== 'object') {
        return;
      }

      if (!('code' in parsed)) return;

      if (parsed.code === 552 && this.shouldUseP2PTsunamiFallback()) {
        this.handleTsunamiData(parsed).catch((error) => {
          this.log(`津波情報処理エラー: ${stringifyError(error)}`);
        });
      } else if (parsed.code === 551) {
        this.handleP2PQuakeEarthquakeData(parsed).catch((error) => {
          this.log(`確定地震情報処理エラー: ${stringifyError(error)}`);
        });
      }
    } catch (error) {
      this.log(`P2PQuakeメッセージ処理エラー: ${stringifyError(error)}`);
    }
  }

  @bindThis
  private onP2PError(error: Error): void {
    this.log(`P2PQuake WebSocketエラー: ${error.message}`);
  }

  @bindThis
  private onP2PClose(code: number, reason: string): void {
    this.log(`P2PQuake WebSocket接続が閉じられました: ${code} ${reason}`);
  }

  protected onDispose(): void {
    this.moduleDisposed = true;
    this.wolfx?.close();
    this.wolfxEarthquakeInfo?.close();
    this.wolfxTsunami?.close();
    this.wolfxSpecialEq?.close();
    this.p2p?.close();
    this.wolfx = null;
    this.wolfxEarthquakeInfo = null;
    this.wolfxTsunami = null;
    this.wolfxSpecialEq = null;
    this.p2p = null;
    this.pendingEventProcessing.clear();
  }

  @bindThis
  private async handleTsunamiData(data: unknown): Promise<void> {
    if (!validateTsunamiData(data)) {
      this.log('無効な津波データを受信しました。処理をスキップします。');
      return;
    }

    if (this.processedTsunamiIds.has(data.id)) {
      return;
    }

    this.processedTsunamiIds.set(data.id, Date.now());
    const message = generateTsunamiMessage(data);

    try {
      await this.ai.post({
        text: message,
      });

      this.log(`津波情報を送信しました: ${data.id}`);
      this.pruneProcessedTsunamiIds();
      this.persistState();
    } catch (error) {
      // 投稿失敗時は再受信で再試行できるようにする
      this.processedTsunamiIds.delete(data.id);
      this.persistState();
      this.log(`津波情報の送信エラー: ${stringifyError(error)}`);
    }
  }

  private findMatchingEarthquakeEvent(
    data: P2PQuakeEarthquakeData
  ): EarthquakeEvent | undefined {
    const minute = data.earthquake.time.replace(/\D/g, '').slice(0, 12);
    const hypocenter = data.earthquake.hypocenter.name;
    let best: EarthquakeEvent | undefined;

    for (const event of this.activeEvents.values()) {
      if (!event.eventId.startsWith(minute)) continue;
      const wolfxData = this.lastEarthquakeData.get(event.eventId);
      const eventHypocenter = wolfxData?.Hypocenter ?? '';
      if (
        eventHypocenter &&
        eventHypocenter !== hypocenter &&
        !eventHypocenter.includes(hypocenter) &&
        !hypocenter.includes(eventHypocenter)
      ) {
        continue;
      }
      if (!best || event.lastUpdate > best.lastUpdate) best = event;
    }

    return best;
  }

  @bindThis
  private async handleP2PQuakeEarthquakeData(data: unknown): Promise<void> {
    if (!validateP2PQuakeEarthquakeData(data)) {
      this.log('無効な確定地震データを受信しました。処理をスキップします。');
      return;
    }

    if (!(config.earthquakeWarning?.earthquakeInfoEnabled ?? true)) return;
    if (!['DetailScale', 'ScaleAndDestination'].includes(data.issue.type)) {
      this.processedEarthquakeIds.set(data.id, Date.now());
      this.persistState();
      return;
    }

    if (this.processedEarthquakeIds.has(data.id)) return;

    const detailKey = earthquakeMinuteLocationKey(
      data.earthquake.time,
      data.earthquake.hypocenter.name
    );
    const matchedEvent = this.findMatchingEarthquakeEvent(data);
    const replyId =
      matchedEvent?.latestPostId ||
      matchedEvent?.initialPostId ||
      this.detailedEarthquakePosts.get(detailKey);
    const shouldPost =
      Boolean(replyId) ||
      shouldReportP2PQuakeEarthquake(data, this.reportThreshold);

    this.processedEarthquakeIds.set(data.id, Date.now());
    this.detailedEarthquakeKeys.set(detailKey, Date.now());

    if (!shouldPost) {
      this.persistState();
      this.log(
        `報告基準を満たさない確定地震情報をスキップしました: ${data.earthquake.hypocenter.name}`
      );
      return;
    }

    try {
      const post = await this.ai.post({
        text: generateP2PQuakeEarthquakeInfoMessage(data),
        replyId,
      });
      this.detailedEarthquakePosts.set(detailKey, post.id);
      this.persistState();
      this.log(
        `確定地震情報を送信しました: ${data.earthquake.hypocenter.name} 震度${convertP2PScale(data.earthquake.maxScale)}`
      );
    } catch (error) {
      this.processedEarthquakeIds.delete(data.id);
      this.detailedEarthquakeKeys.delete(detailKey);
      this.persistState();
      this.log(`確定地震情報送信エラー: ${stringifyError(error)}`);
    }
  }

  private async initializeJmaXmlBaseline(): Promise<void> {
    if (
      this.processedJmaXmlIds.size > 0 ||
      this.detailedEarthquakePosts.size > 0 ||
      this.earthquakeInfoEvents.size > 0
    ) {
      return;
    }

    try {
      const xml = await got(this.JMA_XML_FEED_URL, {
        timeout: { request: 10_000 },
        headers: this.httpHeaders,
      }).text();
      for (const entry of parseJmaXmlFeed(xml)) {
        this.processedJmaXmlIds.set(entry.id, Date.now());
      }
      this.persistState();
      this.log('気象庁XML feedの初期状態を取得しました');
    } catch (error) {
      this.log(`気象庁XML feed初期状態取得エラー: ${stringifyError(error)}`);
    }
  }

  private async pollJmaXml(): Promise<void> {
    const run = this.jmaXmlProcessing.then(() => this.processJmaXmlFeed());
    this.jmaXmlProcessing = run.catch(() => {});
    return run;
  }

  private async processJmaXmlFeed(): Promise<void> {
    let xml: string | null | undefined;
    try {
      xml = await this.fetchJmaXmlFeed();
    } catch (error) {
      this.log(`気象庁XML feed取得エラー: ${stringifyError(error)}`);
    }
    const now = Date.now();
    const staleBefore = now - 24 * 60 * 60 * 1000;
    for (const [id, failedAt] of this.failedJmaXmlIds) {
      if (failedAt < staleBefore) this.failedJmaXmlIds.delete(id);
    }
    for (const [id, pending] of this.pendingJmaXmlEntries) {
      if (pending.firstAttempt < staleBefore)
        this.pendingJmaXmlEntries.delete(id);
    }

    const duePending = [...this.pendingJmaXmlEntries.entries()]
      .filter(([, pending]) => now - pending.lastAttempt >= 60 * 1000)
      .sort(
        ([, a], [, b]) =>
          Date.parse(a.report.reportDateTime ?? a.entry.updated) -
          Date.parse(b.report.reportDateTime ?? b.entry.updated)
      );
    for (const [id, pending] of duePending) {
      await this.processPendingJmaXmlEntry(id, pending);
    }

    if (!xml) return;

    const entries = parseJmaXmlFeed(xml)
      .filter((entry) => ['VXSE53', 'VXSE61', 'VXSE62'].includes(entry.product))
      .filter((entry) => !this.processedJmaXmlIds.has(entry.id))
      .filter((entry) => !this.pendingJmaXmlEntries.has(entry.id))
      .filter((entry) => {
        const failedAt = this.failedJmaXmlIds.get(entry.id);
        return !failedAt || now - failedAt >= 10 * 60 * 1000;
      })
      .slice(0, 3)
      .sort((a, b) => Date.parse(a.updated) - Date.parse(b.updated));

    for (const entry of entries) {
      await this.processJmaXmlEntry(entry);
    }
  }

  private async processJmaXmlEntry(entry: JmaXmlFeedEntry): Promise<void> {
    this.processedJmaXmlIds.set(entry.id, Date.now());

    let report: JmaXmlReport;
    try {
      const xml = await got(entry.url, {
        timeout: { request: 10_000 },
        headers: this.httpHeaders,
      }).text();
      report = parseJmaXmlReport(xml, entry);
    } catch (error) {
      this.processedJmaXmlIds.delete(entry.id);
      this.failedJmaXmlIds.set(entry.id, Date.now());
      this.persistState();
      this.log(`気象庁XML取得エラー: ${stringifyError(error)}`);
      return;
    }

    if (!isJmaXmlSupplementalReport(report)) {
      this.persistState();
      return;
    }

    const replyId = this.findJmaXmlReplyTarget(
      report.eventId,
      report.originTime,
      report.hypocenterName
    );
    if (!replyId) {
      this.deferJmaXmlReport(entry, report);
      this.log(`返信先確定前の気象庁XML補足を保留しました: ${report.title}`);
      return;
    }

    try {
      await this.postJmaXmlReport(report, replyId);
      this.finishPendingJmaXmlEntry(entry.id);
      this.log(`気象庁XML補足情報を送信しました: ${report.title}`);
    } catch (error) {
      this.deferJmaXmlReport(entry, report);
      this.log(`気象庁XML送信エラー: ${stringifyError(error)}`);
    }
  }

  private deferJmaXmlReport(
    entry: JmaXmlFeedEntry,
    report: JmaXmlReport
  ): void {
    const now = Date.now();
    const existing = this.pendingJmaXmlEntries.get(entry.id);
    this.processedJmaXmlIds.delete(entry.id);
    this.pendingJmaXmlEntries.set(entry.id, {
      entry,
      report,
      firstAttempt: existing?.firstAttempt ?? now,
      lastAttempt: now,
    });
    this.persistState();
  }

  private async processPendingJmaXmlEntry(
    id: string,
    pending: PendingJmaXmlEntry
  ): Promise<void> {
    const replyId = this.findJmaXmlReplyTarget(
      pending.report.eventId,
      pending.report.originTime,
      pending.report.hypocenterName
    );
    if (!replyId) {
      pending.lastAttempt = Date.now();
      this.persistState();
      return;
    }

    try {
      await this.postJmaXmlReport(pending.report, replyId);
      this.finishPendingJmaXmlEntry(id);
      this.log(`気象庁XML補足情報を送信しました: ${pending.report.title}`);
    } catch (error) {
      pending.lastAttempt = Date.now();
      this.persistState();
      this.log(`気象庁XML送信エラー: ${stringifyError(error)}`);
    }
  }

  private async postJmaXmlReport(
    report: JmaXmlReport,
    replyId: string
  ): Promise<void> {
    const post = await this.ai.post({
      text: formatJmaXmlSupplementMessage(report),
      replyId,
    });
    if (report.eventId) {
      const infoEvent = this.earthquakeInfoEvents.get(report.eventId);
      if (infoEvent && !infoEvent.initialPostId) {
        this.earthquakeInfoEvents.set(report.eventId, {
          ...infoEvent,
          initialPostId: post.id,
        });
      }
    }
  }

  private finishPendingJmaXmlEntry(id: string): void {
    this.processedJmaXmlIds.set(id, Date.now());
    this.failedJmaXmlIds.delete(id);
    this.pendingJmaXmlEntries.delete(id);
    this.persistState();
  }

  private findJmaXmlReplyTarget(
    eventId: string | undefined,
    originTime: string | undefined,
    hypocenterName: string | undefined
  ): string | undefined {
    if (eventId) {
      const earthquakeEvent = this.activeEvents.get(eventId);
      if (earthquakeEvent) {
        return earthquakeEvent.latestPostId || earthquakeEvent.initialPostId;
      }
      const infoEvent = this.earthquakeInfoEvents.get(eventId);
      if (infoEvent?.initialPostId) return infoEvent.initialPostId;
      const detailPostId = this.detailedEarthquakePosts.get(`event:${eventId}`);
      if (detailPostId) return detailPostId;
    }
    if (originTime && hypocenterName) {
      const key = earthquakeMinuteLocationKey(originTime, hypocenterName);
      return this.detailedEarthquakePosts.get(key);
    }
    return undefined;
  }

  @bindThis
  private pruneProcessedTsunamiIds(): void {
    if (this.processedTsunamiIds.size < 500) {
      return;
    }

    const expiryMs = 24 * 60 * 60 * 1000;
    const now = Date.now();

    for (const [id, processedAt] of this.processedTsunamiIds) {
      if (now - processedAt > expiryMs) {
        this.processedTsunamiIds.delete(id);
      }
    }
  }

  private async initializeEarthquakeInfoBaseline(): Promise<boolean> {
    try {
      const payload = await got(this.WOLFX_EARTHQUAKE_INFO_SNAPSHOT_URL, {
        timeout: { request: 10_000 },
        headers: this.httpHeaders,
      }).json<WolfxEarthquakeListData>();

      this.markEarthquakeInfoBaseline(payload);
      this.hasEarthquakeInfoBaseline = true;
      this.log('Wolfx地震情報の初期状態を取得しました');
      return true;
    } catch (error) {
      this.log(
        `Wolfx地震情報の初期状態取得に失敗しました: ${stringifyError(error)}`
      );
      return false;
    }
  }

  private markEarthquakeInfoBaseline(data: WolfxEarthquakeListData): void {
    for (const entry of extractEarthquakeListEntries(data)) {
      const existing = this.earthquakeInfoEvents.get(entry.EventID);
      const detailKey = earthquakeMinuteLocationKey(
        entry.time_full || entry.time,
        entry.location
      );
      const detailPostId = this.detailedEarthquakePosts.get(detailKey);
      if (detailPostId) {
        this.detailedEarthquakePosts.set(
          `event:${entry.EventID}`,
          detailPostId
        );
      }
      this.earthquakeInfoEvents.set(entry.EventID, {
        eventId: entry.EventID,
        signature: earthquakeInfoSignature(entry),
        initialPostId: existing?.initialPostId ?? detailPostId,
        lastUpdate: existing?.lastUpdate ?? Date.now(),
        suppressedByDetail:
          existing?.suppressedByDetail ?? Boolean(detailPostId),
      });
    }
    this.hasEarthquakeInfoBaseline = true;
    this.persistState();
  }

  @bindThis
  private handleEarthquakeInfoData(
    data: WolfxEarthquakeListData
  ): Promise<void> {
    const run = this.earthquakeInfoProcessing.then(() =>
      this.processEarthquakeInfoData(data)
    );
    this.earthquakeInfoProcessing = run.catch(() => {
      // 各処理内でログ済みのため無視する
    });
    return run;
  }

  private async processEarthquakeInfoData(
    data: WolfxEarthquakeListData
  ): Promise<void> {
    if (this.earthquakeInfoBaselinePromise) {
      await this.earthquakeInfoBaselinePromise;
      this.earthquakeInfoBaselinePromise = null;
    }

    if (!this.hasEarthquakeInfoBaseline) {
      // 初回payloadをそのまま投稿すると過去50件が流れるため、必ず基準化する。
      this.markEarthquakeInfoBaseline(data);
      this.log('Wolfx地震情報の初回データを基準状態にしました');
      return;
    }

    for (const entry of extractEarthquakeListEntries(data)) {
      await this.processEarthquakeInfoEntry(entry);
    }
  }

  private async processEarthquakeInfoEntry(
    entry: WolfxEarthquakeListEntry
  ): Promise<void> {
    const signature = earthquakeInfoSignature(entry);
    const existing = this.earthquakeInfoEvents.get(entry.EventID);

    if (existing?.signature === signature) {
      return;
    }

    const detailKey = earthquakeMinuteLocationKey(
      entry.time_full || entry.time,
      entry.location
    );
    const detailPostId = this.detailedEarthquakePosts.get(detailKey);
    if (
      detailPostId &&
      !existing?.initialPostId &&
      !existing?.suppressedByDetail
    ) {
      this.detailedEarthquakePosts.set(`event:${entry.EventID}`, detailPostId);
      this.earthquakeInfoEvents.set(entry.EventID, {
        eventId: entry.EventID,
        signature,
        initialPostId: existing?.initialPostId ?? detailPostId,
        lastUpdate: Date.now(),
        suppressedByDetail: true,
      });
      this.persistState();
      return;
    }

    const earthquakeEvent = this.activeEvents.get(entry.EventID);
    const earthquakeThreadPostId = earthquakeEvent
      ? earthquakeEvent.latestPostId ||
        earthquakeEvent.initialPostId ||
        undefined
      : undefined;
    if (earthquakeEvent && !earthquakeThreadPostId) {
      this.log(`EEW初報ID確定前の地震情報を保留しました: ${entry.EventID}`);
      return;
    }
    const threadPostId = existing?.initialPostId || earthquakeThreadPostId;
    const shouldPost =
      Boolean(threadPostId) ||
      shouldReportEarthquakeInfo(entry, this.reportThreshold);

    if (!shouldPost) {
      this.earthquakeInfoEvents.set(entry.EventID, {
        eventId: entry.EventID,
        signature,
        initialPostId: existing?.initialPostId,
        lastUpdate: Date.now(),
      });
      this.persistState();
      this.log(
        `報告基準を満たさない地震情報をスキップしました: ${entry.location} 震度${entry.shindo}`
      );
      return;
    }

    try {
      const post = await this.ai.post({
        text: generateEarthquakeInfoMessage(entry),
        replyId: threadPostId,
      });

      this.earthquakeInfoEvents.set(entry.EventID, {
        eventId: entry.EventID,
        signature,
        initialPostId: threadPostId ?? post.id,
        lastUpdate: Date.now(),
      });
      this.detailedEarthquakeKeys.set(detailKey, Date.now());
      this.detailedEarthquakePosts.set(detailKey, threadPostId ?? post.id);
      this.detailedEarthquakePosts.set(
        `event:${entry.EventID}`,
        threadPostId ?? post.id
      );
      this.persistState();
      this.log(`地震情報を送信しました: ${entry.location} 震度${entry.shindo}`);
    } catch (error) {
      this.log(`地震情報送信エラー: ${stringifyError(error)}`);
    }
  }

  @bindThis
  private async handleEarthquakeData(data: unknown): Promise<void> {
    if (!validateEarthquakeData(data, (m) => this.log(m))) {
      this.log('無効な地震データを受信しました。処理をスキップします。');
      return;
    }

    const eventId = data.EventID;

    // 同一イベントの処理を直列化し、初回投稿中のプレースホルダ展開を防ぐ
    const previous = (
      this.pendingEventProcessing.get(eventId) ?? Promise.resolve()
    ).catch(() => {
      // 前の処理の失敗は各処理内でログ済みのため無視する
    });
    const run = previous.then(() => this.processEarthquakeData(data));
    this.pendingEventProcessing.set(eventId, run);
    run
      .catch((error) => {
        this.log(`地震データ処理エラー: ${stringifyError(error)}`);
      })
      .finally(() => {
        if (this.pendingEventProcessing.get(eventId) === run) {
          this.pendingEventProcessing.delete(eventId);
        }
      });

    return run;
  }

  private isStaleNewEvent(data: WolfxEarthquakeData): boolean {
    const announcedAt = parseJSTDateTime(data.AnnouncedTime).getTime();
    if (!Number.isFinite(announcedAt)) return false;
    return Date.now() - announcedAt > STALE_NEW_EVENT_MS;
  }

  @bindThis
  private async processEarthquakeData(
    data: WolfxEarthquakeData
  ): Promise<void> {
    // トレーニング・試験データは無視
    if (
      data.isTraining ||
      (data.Issue?.Status && data.Issue.Status !== '通常')
    ) {
      this.log('トレーニングまたは試験データを受信しました（処理をスキップ）');
      return;
    }

    const eventId = data.EventID;
    const existingEvent = this.activeEvents.get(eventId);

    if (!existingEvent && this.isStaleNewEvent(data)) {
      this.log(
        `古い地震データのため無視します: ${data.Hypocenter} M${getEarthquakeMagnitude(data)}`
      );
      return;
    }

    // イベントの処理
    if (!existingEvent) {
      if (data.isCancel) {
        this.log(`未処理イベントのキャンセルを無視します: ${eventId}`);
        return;
      }

      // 新しい地震イベント
      if (!shouldReportEarthquake(data, this.reportThreshold)) {
        this.log(
          `報告基準を満たさない地震を検出: ${data.Hypocenter} M${getEarthquakeMagnitude(data)}`
        );
        return;
      }

      // 楽観ロック: プレースホルダを先に置き、二重投稿を防ぐ
      this.activeEvents.set(eventId, {
        eventId,
        initialPostId: '',
        lastUpdate: 0,
        reportCount: 0,
        lastSerial: 0,
        isFinal: false,
        isCancel: false,
      });

      try {
        await this.processNewEarthquake(data);
      } catch (e) {
        // 投稿失敗時はロックを解除して再試行を許す
        this.activeEvents.delete(eventId);
        this.persistState();
        this.log(`Failed to process new earthquake: ${String(e)}`);
      }
      return;
    }

    if (data.Serial <= existingEvent.lastSerial) {
      this.log(
        `処理済みの報のため無視します: ${eventId} #${data.Serial} (processed: #${existingEvent.lastSerial})`
      );
      return;
    }

    if (existingEvent.isCancel) {
      this.log(`キャンセル済みイベントの報を無視します: ${eventId}`);
      return;
    }

    if (existingEvent.isFinal && !data.isCancel) {
      this.log(`最終報済みイベントの報を無視します: ${eventId}`);
      return;
    }

    if (data.isCancel && !existingEvent.isCancel) {
      // キャンセル情報
      await this.processCancellation(data, existingEvent);
    } else if (data.isFinal && !existingEvent.isFinal) {
      // 最終報
      await this.processFinalReport(data, existingEvent);
    } else {
      // 続報
      await this.processUpdateReport(data, existingEvent);
    }
  }

  @bindThis
  private async processNewEarthquake(data: WolfxEarthquakeData): Promise<void> {
    const message = this.generateEarthquakeMessage(data, true);
    const finalMessage = data.isFinal ? `【最終報】\n${message}` : message;

    try {
      const post = await this.ai.post({
        text: finalMessage,
      });

      this.lastEarthquakeData.set(data.EventID, { ...data });
      this.activeEvents.set(data.EventID, {
        eventId: data.EventID,
        initialPostId: post.id,
        latestPostId: post.id,
        lastUpdate: Date.now(),
        reportCount: 1,
        lastSerial: data.Serial,
        isFinal: data.isFinal,
        isCancel: data.isCancel,
      });
      this.persistState();

      if (data.isFinal) {
        this.log(
          `新しい地震速報（最終報）を送信しました: ${data.Hypocenter} M${getEarthquakeMagnitude(data)}`
        );
      } else {
        this.log(
          `新しい地震速報を送信しました: ${data.Hypocenter} M${getEarthquakeMagnitude(data)}`
        );
      }
    } catch (error) {
      // 初期投稿に失敗したときはプレースホルダを除去し、
      // 続報が空 replyId の通常ノートとして投稿されるのを防ぐ
      this.activeEvents.delete(data.EventID);
      this.persistState();
      this.log(`メッセージ送信エラー: ${stringifyError(error)}`);
    }
  }

  @bindThis
  private async processUpdateReport(
    data: WolfxEarthquakeData,
    existingEvent: EarthquakeEvent
  ): Promise<void> {
    const reportNumber = existingEvent.reportCount + 1;
    const message = `【続報 #${reportNumber}】\n${this.generateEarthquakeMessage(
      data,
      false
    )}`;

    try {
      const post = await this.ai.post({
        text: message,
        replyId: existingEvent.latestPostId || existingEvent.initialPostId,
      });

      this.lastEarthquakeData.set(data.EventID, { ...data });
      this.activeEvents.set(data.EventID, {
        ...existingEvent,
        latestPostId: post.id,
        lastUpdate: Date.now(),
        reportCount: reportNumber,
        lastSerial: data.Serial,
      });
      this.persistState();

      this.log(
        `地震速報の続報を送信しました: ${data.Hypocenter} M${getEarthquakeMagnitude(data)}`
      );
    } catch (error) {
      this.log(`続報送信エラー: ${stringifyError(error)}`);
    }
  }

  @bindThis
  private async processCancellation(
    data: WolfxEarthquakeData,
    existingEvent: EarthquakeEvent
  ): Promise<void> {
    const message = appendSourceFooter(
      'さきほどの緊急地震速報は取り消されました。最新の公式情報を確認してください。',
      WOLFX_SOURCE_FOOTER
    );

    try {
      const post = await this.ai.post({
        text: message,
        replyId: existingEvent.latestPostId || existingEvent.initialPostId,
      });

      this.activeEvents.set(data.EventID, {
        ...existingEvent,
        latestPostId: post.id,
        isCancel: true,
        lastUpdate: Date.now(),
        lastSerial: data.Serial,
      });
      this.persistState();

      this.log(`地震速報のキャンセルを送信しました: ${data.EventID}`);
    } catch (error) {
      this.log(`キャンセル送信エラー: ${stringifyError(error)}`);
    }
  }

  @bindThis
  private async processFinalReport(
    data: WolfxEarthquakeData,
    existingEvent: EarthquakeEvent
  ): Promise<void> {
    const message = `【最終報】\n${this.generateEarthquakeMessage(
      data,
      false
    )}`;

    try {
      const post = await this.ai.post({
        text: message,
        replyId: existingEvent.latestPostId || existingEvent.initialPostId,
      });

      this.lastEarthquakeData.set(data.EventID, { ...data });
      this.activeEvents.set(data.EventID, {
        ...existingEvent,
        latestPostId: post.id,
        isFinal: true,
        lastUpdate: Date.now(),
        lastSerial: data.Serial,
      });
      this.persistState();

      this.log(`地震速報の最終報を送信しました: ${data.EventID}`);
    } catch (error) {
      this.log(`最終報送信エラー: ${stringifyError(error)}`);
    }
  }

  /**
   * 整形処理を呼び出す。比較用データは投稿成功後に保存する。
   */
  @bindThis
  private generateEarthquakeMessage(
    data: WolfxEarthquakeData,
    isInitial: boolean
  ): string {
    const previous = isInitial
      ? undefined
      : this.lastEarthquakeData.get(data.EventID);

    return formatEarthquakeMessage(data, isInitial, previous);
  }

  @bindThis
  private cleanupState(): void {
    const now = Date.now();
    let changed = false;
    this.wolfxTsunamiSkipLogSignatures.clear();

    for (const [eventId, event] of this.activeEvents) {
      const ttl =
        event.isFinal || event.isCancel
          ? TERMINAL_EVENT_TTL_MS
          : ACTIVE_EVENT_TTL_MS;
      if (now - event.lastUpdate > ttl) {
        this.activeEvents.delete(eventId);
        this.lastEarthquakeData.delete(eventId);
        changed = true;
      }
    }

    for (const [eventId, event] of this.earthquakeInfoEvents) {
      if (now - event.lastUpdate > EARTHQUAKE_INFO_TTL_MS) {
        this.earthquakeInfoEvents.delete(eventId);
        changed = true;
      }
    }

    for (const key of this.detailedEarthquakePosts.keys()) {
      if (
        key.startsWith('event:') &&
        !this.earthquakeInfoEvents.has(key.slice(6))
      ) {
        this.detailedEarthquakePosts.delete(key);
        changed = true;
      }
    }

    for (const [id, processedAt] of this.processedEarthquakeIds) {
      if (now - processedAt > EARTHQUAKE_INFO_TTL_MS) {
        this.processedEarthquakeIds.delete(id);
        changed = true;
      }
    }

    for (const [key, processedAt] of this.detailedEarthquakeKeys) {
      if (now - processedAt > EARTHQUAKE_INFO_TTL_MS) {
        this.detailedEarthquakeKeys.delete(key);
        this.detailedEarthquakePosts.delete(key);
        changed = true;
      }
    }

    for (const [key, event] of this.wolfxTsunamiEvents) {
      if (now - event.lastUpdate > EARTHQUAKE_INFO_TTL_MS) {
        this.wolfxTsunamiEvents.delete(key);
        changed = true;
      }
    }

    for (const [id, processedAt] of this.processedJmaXmlIds) {
      if (now - processedAt > EARTHQUAKE_INFO_TTL_MS) {
        this.processedJmaXmlIds.delete(id);
        changed = true;
      }
    }

    for (const [key, event] of this.wolfxSpecialEqEvents) {
      if (now - event.lastUpdate > EARTHQUAKE_INFO_TTL_MS) {
        this.wolfxSpecialEqEvents.delete(key);
        changed = true;
      }
    }

    const beforeTsunamiIds = this.processedTsunamiIds.size;
    this.pruneProcessedTsunamiIds();
    changed ||= beforeTsunamiIds !== this.processedTsunamiIds.size;

    if (changed) {
      this.persistState();
    }
  }
}
