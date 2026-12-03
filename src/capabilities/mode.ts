import config from '@/config/index.js';

export function isOrchestratorEnabled(): boolean {
  return config.aichat.orchestrator?.enabled === true;
}

export function isFullOrchestratorMode(): boolean {
  return isOrchestratorEnabled() && config.aichat.orchestrator?.mode === 'full';
}
