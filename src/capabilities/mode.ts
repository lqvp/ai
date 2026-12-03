import config from '@/config/index.js';

export function isOrchestratorEnabled(): boolean {
  const openaiConfig = config.llm?.openai;
  const hasOpenaiCompatibleProvider = Boolean(
    openaiConfig?.apiKey?.trim() || openaiConfig?.baseUrl?.trim()
  );
  return (
    config.aichat.orchestrator?.enabled === true &&
    config.aichat.enabled !== false &&
    hasOpenaiCompatibleProvider
  );
}

export function isFullOrchestratorMode(): boolean {
  return isOrchestratorEnabled() && config.aichat.orchestrator?.mode === 'full';
}
