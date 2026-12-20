// SparkData 9 个只读量化数据工具定义与 DSH ToolDefinition 注册工厂。
// 所有工具严格只读、无状态、并发安全（isConcurrencySafe = true）且跨宿主机独立（host = 'independent'）。

import { pruneJson } from './mcp-client.js';

/** 支持的 8 大已上线数据模块枚举（与现网 MCP / product-truth 保持一致）。 */
const CATALOG_MODULES = Object.freeze([
  'basic',
  'financial',
  'valuation',
  'capital',
  'index_sector',
  'fund',
  'research',
  'intraday',
]);

/** 统一的工具规范输出 JSON Schema（保证 PTC 程序调用与原生渲染一致）。 */
const TOOL_OUTPUT_SCHEMA = Object.freeze({
  type: 'object',
  additionalProperties: false,
  required: ['ok', 'tool', 'mode', 'meta'],
  properties: {
    ok: { type: 'boolean' },
    tool: { type: 'string' },
    mode: { type: 'string', enum: ['public', 'authenticated'] },
    contractMeta: { type: 'object', additionalProperties: true },
    data: {},
    error: {
      type: 'object',
      additionalProperties: false,
      properties: {
        code: { type: 'string' },
        message: { type: 'string' },
        hint: { type: 'string' },
        httpStatus: { type: 'integer' },
        upgradeUrl: { type: 'string' },
      },
    },
    meta: {
      type: 'object',
      additionalProperties: true,
    },
  },
});

/**
 * 9 个只读工具静态清单（与 https://spark-data.cn/mcp 现网 tools/list 逐一对齐）。
 * @type {ReadonlyArray<{
 *   mcpName: string,
 *   requiresAuth: boolean,
 *   cardKind: 'read' | 'search',
 *   label: string,
 *   description: string,
 *   parameters: Record<string, unknown>,
 *   validateArgs?: (args: Record<string, unknown>) => string | null,
 *   summarizeCall: (args: Record<string, unknown>) => string,
 * }>}
 */
export const SPARKDATA_TOOL_SPECS = Object.freeze([
  Object.freeze({
    mcpName: 'resolve_symbol',
    requiresAuth: false,
    cardKind: 'search',
    label: 'Resolve China symbol',
    description:
      'Keyless public tool (read-only): resolve a China A-share, index, ETF, or mutual fund Chinese name, alias, or 6-digit code into canonical XSHG:/XSHE:/XBSE: instrument IDs. '
      + 'Call this first whenever the user gives a bare code or Chinese short name (especially colliding codes like 000001). '
      + 'Works without credentials on the public pool and unambiguous code rules; automatically uses SPARKDATA_API_KEY when configured for full-market resolution.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['query'],
      properties: {
        query: {
          type: 'string',
          minLength: 1,
          maxLength: 64,
          description: "Security Chinese short name, alias, or code (e.g. '上证指数', '000001', '600519').",
        },
        asset_type: {
          type: 'string',
          enum: ['equity', 'etf', 'index', 'fund'],
          description: 'Optional asset class filter to disambiguate colliding codes like 000001.',
        },
        limit: {
          type: 'integer',
          minimum: 1,
          maximum: 10,
          default: 5,
          description: 'Maximum candidate count (1..10). Bare 000001 returns both index and equity candidates until disambiguated.',
        },
      },
    },
    validateArgs(args) {
      if (typeof args.query !== 'string' || !args.query.trim()) {
        return 'query must be a non-empty string (e.g. "000001" or "600519").';
      }
      return null;
    },
    summarizeCall(args) {
      return typeof args.query === 'string' && args.query.trim()
        ? `Resolve symbol: ${args.query.trim()}`
        : 'Resolve China symbol';
    },
  }),
  Object.freeze({
    mcpName: 'preview_public_daily_bars',
    requiresAuth: false,
    cardKind: 'read',
    label: 'Preview public daily bars',
    description:
      'Keyless public tool (read-only): omit symbol to list supported demo instruments, or pass a canonical demo symbol (e.g. "XSHG:000001") to read up to 120 recent unadjusted daily OHLCV bars from pre-generated public snapshots in ascending date order.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        symbol: {
          type: 'string',
          description: "Optional canonical symbol from the public demo whitelist (e.g. 'XSHG:000001'). Omit to list supported demo symbols.",
        },
        start_date: {
          type: 'string',
          description: 'Optional inclusive start date (YYYY-MM-DD).',
        },
        end_date: {
          type: 'string',
          description: 'Optional inclusive end date (YYYY-MM-DD).',
        },
        limit: {
          type: 'integer',
          minimum: 1,
          maximum: 120,
          default: 30,
          description: 'Most recent bar count to keep (1..120).',
        },
      },
    },
    summarizeCall(args) {
      return typeof args.symbol === 'string' && args.symbol.trim()
        ? `Preview public daily bars: ${args.symbol.trim()}`
        : 'List public demo symbols';
    },
  }),
  Object.freeze({
    mcpName: 'search_data_catalog',
    requiresAuth: false,
    cardKind: 'search',
    label: 'Search SparkData catalog',
    description:
      'Keyless public tool (read-only): discover launched China A-share, index, sector, and fund/ETF structured data operations across 8 modules (basic, financial, valuation, capital, index_sector, fund, research, intraday; 197 launched operations). '
      + 'Use this as step 1 before describe_operation and query_operation.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        module: {
          type: 'string',
          enum: [...CATALOG_MODULES],
          description: 'Optional module code filter.',
        },
        category: {
          type: 'string',
          maxLength: 64,
          description: 'Optional category ID filter.',
        },
        query: {
          type: 'string',
          maxLength: 64,
          description: 'Optional keyword filter.',
        },
        page: {
          type: 'integer',
          minimum: 1,
          maximum: 1000,
          default: 1,
          description: '1-based page number.',
        },
        page_size: {
          type: 'integer',
          minimum: 1,
          maximum: 50,
          default: 20,
          description: 'Items per page (1..50).',
        },
      },
    },
    summarizeCall(args) {
      const parts = [];
      if (typeof args.module === 'string' && args.module.trim()) parts.push(`module=${args.module.trim()}`);
      if (typeof args.query === 'string' && args.query.trim()) parts.push(`q="${args.query.trim()}"`);
      return parts.length > 0 ? `Search data catalog (${parts.join(', ')})` : 'Search SparkData catalog';
    },
  }),
  Object.freeze({
    mcpName: 'describe_operation',
    requiresAuth: false,
    cardKind: 'read',
    label: 'Describe SparkData operation',
    description:
      'Keyless public tool (read-only): inspect exact case-sensitive input and output schemas for one launched structured operation (e.g. "FinancialStatement", "AStockCashFlow", "IndustryCapitalFlow"). '
      + 'Always call this before query_operation so parameter names and types match the live contract.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['operation'],
      properties: {
        operation: {
          type: 'string',
          minLength: 1,
          description: 'Exact case-sensitive operation identifier from search_data_catalog.',
        },
      },
    },
    validateArgs(args) {
      if (typeof args.operation !== 'string' || !args.operation.trim()) {
        return 'operation must be a non-empty exact operation identifier from search_data_catalog.';
      }
      return null;
    },
    summarizeCall(args) {
      return typeof args.operation === 'string' && args.operation.trim()
        ? `Describe operation: ${args.operation.trim()}`
        : 'Describe SparkData operation';
    },
  }),
  Object.freeze({
    mcpName: 'get_latest_quotes',
    requiresAuth: true,
    cardKind: 'read',
    label: 'Get latest quotes',
    description:
      'Authenticated read-only tool (requires SPARKDATA_API_KEY or config.apiKey): fetch latest normalized quote snapshots (volume in shares, turnover in CNY yuan) for 1..20 canonical China A-share, ETF, or index symbols.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['symbols'],
      properties: {
        symbols: {
          description: "1..20 canonical symbols as a list or comma-separated string (e.g. ['XSHG:000001']).",
          oneOf: [
            { type: 'array', minItems: 1, maxItems: 20, items: { type: 'string' } },
            { type: 'string' },
          ],
        },
      },
    },
    validateArgs(args) {
      return validateSymbolsArg(args.symbols, 20);
    },
    summarizeCall(args) {
      const label = formatSymbolsPreview(args.symbols);
      return label ? `Get latest quotes: ${label}` : 'Get latest quotes';
    },
  }),
  Object.freeze({
    mcpName: 'get_market_bars',
    requiresAuth: true,
    cardKind: 'read',
    label: 'Get historical market bars',
    description:
      'Authenticated read-only tool (requires SPARKDATA_API_KEY or config.apiKey): fetch normalized historical OHLCV bars (1d/1w/1M) with explicit adjustment (raw/forward/backward) for 1..10 symbols within a 730-day window (hosted MCP cap: <=200 rows).',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['symbols', 'start_date', 'end_date'],
      properties: {
        symbols: {
          description: "1..10 canonical symbols as a list or comma-separated string (e.g. ['XSHG:000001']).",
          oneOf: [
            { type: 'array', minItems: 1, maxItems: 10, items: { type: 'string' } },
            { type: 'string' },
          ],
        },
        start_date: {
          type: 'string',
          description: 'Inclusive start date (YYYY-MM-DD).',
        },
        end_date: {
          type: 'string',
          description: 'Inclusive end date (YYYY-MM-DD).',
        },
        timeframe: {
          type: 'string',
          enum: ['1d', '1w', '1M'],
          default: '1d',
          description: 'Bar interval: 1d, 1w, or 1M.',
        },
        adjustment: {
          type: 'string',
          enum: ['raw', 'forward', 'backward'],
          default: 'raw',
          description: 'Price adjustment mode (equities support all three; indices/ETFs use raw).',
        },
        limit: {
          type: 'integer',
          minimum: 1,
          maximum: 200,
          default: 60,
          description: 'Most recent bar rows to return in ascending time order (1..200).',
        },
      },
    },
    validateArgs(args) {
      const symErr = validateSymbolsArg(args.symbols, 10);
      if (symErr) return symErr;
      if (typeof args.start_date !== 'string' || !args.start_date.trim()) {
        return 'start_date must be a non-empty YYYY-MM-DD date string.';
      }
      if (typeof args.end_date !== 'string' || !args.end_date.trim()) {
        return 'end_date must be a non-empty YYYY-MM-DD date string.';
      }
      return null;
    },
    summarizeCall(args) {
      const label = formatSymbolsPreview(args.symbols);
      const tf = typeof args.timeframe === 'string' ? args.timeframe : '1d';
      return label ? `Get ${tf} market bars: ${label}` : 'Get historical market bars';
    },
  }),
  Object.freeze({
    mcpName: 'get_index_constituents',
    requiresAuth: true,
    cardKind: 'read',
    label: 'Get index constituents',
    description:
      'Authenticated read-only tool (requires SPARKDATA_API_KEY or config.apiKey): query constituent stocks and weights for a mainland China index (e.g. "000300.SH" or "XSHG:000300") with optional historical end_date (<=200 rows).',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['index_code'],
      properties: {
        index_code: {
          type: 'string',
          minLength: 1,
          description: "Index code such as '000300.SH' or 'XSHG:000300'.",
        },
        end_date: {
          type: 'string',
          description: 'Optional historical snapshot date (YYYY-MM-DD).',
        },
        limit: {
          type: 'integer',
          minimum: 1,
          maximum: 200,
          default: 50,
          description: 'Maximum rows returned (1..200).',
        },
      },
    },
    validateArgs(args) {
      if (typeof args.index_code !== 'string' || !args.index_code.trim()) {
        return 'index_code must be a non-empty string (e.g. "XSHG:000300").';
      }
      return null;
    },
    summarizeCall(args) {
      return typeof args.index_code === 'string' && args.index_code.trim()
        ? `Get index constituents: ${args.index_code.trim()}`
        : 'Get index constituents';
    },
  }),
  Object.freeze({
    mcpName: 'get_stock_industry',
    requiresAuth: true,
    cardKind: 'read',
    label: 'Get stock industry taxonomy',
    description:
      'Authenticated read-only tool (requires SPARKDATA_API_KEY or config.apiKey): query industry classifications across 6 standards (Shenwan SW2021 6-digit codes, CSRC, CITIC, CSI, GICS, National Economy) for 1..20 A-share stocks (hosted MCP cap: <=200 rows).',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['symbols'],
      properties: {
        symbols: {
          description: "1..20 A-share symbols as a list or comma-separated string (e.g. ['XSHG:600036', '600519.SH']).",
          oneOf: [
            { type: 'array', minItems: 1, maxItems: 20, items: { type: 'string' } },
            { type: 'string' },
          ],
        },
        standard: {
          type: 'string',
          maxLength: 32,
          description: 'Optional taxonomy standard filter.',
        },
      },
    },
    validateArgs(args) {
      return validateSymbolsArg(args.symbols, 20);
    },
    summarizeCall(args) {
      const label = formatSymbolsPreview(args.symbols);
      return label ? `Get stock industry: ${label}` : 'Get stock industry taxonomy';
    },
  }),
  Object.freeze({
    mcpName: 'query_operation',
    requiresAuth: true,
    cardKind: 'read',
    label: 'Query structured operation',
    description:
      'Authenticated read-only tool (requires SPARKDATA_API_KEY or config.apiKey): execute a single-page read-only call (<=200 rows) to a launched structured operation and return flat unpacked records with contract_meta. Always inspect exact parameter names via describe_operation first.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['operation'],
      properties: {
        operation: {
          type: 'string',
          minLength: 1,
          description: 'Exact case-sensitive operation name inspected via describe_operation.',
        },
        parameters: {
          type: 'object',
          additionalProperties: true,
          description: 'Operation request parameters matching describe_operation inputs.',
        },
        limit: {
          type: 'integer',
          minimum: 1,
          maximum: 200,
          default: 50,
          description: 'Maximum rows returned in this interactive call (1..200).',
        },
      },
    },
    validateArgs(args) {
      if (typeof args.operation !== 'string' || !args.operation.trim()) {
        return 'operation must be a non-empty exact operation name from describe_operation.';
      }
      if (args.parameters !== undefined && (typeof args.parameters !== 'object' || args.parameters === null || Array.isArray(args.parameters))) {
        return 'parameters must be a plain JSON object when provided.';
      }
      return null;
    },
    summarizeCall(args) {
      return typeof args.operation === 'string' && args.operation.trim()
        ? `Query operation: ${args.operation.trim()}`
        : 'Query structured operation';
    },
  }),
]);

/**
 * 校验 symbols 参数（数组或逗号分隔字符串）。
 * @param {unknown} symbols - 原始入参。
 * @param {number} maxCount - 最大标的数量。
 * @returns {string | null} 错误消息；合法时返回 null。
 */
function validateSymbolsArg(symbols, maxCount) {
  if (Array.isArray(symbols)) {
    const cleaned = symbols.filter((item) => typeof item === 'string' && item.trim().length > 0);
    if (cleaned.length === 0 || cleaned.length !== symbols.length) {
      return 'symbols array must contain non-empty string identifiers.';
    }
    if (cleaned.length > maxCount) {
      return `symbols supports at most ${maxCount} instruments per call.`;
    }
    return null;
  }
  if (typeof symbols === 'string') {
    const parts = symbols.split(',').map((item) => item.trim()).filter(Boolean);
    if (parts.length === 0) {
      return 'symbols string must contain at least one canonical symbol.';
    }
    if (parts.length > maxCount) {
      return `symbols supports at most ${maxCount} instruments per call.`;
    }
    return null;
  }
  return 'symbols must be a non-empty array of strings or comma-separated string.';
}

/**
 * 生成用于卡片标题的简短标的预览。
 * @param {unknown} symbols - 原始 symbols 参数。
 * @returns {string} 截断预览文本。
 */
function formatSymbolsPreview(symbols) {
  if (Array.isArray(symbols)) {
    const list = symbols.filter((item) => typeof item === 'string' && item.trim()).map((item) => item.trim());
    if (list.length === 0) return '';
    return list.length <= 3 ? list.join(', ') : `${list.slice(0, 3).join(', ')} (+${list.length - 3})`;
  }
  if (typeof symbols === 'string' && symbols.trim()) {
    const text = symbols.trim();
    return text.length <= 48 ? text : `${text.slice(0, 45)}...`;
  }
  return '';
}

/**
 * 将规范化工具输出渲染为模型友好的纯文本 ContentBlock 列表。
 * @param {unknown} value - execute 返回的规范化对象。
 * @returns {Array<{ type: 'text', text: string }>} 模型可见文本块。
 */
export function renderToolResult(value) {
  if (!value || typeof value !== 'object') {
    return [{ type: 'text', text: 'SparkData tool returned an empty result.' }];
  }
  const record = /** @type {Record<string, unknown>} */ (value);
  if (record.ok !== true) {
    const err = /** @type {Record<string, unknown> | undefined} */ (
      record.error && typeof record.error === 'object' ? record.error : undefined
    );
    const lines = [
      `SparkData error [${String(err?.code ?? 'UNKNOWN_ERROR')}] (${String(record.tool ?? 'unknown')}): ${String(err?.message ?? 'Request failed')}`,
    ];
    if (typeof err?.hint === 'string' && err.hint) {
      lines.push(`Hint: ${err.hint}`);
    }
    if (typeof err?.upgradeUrl === 'string' && err.upgradeUrl) {
      lines.push(`URL: ${err.upgradeUrl}`);
    }
    return [{ type: 'text', text: lines.join('\n') }];
  }

  /** @type {Record<string, unknown>} */
  const view = {};
  if (record.contractMeta !== undefined) {
    view.contract_meta = record.contractMeta;
  }
  view.data = record.data;
  return [{ type: 'text', text: JSON.stringify(view, null, 2) }];
}

/**
 * 构建单个 DSH ToolDefinition 对象。
 * @param {(typeof SPARKDATA_TOOL_SPECS)[number]} spec - 静态工具描述。
 * @param {Readonly<{ endpoint: string, timeoutMs: number, toolPrefix: string }>} config - 插件生效配置。
 * @param {{ callTool: (req: { mcpToolName: string, argumentsObject: Record<string, unknown>, requiresAuth: boolean, signal?: AbortSignal }) => Promise<Record<string, unknown>> }} client - MCP 客户端。
 * @returns {Record<string, unknown>} 符合 DSH ToolDefinition 契约的对象。
 */
export function buildToolDefinition(spec, config, client) {
  const registeredName = `${config.toolPrefix}${spec.mcpName}`;

  return {
    name: registeredName,
    description: spec.description,
    parameters: spec.parameters,
    host: 'independent',
    timeoutMs: config.timeoutMs,
    isConcurrencySafe() {
      return true;
    },
    output: {
      schema: TOOL_OUTPUT_SCHEMA,
      render(_args, value) {
        return renderToolResult(value);
      },
    },
    presentCall(args) {
      const safeArgs = args && typeof args === 'object' && !Array.isArray(args)
        ? /** @type {Record<string, unknown>} */ (args)
        : {};
      return {
        card: 'generic',
        kind: spec.cardKind,
        title: spec.summarizeCall(safeArgs),
        rawInput: safeArgs,
      };
    },
    presentResult(args, result) {
      const safeArgs = args && typeof args === 'object' && !Array.isArray(args)
        ? /** @type {Record<string, unknown>} */ (args)
        : {};
      const baseTitle = spec.summarizeCall(safeArgs);
      return {
        card: 'generic',
        title: result?.isError ? `${baseTitle} (error)` : baseTitle,
        content: Array.isArray(result?.content) ? result.content : [],
      };
    },
    async execute(args, exec) {
      const safeArgs = args && typeof args === 'object' && !Array.isArray(args)
        ? /** @type {Record<string, unknown>} */ (args)
        : {};

      if (spec.validateArgs) {
        const validationMessage = spec.validateArgs(safeArgs);
        if (validationMessage) {
          return pruneJson({
            ok: false,
            tool: spec.mcpName,
            mode: spec.requiresAuth ? 'authenticated' : 'public',
            error: {
              code: 'INVALID_ARGUMENTS',
              message: validationMessage,
              hint: `Check the input parameters for ${registeredName} and retry.`,
            },
            meta: {
              endpoint: config.endpoint,
              authenticated: false,
            },
          });
        }
      }

      return client.callTool({
        mcpToolName: spec.mcpName,
        argumentsObject: safeArgs,
        requiresAuth: spec.requiresAuth,
        signal: exec?.signal,
      });
    },
  };
}

/**
 * 向宿主 ctx.tools 注册全部 9 个 SparkData 只读量化数据工具。
 * @param {{
 *   ctx: Record<string, any>,
 *   config: Readonly<{ endpoint: string, apiKey: string, apiKeyEnvVar: string, timeoutMs: number, maxResponseBytes: number, toolPrefix: string }>,
 *   client: { callTool: (req: any) => Promise<Record<string, unknown>> },
 * }} options - 注册所需依赖。
 * @returns {string[]} 已注册的工具名称列表。
 */
export function registerSparkDataTools(options) {
  const { ctx, config, client } = options;
  const toolsService = ctx?.tools ?? ctx?.get?.('tools');
  if (!toolsService || typeof toolsService.register !== 'function') {
    ctx?.logger?.warn?.('sparkdata-market-data: ctx.tools service unavailable; skipping tool registration.');
    return [];
  }

  const registeredNames = [];
  for (const spec of SPARKDATA_TOOL_SPECS) {
    const definition = buildToolDefinition(spec, config, client);
    toolsService.register(definition);
    registeredNames.push(/** @type {string} */ (definition.name));
  }
  return registeredNames;
}
