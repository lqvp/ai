export type InfoDatabaseStats = {
  collections: number;
  documents: number;
  size: number;
};

export type InfoGcStats = {
  totalGCCount: number;
  totalGCTime: number;
  lastGCType: string;
  lastGCDuration: number;
};

export type InfoModuleStates = {
  active: string[];
  disabled: string[];
  failed: string[];
  notRun: string[];
};

export type InfoSnapshot = {
  botName: string;
  version: string;
  host: string;
  serverName?: string;
  startedAt: Date;
  uptimeSeconds: number;
  nodeVersion: string;
  platform: string;
  arch: string;
  osRelease: string;
  cpuModel?: string;
  cpuCount: number;
  loadAverage: [number, number, number];
  systemMemoryUsed: number;
  systemMemoryTotal: number;
  eventLoopDelayMs: number;
  eventLoopIntervalMs: number;
  memory: {
    rss: number;
    heapUsed: number;
    heapTotal: number;
    external: number;
  };
  database: InfoDatabaseStats;
  gc?: InfoGcStats;
  modules: InfoModuleStates;
};
