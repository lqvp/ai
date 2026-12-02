/** API関連定数 */
export const TYPE_AICHAT = 'openai';
export const GROUNDING_TARGET = 'ggg';

export const EXA_TOOL_SEARCH = 'exa_search';
export const EXA_TOOL_READ = 'exa_read';
export const KAGI_TOOL_SEARCH = 'kagi_search';
export const KAGI_TOOL_READ = 'kagi_read';
export const KAGI_TOOL_FASTGPT = 'kagi_fastgpt';
export const KAGI_TOOL_SUMMARIZE = 'kagi_summarize';
export const WEB_SOURCE_READ = 'web_source_read';

/** タイミング関連定数 */
export const TIMEOUT_TIME = 1000 * 60 * 30; // 30分（0.5時間）
export const MINUTES_TO_MS = 60 * 1000;
export const HOURS_TO_MS = 60 * MINUTES_TO_MS;

/** デフォルト設定値 */
export const DEFAULTS = {
  RANDOMTALK_PROBABILITY: 0.02,
  RANDOMTALK_INTERVAL_HOURS: 12,
  AUTO_NOTE_INTERVAL_HOURS: 6,
  AUTO_NOTE_PROBABILITY: 0.02,
  MAX_HISTORY_LENGTH: 20,
} as const;
