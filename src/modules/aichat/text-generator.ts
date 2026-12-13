import type Message from '@/message.js';
import { LlmBudgetBlockedError } from './llm-usage-guard.js';
import { genTextByOpenaiDetailed } from './providers/openai.js';
import type {
  GenTextRuntimeOptions,
  ProviderContext,
} from './providers/types.js';
import type {
  AiChat,
  Base64File,
  AiTextResponse,
  ProviderDetailedResponse,
} from './types.js';

/**
 * テキスト生成器が必要とするモジュール側の機能。
 */
export type TextGeneratorContext = ProviderContext;

/** OpenAI 互換 API 呼び出しの薄いラッパー。 */
export class TextGenerator {
  constructor(private readonly ctx: ProviderContext) {}

  public async genTextDetailed(
    aiChat: AiChat,
    files: Base64File[],
    msg?: Message,
    runtimeOptions?: GenTextRuntimeOptions
  ): Promise<ProviderDetailedResponse> {
    this.ctx.log('Using AI provider: openai');

    try {
      return await genTextByOpenaiDetailed(
        aiChat,
        files,
        msg,
        this.ctx,
        runtimeOptions
      );
    } catch (err: unknown) {
      if (err instanceof LlmBudgetBlockedError) {
        return {
          error: true,
          errorCode: 429,
          errorMessage: err.message,
        };
      }
      throw err;
    }
  }

  public async genText(
    aiChat: AiChat,
    files: Base64File[],
    msg?: Message,
    runtimeOptions?: GenTextRuntimeOptions
  ): Promise<AiTextResponse> {
    const res = await this.genTextDetailed(aiChat, files, msg, runtimeOptions);
    if (res == null || 'error' in res) return res;
    return `${res.text}${res.metadataSuffix}`;
  }
}
