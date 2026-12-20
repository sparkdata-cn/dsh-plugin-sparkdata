import assert from 'node:assert/strict';
import test from 'node:test';

import {
  apply,
  Config,
  inject,
  name,
  registerSparkDataTools,
  renderToolResult,
  resolveConfig,
  SPARKDATA_TOOL_SPECS,
} from '../lib/index.js';

const EXPECTED_TOOLS = [
  'sparkdata_resolve_symbol',
  'sparkdata_preview_public_daily_bars',
  'sparkdata_search_data_catalog',
  'sparkdata_describe_operation',
  'sparkdata_get_latest_quotes',
  'sparkdata_get_market_bars',
  'sparkdata_get_index_constituents',
  'sparkdata_get_stock_industry',
  'sparkdata_query_operation',
];

test('plugin exports Cordis contract and apply() returns undefined while registering all 9 tools', () => {
  assert.equal(name, 'sparkdata-market-data');
  assert.deepEqual(inject, ['tools']);
  assert.equal(Config['~standard'].version, 1);
  assert.equal(SPARKDATA_TOOL_SPECS.length, 9);

  /** @type {Array<Record<string, any>>} */
  const registered = [];
  const ctx = {
    tools: {
      register(def) {
        registered.push(def);
        return () => {};
      },
    },
  };

  const ret = apply(ctx, {});
  assert.equal(ret, undefined);
  assert.deepEqual(
    registered.map((tool) => tool.name),
    EXPECTED_TOOLS,
  );

  for (const tool of registered) {
    assert.equal(tool.host, 'independent');
    assert.equal(tool.timeoutMs, 30000);
    assert.equal(tool.isConcurrencySafe({}), true);
    assert.equal(typeof tool.execute, 'function');
    assert.equal(typeof tool.output?.render, 'function');
    assert.equal(typeof tool.presentCall, 'function');
    assert.equal(typeof tool.presentResult, 'function');
  }
});

test('apply() throws loudly on invalid config and registerSparkDataTools degrades cleanly if tools service missing', () => {
  assert.throws(() => apply({ tools: { register() {} } }, { endpoint: 'http://insecure.example.com/mcp' }), TypeError);

  const warnings = [];
  const names = registerSparkDataTools({
    ctx: {
      get() {
        return undefined;
      },
      logger: {
        warn(msg) {
          warnings.push(msg);
        },
      },
    },
    config: resolveConfig({}),
    client: { callTool: async () => ({ ok: true }) },
  });
  assert.deepEqual(names, []);
  assert.equal(warnings.length, 1);
});

test('tool definitions validate arguments, dispatch to client, render outputs, and produce pure UI cards', async () => {
  /** @type {Array<any>} */
  const calls = [];
  const mockClient = {
    async callTool(req) {
      calls.push(req);
      return {
        ok: true,
        tool: req.mcpToolName,
        mode: req.requiresAuth ? 'authenticated' : 'public',
        contractMeta: { returned_rows: 1, truncated: false },
        data: { echo: req.argumentsObject },
        meta: { endpoint: 'https://spark-data.cn/mcp', authenticated: req.requiresAuth },
      };
    },
  };

  /** @type {Map<string, any>} */
  const byName = new Map();
  registerSparkDataTools({
    ctx: {
      get(key) {
        if (key === 'tools') {
          return {
            register(def) {
              byName.set(def.name, def);
            },
          };
        }
        return undefined;
      },
    },
    config: resolveConfig({ toolPrefix: 'sd_' }),
    client: mockClient,
  });
  assert.equal(byName.size, 9);

  // 本地入参拦截用例（覆盖全部校验分支）
  const badCases = [
    ['sd_resolve_symbol', { query: '   ' }],
    ['sd_describe_operation', { operation: '' }],
    ['sd_get_latest_quotes', { symbols: [] }],
    ['sd_get_latest_quotes', { symbols: ['XSHG:600519', ''] }],
    ['sd_get_latest_quotes', { symbols: Array.from({ length: 21 }, (_, i) => `XSHG:6000${String(i).padStart(2, '0')}`) }],
    ['sd_get_latest_quotes', { symbols: ' , ' }],
    ['sd_get_latest_quotes', { symbols: Array.from({ length: 21 }, (_, i) => `XSHG:6000${String(i).padStart(2, '0')}`).join(',') }],
    ['sd_get_latest_quotes', { symbols: 123 }],
    ['sd_get_market_bars', { symbols: ['XSHG:600519'], start_date: '', end_date: '2026-12-01' }],
    ['sd_get_market_bars', { symbols: ['XSHG:600519'], start_date: '2026-01-01', end_date: '' }],
    ['sd_get_market_bars', { symbols: Array.from({ length: 11 }, (_, i) => `XSHG:6000${String(i).padStart(2, '0')}`), start_date: '2026-01-01', end_date: '2026-12-01' }],
    ['sd_get_index_constituents', { index_code: '' }],
    ['sd_get_stock_industry', { symbols: '' }],
    ['sd_query_operation', { operation: '' }],
    ['sd_query_operation', { operation: 'FinancialStatement', parameters: [] }],
  ];

  for (const [toolName, args] of badCases) {
    const res = await byName.get(toolName).execute(args, {});
    assert.equal(res.ok, false, `expected validation error for ${toolName}`);
    assert.equal(res.error.code, 'INVALID_ARGUMENTS');
  }
  assert.equal(calls.length, 0);

  // 正常调用 + render + presentCall + presentResult 覆盖全部 9 个工具
  const validCases = [
    ['sd_resolve_symbol', { query: '000001' }],
    ['sd_preview_public_daily_bars', { symbol: 'XSHG:000001', limit: 5 }],
    ['sd_search_data_catalog', { module: 'financial', query: 'income' }],
    ['sd_describe_operation', { operation: 'FinancialStatement' }],
    ['sd_get_latest_quotes', { symbols: ['XSHG:600519', 'XSHE:000001', 'XSHG:600036', 'XSHE:300750'] }],
    ['sd_get_market_bars', { symbols: 'XSHG:000001', start_date: '2026-01-01', end_date: '2026-06-01', timeframe: '1w' }],
    ['sd_get_index_constituents', { index_code: 'XSHG:000300' }],
    ['sd_get_stock_industry', { symbols: 'XSHG:600036,XSHG:600519' }],
    ['sd_query_operation', { operation: 'FinancialStatement', parameters: { symbol: '600519.SH' } }],
  ];

  for (const [toolName, args] of validCases) {
    const tool = byName.get(toolName);
    const out = await tool.execute(args, {});
    assert.equal(out.ok, true);

    const blocks = tool.output.render(args, out);
    assert.equal(blocks.length, 1);
    assert.equal(blocks[0].type, 'text');
    assert.ok(blocks[0].text.includes('contract_meta'));

    const callCard = tool.presentCall(args);
    assert.equal(callCard.card, 'generic');
    assert.ok(callCard.title.length > 0);

    const fallbackCard = tool.presentCall(null);
    assert.equal(fallbackCard.card, 'generic');

    const okCard = tool.presentResult(args, { content: blocks, isError: false });
    assert.equal(okCard.card, 'generic');
    assert.ok(!okCard.title.endsWith('(error)'));

    const errCard = tool.presentResult(args, { content: blocks, isError: true });
    assert.ok(errCard.title.endsWith('(error)'));
  }
  assert.equal(calls.length, 9);

  // renderToolResult 错误与空值分支
  const emptyBlocks = renderToolResult(null);
  assert.match(emptyBlocks[0].text, /empty result/);
  const errBlocks = renderToolResult({
    ok: false,
    tool: 'get_latest_quotes',
    error: { code: 'MISSING_API_KEY', message: 'Key required', hint: 'Set SPARKDATA_API_KEY', upgradeUrl: 'https://spark-data.cn/auth?mode=signup' },
  });
  assert.match(errBlocks[0].text, /MISSING_API_KEY/);
  assert.match(errBlocks[0].text, /Hint: Set SPARKDATA_API_KEY/);
  assert.match(errBlocks[0].text, /https:\/\/spark-data\.cn\/auth\?mode=signup/);
});
