import { formatOperationalEvent } from '@/modules/aichat/operational-log.js';
import type {
  OpenaiFunctionTool,
  OpenaiToolCall,
} from '@/modules/aichat/types.js';
import type {
  CapabilityArtifact,
  CapabilityExecutionContext,
  CapabilityResult,
  ModuleCapability,
  ModuleCapabilityProvider,
  ModuleCapabilityRuntimeOptions,
} from './types.js';
import { validateCapabilityArguments } from './validate.js';

const MAX_TOOL_RESULT_CHARS = 4000;

function truncate(value: string): string {
  return value.length > MAX_TOOL_RESULT_CHARS
    ? `${value.slice(0, MAX_TOOL_RESULT_CHARS)}…[truncated]`
    : value;
}

function canonicalArgs(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalArgs(item)).join(',')}]`;
  }
  if (value != null && typeof value === 'object') {
    return `{${Object.keys(value as Record<string, unknown>)
      .sort()
      .map(
        (key) =>
          `${JSON.stringify(key)}:${canonicalArgs((value as Record<string, unknown>)[key])}`
      )
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

function formatResult(result: CapabilityResult): string {
  const payload: Record<string, unknown> = {
    status: result.status,
    summary: result.summary,
    ...(result.data !== undefined ? { data: result.data } : {}),
    ...(result.artifacts?.length ? { artifacts: result.artifacts } : {}),
    ...(result.attributions?.length
      ? { attributions: result.attributions }
      : {}),
    ...(result.createdNoteIds?.length
      ? { createdNoteIds: result.createdNoteIds }
      : {}),
  };

  let serialized = JSON.stringify(payload);
  if (serialized.length <= MAX_TOOL_RESULT_CHARS) return serialized;

  // 文字列の途中で切るとJSONとして読めないため、まず大きくなりやすい
  // data を省略し、それでも長い場合はsummaryだけを短縮して有効なJSONを保つ。
  if (result.data !== undefined) {
    payload.data = '[omitted: tool result too large]';
    serialized = JSON.stringify(payload);
    if (serialized.length <= MAX_TOOL_RESULT_CHARS) return serialized;
  }
  payload.summary = truncate(result.summary);
  return JSON.stringify(payload);
}

export class ModuleCapabilityRegistry {
  private readonly capabilities = new Map<string, ModuleCapability>();

  constructor(
    modules: readonly unknown[] | undefined,
    log: (message: string) => void = () => {}
  ) {
    for (const module of modules ?? []) {
      const provider = module as ModuleCapabilityProvider;
      if (typeof provider.getModuleCapabilities !== 'function') continue;
      for (const capability of provider.getModuleCapabilities()) {
        if (this.capabilities.has(capability.name)) {
          log(`duplicate module capability ignored: ${capability.name}`);
          continue;
        }
        this.capabilities.set(capability.name, capability);
      }
    }
  }

  public createRuntime(
    baseCtx: Omit<CapabilityExecutionContext, 'isMaster'> & {
      isMaster: boolean;
    },
    options: ModuleCapabilityRuntimeOptions = {}
  ): ModuleCapabilityRuntime {
    return new ModuleCapabilityRuntime(
      this.capabilities,
      {
        ...baseCtx,
        ...(options.hasThirdPartyContext !== undefined
          ? { hasThirdPartyContext: options.hasThirdPartyContext === true }
          : {}),
      },
      options
    );
  }
}

export class ModuleCapabilityRuntime {
  private readonly actionLimit: number;
  private actionCount = 0;
  private readonly executedKeys = new Set<string>();
  private readonly artifacts: CapabilityArtifact[] = [];
  private readonly attributions: string[] = [];

  constructor(
    private readonly capabilities: ReadonlyMap<string, ModuleCapability>,
    private readonly baseCtx: CapabilityExecutionContext,
    private readonly options: ModuleCapabilityRuntimeOptions = {}
  ) {
    this.actionLimit = Math.max(1, options.maxActionsPerTurn ?? 2);
  }

  private isAvailable(capability: ModuleCapability): boolean {
    if (capability.masterOnly === true && !this.baseCtx.isMaster) return false;
    if (
      capability.requiresMasterUserId === true &&
      this.baseCtx.isVerifiedMasterUserId !== true
    ) {
      return false;
    }
    if (
      this.options.allowedRisks != null &&
      !this.options.allowedRisks.includes(capability.risk)
    ) {
      return false;
    }
    return true;
  }

  private availableCapabilities(): ModuleCapability[] {
    return [...this.capabilities.values()].filter((capability) =>
      this.isAvailable(capability)
    );
  }

  public getToolSpecs(): OpenaiFunctionTool[] {
    return this.availableCapabilities().map((capability) => ({
      type: 'function',
      function: {
        name: capability.name,
        description: [
          capability.description,
          ...(capability.examples?.length
            ? [`例: ${capability.examples.join(' / ')}`]
            : []),
        ].join('\n'),
        parameters: capability.parameters,
      },
    }));
  }

  public hasTool(name: string): boolean {
    const capability = this.capabilities.get(name);
    return capability != null && this.isAvailable(capability);
  }

  public getArtifacts(): CapabilityArtifact[] {
    return [...this.artifacts];
  }

  public getAttributions(): string[] {
    return [...this.attributions];
  }

  public async execute(call: OpenaiToolCall): Promise<string> {
    const capability = this.capabilities.get(call.function.name);
    if (!capability || !this.hasTool(call.function.name)) {
      return `Error: module capability "${call.function.name}" is not available.`;
    }

    if (this.actionCount >= this.actionLimit) {
      return `Error: module capability action limit (${this.actionLimit}) reached for this turn.`;
    }

    let args: Record<string, unknown>;
    try {
      const parsed = JSON.parse(call.function.arguments || '{}');
      if (
        parsed == null ||
        typeof parsed !== 'object' ||
        Array.isArray(parsed)
      ) {
        return `Error: ${capability.name} requires a JSON object argument.`;
      }
      args = parsed as Record<string, unknown>;
    } catch (err) {
      return `Error: ${capability.name} arguments JSON parse failed: ${err instanceof Error ? err.message : String(err)}`;
    }

    const validationIssues = validateCapabilityArguments(
      capability.parameters,
      args
    );
    if (validationIssues.length > 0) {
      return `Error: invalid ${capability.name} arguments: ${validationIssues.join('; ')}`;
    }

    const dedupeKey = `${capability.name}:${canonicalArgs(
      capability.getDedupeKey?.(args) ?? args
    )}`;
    if (this.executedKeys.has(dedupeKey)) {
      return 'Error: the same module capability call was already executed in this turn. Use the existing result instead of repeating it.';
    }

    this.actionCount += 1;
    this.executedKeys.add(dedupeKey);
    this.baseCtx.log(
      formatOperationalEvent('module_capability_execute', {
        capability: capability.name,
        module: capability.moduleName,
        risk: capability.risk,
        userId: this.baseCtx.msg.userId,
        isMaster: this.baseCtx.isMaster,
      })
    );

    try {
      const result = await capability.execute(args, this.baseCtx);
      for (const artifact of result.artifacts ?? []) {
        if (!this.artifacts.some((item) => item.id === artifact.id)) {
          this.artifacts.push(artifact);
        }
      }
      for (const attribution of result.attributions ?? []) {
        if (!this.attributions.includes(attribution)) {
          this.attributions.push(attribution);
        }
      }
      this.baseCtx.log(
        formatOperationalEvent('module_capability_result', {
          capability: capability.name,
          status: result.status,
          artifactCount: result.artifacts?.length ?? 0,
        })
      );
      return formatResult(result);
    } catch (err) {
      this.baseCtx.log(
        formatOperationalEvent('module_capability_error', {
          capability: capability.name,
          error: err instanceof Error ? err.message : String(err),
        })
      );
      return `Error: ${capability.name} execution failed.`;
    }
  }
}
