export interface SparkDataPluginConfig {
  /** SparkData hosted read-only MCP endpoint (default: https://spark-data.cn/mcp). */
  endpoint?: string;
  /** Optional SparkData API key or read-only OAuth token (falls back to process.env[apiKeyEnvVar]). */
  apiKey?: string;
  /** Environment variable name used when apiKey is empty (default: SPARKDATA_API_KEY). */
  apiKeyEnvVar?: string;
  /** Per-request timeout in milliseconds (1000..120000, default: 30000). */
  timeoutMs?: number;
  /** Maximum accepted HTTP response size in bytes (16384..4194304, default: 2097152). */
  maxResponseBytes?: number;
  /** Prefix prepended to all 9 registered tool names (default: "sparkdata_"). */
  toolPrefix?: string;
}

export interface ResolvedSparkDataPluginConfig {
  readonly endpoint: string;
  readonly apiKey: string;
  readonly apiKeyEnvVar: string;
  readonly timeoutMs: number;
  readonly maxResponseBytes: number;
  readonly toolPrefix: string;
}

export interface StandardSchemaValidationIssue {
  readonly message: string;
}

export type StandardSchemaValidationResult<T> =
  | { readonly value: T }
  | { readonly issues: readonly StandardSchemaValidationIssue[] };

export interface StandardSchemaV1<T> {
  readonly '~standard': {
    readonly version: 1;
    readonly vendor: string;
    readonly validate: (input: unknown) => StandardSchemaValidationResult<T>;
  };
}

export declare const name: 'sparkdata-market-data';
export declare const inject: readonly ['tools'];
export declare const PLUGIN_VERSION: string;
export declare const DEFAULTS: ResolvedSparkDataPluginConfig;
export declare const Config: StandardSchemaV1<ResolvedSparkDataPluginConfig>;

export declare function validateConfig(
  input: unknown,
): StandardSchemaValidationResult<ResolvedSparkDataPluginConfig>;
export declare function resolveConfig(input: unknown): ResolvedSparkDataPluginConfig;
export declare function pruneJson(value: unknown): unknown;
export declare function parseSseJsonRpc(rawText: string): Record<string, unknown> | null;
export declare function renderToolResult(value: unknown): Array<{ type: 'text'; text: string }>;

export interface SparkDataToolCallRequest {
  mcpToolName: string;
  argumentsObject: Record<string, unknown>;
  requiresAuth: boolean;
  signal?: AbortSignal;
}

export interface SparkDataClient {
  readonly callTool: (request: SparkDataToolCallRequest) => Promise<Record<string, unknown>>;
}

export declare function createSparkDataClient(options: {
  config: ResolvedSparkDataPluginConfig;
  fetchImpl?: typeof fetch;
  env?: NodeJS.ProcessEnv;
}): SparkDataClient;

export declare const SPARKDATA_TOOL_SPECS: ReadonlyArray<{
  readonly mcpName: string;
  readonly requiresAuth: boolean;
  readonly cardKind: 'read' | 'search';
  readonly label: string;
  readonly description: string;
  readonly parameters: Record<string, unknown>;
}>;

export declare function buildToolDefinition(
  spec: (typeof SPARKDATA_TOOL_SPECS)[number],
  config: ResolvedSparkDataPluginConfig,
  client: SparkDataClient,
): Record<string, unknown>;

export declare function registerSparkDataTools(options: {
  ctx: Record<string, unknown>;
  config: ResolvedSparkDataPluginConfig;
  client: SparkDataClient;
}): string[];

export declare function apply(ctx: Record<string, unknown>, config?: SparkDataPluginConfig): void;
