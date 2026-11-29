/**
 * earthquake_warning モジュールの型定義。
 */

// Wolfx APIからの地震データの型定義
export interface WolfxEarthquakeData {
  type: string;
  Title: string;
  CodeType: string;
  Issue: {
    Source: string;
    Status: string;
  };
  EventID: string;
  Serial: number;
  AnnouncedTime: string;
  OriginTime: string;
  Hypocenter: string;
  Latitude: number;
  Longitude: number;
  /** 推奨フィールド。Wolfx 2026-11 時点では Magunitude と同じ値が入る。 */
  Magnitude?: number;
  /** @deprecated Wolfx互換フィールド。将来削除される可能性がある。 */
  Magunitude?: number;
  Depth: number;
  MaxIntensity: string;
  Accuracy: {
    Epicenter: string;
    Depth: string;
    Magnitude: string;
  };
  MaxIntChange?: {
    String: string;
    Reason: string;
  };
  WarnArea?: {
    Chiiki: string;
    Shindo1: string;
    Shindo2: string;
    Time: string;
    Type: string;
    Arrive: string;
  }[];
  isSea: boolean;
  isTraining: boolean;
  isAssumption: boolean;
  isWarn: boolean;
  isFinal: boolean;
  isCancel: boolean;
  OriginalText: string;
}

// WebSocketからのハートビートデータの型定義
export interface HeartbeatData {
  type: string;
  ver: number;
  id: string;
  timestamp: number | string;
}

// Wolfx jma_eqlist の各地震情報。No1〜No50 に入る。
export interface WolfxEarthquakeListEntry {
  Title: string;
  EventID: string;
  time: string;
  time_full: string;
  location: string;
  magnitude: string;
  shindo: string;
  depth: string;
  latitude: string;
  longitude: string;
  info: string;
}

export interface WolfxEarthquakeListData {
  type?: string;
  md5?: string;
  [key: string]: unknown;
}

export interface EarthquakeInfoEvent {
  eventId: string;
  signature: string;
  initialPostId?: string;
  lastUpdate: number;
  suppressedByDetail?: boolean;
}

export interface P2PQuakeEarthquakeData {
  id: string;
  code: number;
  time: string;
  issue: {
    source?: string;
    time: string;
    type: string;
    correct?: string;
  };
  earthquake: {
    time: string;
    maxScale: number;
    domesticTsunami?: string;
    foreignTsunami?: string;
    hypocenter: {
      name: string;
      depth: number;
      latitude: number;
      longitude: number;
      magnitude: number;
    };
  };
  points?: P2PQuakeObservationPoint[];
  comments?: {
    freeFormComment?: string;
  };
}

export interface P2PQuakeObservationPoint {
  pref: string;
  addr: string;
  scale: number;
  isArea?: boolean;
}

export interface WolfxSpecialEqReport {
  id?: string;
  product?: string;
  time?: string | null;
  status?: string;
  eventIds?: string[];
  kind?: string;
  code?: string;
  label?: string;
  title?: string;
  text?: string;
  notice?: string;
  next?: string;
  appendix?: number;
}

export interface WolfxSpecialEqData {
  type?: string;
  reports?: WolfxSpecialEqReport[];
  appendices?: string[];
  md5?: string;
}

export interface WolfxSpecialEqEvent {
  product: string;
  signature: string;
  initialPostId?: string;
  latestPostId?: string;
  lastUpdate: number;
}

export interface WolfxTsunamiWave {
  time?: string | null;
  height?: number | null;
  text?: string;
  condition?: string;
  heightCondition?: string;
  revise?: string;
}

export interface WolfxTsunamiStation {
  code?: string;
  name?: string;
  highTide?: string;
  firstWave?: WolfxTsunamiWave;
  maxWave?: WolfxTsunamiWave;
}

export interface WolfxTsunamiArea {
  code?: string;
  name: string;
  level: string;
  kind?: string;
  previousKind?: string;
  firstWave?: WolfxTsunamiWave;
  maxWave?: WolfxTsunamiWave;
  stations?: WolfxTsunamiStation[];
}

export interface WolfxTsunamiObservation {
  id?: string;
  product?: string;
  time?: string;
  status?: string;
  issuedAt?: string;
  targetTime?: string;
  title?: string;
  serial?: string;
  eventIds?: string[];
  areas?: WolfxTsunamiArea[];
  observed?: unknown;
  estimated?: unknown;
}

export interface WolfxTsunamiData {
  type?: string;
  status: string;
  reason?: string;
  trusted?: boolean;
  validUntil?: string | null;
  report?: {
    id?: string;
    product?: string;
    time?: string;
    status?: string;
    issuedAt?: string;
    title?: string;
    validUntil?: string;
    eventIds?: string[];
  } | null;
  areas?: WolfxTsunamiArea[];
  observations?: WolfxTsunamiObservation[];
  comments?: {
    forecast?: string;
    warning?: string;
    note?: string;
    text?: string;
    urls?: string[];
  };
  text?: string;
  md5?: string;
}

export interface WolfxTsunamiEvent {
  key: string;
  signature: string;
  initialPostId?: string;
  latestPostId?: string;
  lastUpdate: number;
  status: string;
}

export interface P2PQuakeTsunamiData {
  id: string;
  code: number;
  time: string;
  cancelled: boolean;
  issue: {
    source?: string;
    time: string;
    type: string;
  };
  areas?: TsunamiArea[];
}

export interface TsunamiArea {
  grade?: string;
  immediate?: boolean;
  name?: string;
  firstHeight?: {
    arrivalTime?: string;
    condition?: string;
  };
  maxHeight?: {
    description?: string;
    value?: number;
  };
}

// 地震イベントを追跡するための型定義
export interface EarthquakeEvent {
  eventId: string;
  initialPostId: string;
  latestPostId?: string;
  lastUpdate: number;
  reportCount: number;
  lastSerial: number;
  isFinal: boolean;
  isCancel: boolean;
}
