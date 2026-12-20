import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';

import { resolveConfig } from '../lib/config.js';
import { combineSignals, createSparkDataClient, parseSseJsonRpc, pruneJson } from '../lib/mcp-client.js';

/** 启动临时本地环回 mock HTTP 服务器，并在回调结束后自动关闭。 */
async function withMockServer(handler, fn) {
  const server = http.createServer(handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const url = `http://127.0.0.1:${address.port}/mcp`;
  try {
    return await fn(url);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

test('pruneJson & parseSseJsonRpc handle edge cases cleanly', () => {
  const cyclic = { a: 1, badFn: () => {}, undef: undefined, nanVal: Number.NaN, infVal: Number.POSITIVE_INFINITY, negZero: -0, big: 42n, sym: Symbol('x') };
  cyclic.self = cyclic;
  const cleaned = /** @type {Record<string, unknown>} */ (pruneJson([cyclic, null, Number.NaN, true, 'ok', Symbol('y')]));
  assert.ok(Array.isArray(cleaned));
  assert.equal(cleaned[0].a, 1);
  assert.equal(Object.is(cleaned[0].negZero, 0), true);
  assert.equal(cleaned[0].big, '42');
  assert.equal(cleaned[0].self, '[Circular]');
  assert.equal('badFn' in cleaned[0], false);
  assert.equal('undef' in cleaned[0], false);
  assert.equal('nanVal' in cleaned[0], false);
  assert.equal(cleaned[1], null);
  assert.equal(cleaned[2], null);
  assert.equal(cleaned[5], null);

  const sse = [
    ': heartbeat',
    '',
    'event: message',
    'data: not-json',
    '',
    'event: message',
    'data: {"jsonrpc":"2.0","id":1,"result":{"content":[{"type":"text","text":"{\\"data\\":{\\"ok\\":1}}"}]}}',
    '',
    'data: [DONE]',
    '',
  ].join('\r\n');
  const parsed = parseSseJsonRpc(sse);
  assert.equal(parsed?.id, 1);
  assert.equal(parseSseJsonRpc('data: [DONE]\n\n'), null);
});

test('createSparkDataClient: calls public and authenticated tools over JSON & SSE and attaches client headers', async () => {
  /** @type {Array<{ headers: http.IncomingHttpHeaders, body: any }>} */
  const received = [];

  await withMockServer(
    (req, res) => {
      let body = '';
      req.on('data', (chunk) => {
        body += chunk;
      });
      req.on('end', () => {
        const parsed = JSON.parse(body);
        received.push({ headers: req.headers, body: parsed });

        if (parsed.params.name === 'resolve_symbol') {
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify({
            jsonrpc: '2.0',
            id: parsed.id,
            result: {
              isError: false,
              content: [{
                type: 'text',
                text: JSON.stringify({
                  contract_meta: { returned_rows: 1, truncated: false },
                  data: { resolved_instrument_id: 'XSHG:600519' },
                }),
              }],
            },
          }));
          return;
        }

        if (parsed.params.name === 'get_latest_quotes') {
          res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
          res.end(
            'event: message\n'
            + `data: ${JSON.stringify({
              jsonrpc: '2.0',
              id: parsed.id,
              result: {
                isError: false,
                structuredContent: { contract_meta: { currency: 'CNY' }, data: [{ symbol: 'XSHG:600519', close: 1500 }] },
              },
            })}\n\n`,
          );
          return;
        }

        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          jsonrpc: '2.0',
          id: parsed.id,
          result: {
            isError: false,
            content: [
              { type: 'text', text: '{"part":1}' },
              { type: 'text', text: 'plain-text-note' },
            ],
          },
        }));
      });
    },
    async (url) => {
      const keylessClient = createSparkDataClient({
        config: resolveConfig({ endpoint: url }),
        env: {},
      });

      const pubRes = await keylessClient.callTool({
        mcpToolName: 'resolve_symbol',
        argumentsObject: { query: '600519' },
        requiresAuth: false,
      });
      assert.equal(pubRes.ok, true);
      assert.equal(pubRes.mode, 'public');
      assert.deepEqual(pubRes.data, { resolved_instrument_id: 'XSHG:600519' });
      assert.deepEqual(pubRes.contractMeta, { returned_rows: 1, truncated: false });
      assert.equal(received[0].headers.authorization, undefined);
      assert.match(String(received[0].headers['x-sparkdata-client']), /^sparkdata-dsh-plugin\//);

      // 无 Key 调用受鉴权工具时本地快速返回 MISSING_API_KEY，不发网络请求
      const missingRes = await keylessClient.callTool({
        mcpToolName: 'get_latest_quotes',
        argumentsObject: { symbols: ['XSHG:600519'] },
        requiresAuth: true,
      });
      assert.equal(missingRes.ok, false);
      assert.equal(missingRes.error.code, 'MISSING_API_KEY');
      assert.equal(received.length, 1);

      // 带环境变量 Key 调用受鉴权工具走 SSE 并附带 Authorization 头
      const authedClient = createSparkDataClient({
        config: resolveConfig({ endpoint: url }),
        env: { SPARKDATA_API_KEY: 'spk_test_live_123456' },
      });
      const sseRes = await authedClient.callTool({
        mcpToolName: 'get_latest_quotes',
        argumentsObject: { symbols: ['XSHG:600519'] },
        requiresAuth: true,
      });
      assert.equal(sseRes.ok, true);
      assert.equal(sseRes.mode, 'authenticated');
      assert.equal(received[1].headers.authorization, 'Bearer spk_test_live_123456');
      assert.deepEqual(sseRes.data, [{ symbol: 'XSHG:600519', close: 1500 }]);

      // 多文本块响应解析
      const multiRes = await authedClient.callTool({
        mcpToolName: 'search_data_catalog',
        argumentsObject: {},
        requiresAuth: false,
      });
      assert.equal(multiRes.ok, true);
      assert.deepEqual(multiRes.data, [{ part: 1 }, 'plain-text-note']);
    },
  );
});

test('createSparkDataClient: blocks HTTP redirects, maps 401/403/413/429/500, JSON-RPC errors, MCP isError, and redacts secrets', async () => {
  await withMockServer(
    (req, res) => {
      let body = '';
      req.on('data', (chunk) => {
        body += chunk;
      });
      req.on('end', () => {
        const parsed = JSON.parse(body);
        const mode = parsed.params.arguments?.mode;
        if (mode === 'redirect') {
          res.writeHead(302, { Location: 'https://evil.example.com/steal' });
          res.end();
          return;
        }
        if (mode === '401') {
          res.writeHead(401, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: { message: 'Invalid token spk_secret_do_not_leak' } }));
          return;
        }
        if (mode === '403') {
          res.writeHead(403, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ detail: 'Module not entitled' }));
          return;
        }
        if (mode === '429_nested') {
          res.writeHead(429, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({
            jsonrpc: '2.0',
            id: parsed.id,
            error: {
              code: -32029,
              message: 'Too Many Requests',
              data: {
                error: {
                  code: 'rate_limit_exceeded',
                  message: 'Quota exceeded for sdr_nested_secret-1',
                  action_hint: 'Upgrade plan or wait 25s for sdr_nested_secret-1',
                  retry_after: 25,
                  upgrade_url: 'https://spark-data.cn/plans',
                },
              },
            },
          }));
          return;
        }
        if (mode === '413') {
          res.writeHead(413, { 'Content-Type': 'text/plain' });
          res.end('Payload too large');
          return;
        }
        if (mode === '429') {
          res.writeHead(429, { 'Content-Type': 'application/json', 'Retry-After': '12' });
          res.end(JSON.stringify({ message: 'Too many requests' }));
          return;
        }
        if (mode === '502') {
          res.writeHead(502, { 'Content-Type': 'text/plain' });
          res.end('');
          return;
        }
        if (mode === 'bad_json') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end('<html>not json</html>');
          return;
        }
        if (mode === 'rpc_error') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({
            jsonrpc: '2.0',
            id: parsed.id,
            error: { code: -32602, message: 'Bad params with Bearer spk_secret_do_not_leak' },
          }));
          return;
        }
        if (mode === 'mcp_error') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({
            jsonrpc: '2.0',
            id: parsed.id,
            result: {
              isError: true,
              content: [{
                type: 'text',
                text: JSON.stringify({
                  error: {
                    code: 'operation_not_found',
                    status: 404,
                    message: 'Unknown operation for token spk_secret_do_not_leak',
                    action_hint: 'Call search_data_catalog first.',
                    upgrade_url: 'https://spark-data.cn/plans',
                  },
                }),
              }],
            },
          }));
          return;
        }
        if (mode === 'oversize') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end('x'.repeat(25000));
          return;
        }
        if (mode === 'slow') {
          setTimeout(() => {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end('{}');
          }, 1500);
          return;
        }
        res.writeHead(400, { 'Content-Type': 'text/plain' });
        res.end('Bad request');
      });
    },
    async (url) => {
      const client = createSparkDataClient({
        config: resolveConfig({
          endpoint: url,
          apiKey: 'spk_secret_do_not_leak',
          timeoutMs: 1000,
          maxResponseBytes: 16384,
        }),
      });

      const redir = await client.callTool({ mcpToolName: 'resolve_symbol', argumentsObject: { mode: 'redirect' }, requiresAuth: false });
      assert.equal(redir.ok, false);
      assert.equal(redir.error.code, 'HTTP_REDIRECT_BLOCKED');

      const r401 = await client.callTool({ mcpToolName: 'resolve_symbol', argumentsObject: { mode: '401' }, requiresAuth: false });
      assert.equal(r401.error.code, 'UNAUTHORIZED');
      assert.ok(!JSON.stringify(r401).includes('spk_secret_do_not_leak'));

      const r403 = await client.callTool({ mcpToolName: 'resolve_symbol', argumentsObject: { mode: '403' }, requiresAuth: false });
      assert.equal(r403.error.code, 'FORBIDDEN');
      assert.equal(r403.error.upgradeUrl, 'https://spark-data.cn/plans');

      const r429Nested = await client.callTool({ mcpToolName: 'resolve_symbol', argumentsObject: { mode: '429_nested' }, requiresAuth: false });
      assert.equal(r429Nested.error.code, 'RATE_LIMIT_EXCEEDED');
      assert.equal(r429Nested.error.upgradeUrl, 'https://spark-data.cn/plans');
      assert.ok(!JSON.stringify(r429Nested).includes('sdr_nested_secret-1'));

      const r413 = await client.callTool({ mcpToolName: 'resolve_symbol', argumentsObject: { mode: '413' }, requiresAuth: false });
      assert.equal(r413.error.code, 'PAYLOAD_TOO_LARGE');

      const r429 = await client.callTool({ mcpToolName: 'resolve_symbol', argumentsObject: { mode: '429' }, requiresAuth: false });
      assert.equal(r429.error.code, 'RATE_LIMITED');
      assert.match(r429.error.hint, /12s/);

      const r502 = await client.callTool({ mcpToolName: 'resolve_symbol', argumentsObject: { mode: '502' }, requiresAuth: false });
      assert.equal(r502.error.code, 'UPSTREAM_HTTP_ERROR');

      const r400 = await client.callTool({ mcpToolName: 'resolve_symbol', argumentsObject: { mode: '400' }, requiresAuth: false });
      assert.equal(r400.error.code, 'HTTP_ERROR');

      const badJson = await client.callTool({ mcpToolName: 'resolve_symbol', argumentsObject: { mode: 'bad_json' }, requiresAuth: false });
      assert.equal(badJson.error.code, 'INVALID_JSONRPC_RESPONSE');

      const rpcErr = await client.callTool({ mcpToolName: 'resolve_symbol', argumentsObject: { mode: 'rpc_error' }, requiresAuth: false });
      assert.equal(rpcErr.error.code, 'JSONRPC_-32602');
      assert.ok(!JSON.stringify(rpcErr).includes('spk_secret_do_not_leak'));

      const mcpErr = await client.callTool({ mcpToolName: 'describe_operation', argumentsObject: { mode: 'mcp_error' }, requiresAuth: false });
      assert.equal(mcpErr.error.code, 'OPERATION_NOT_FOUND');
      assert.equal(mcpErr.error.httpStatus, 404);
      assert.equal(mcpErr.error.upgradeUrl, 'https://spark-data.cn/plans');
      assert.ok(!JSON.stringify(mcpErr).includes('spk_secret_do_not_leak'));

      const oversize = await client.callTool({ mcpToolName: 'resolve_symbol', argumentsObject: { mode: 'oversize' }, requiresAuth: false });
      assert.equal(oversize.error.code, 'RESPONSE_TOO_LARGE');

      const timedOut = await client.callTool({ mcpToolName: 'resolve_symbol', argumentsObject: { mode: 'slow' }, requiresAuth: false });
      assert.equal(timedOut.error.code, 'REQUEST_TIMEOUT');
    },
  );
});

test('createSparkDataClient: propagates caller AbortError faithfully and handles network error', async () => {
  const preAborted = new AbortController();
  preAborted.abort('cancelled by user');

  const client = createSparkDataClient({
    config: resolveConfig({ endpoint: 'http://127.0.0.1:9/mcp' }),
    fetchImpl: async (_url, init) => {
      await new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          const err = new Error('aborted in flight');
          err.name = 'AbortError';
          reject(err);
        });
      });
      throw new Error('unreachable');
    },
  });

  await assert.rejects(
    () => client.callTool({ mcpToolName: 'resolve_symbol', argumentsObject: { query: '000001' }, requiresAuth: false, signal: preAborted.signal }),
    (err) => err instanceof Error && err.name === 'AbortError' && err.message === 'cancelled by user',
  );

  const inFlightController = new AbortController();
  const customReason = new Error('caller stopped turn');
  customReason.name = 'AbortError';
  setTimeout(() => inFlightController.abort(customReason), 20);

  await assert.rejects(
    () => client.callTool({ mcpToolName: 'resolve_symbol', argumentsObject: { query: '000001' }, requiresAuth: false, signal: inFlightController.signal }),
    (err) => err === customReason,
  );

  const failingClient = createSparkDataClient({
    config: resolveConfig({ endpoint: 'https://spark-data.cn/mcp', apiKey: 'spk_net_secret_123456' }),
    fetchImpl: async () => {
      throw new Error('ECONNREFUSED for spk_net_secret_123456');
    },
  });
  const netErr = await failingClient.callTool({ mcpToolName: 'resolve_symbol', argumentsObject: { query: '000001' }, requiresAuth: false });
  assert.equal(netErr.ok, false);
  assert.equal(netErr.error.code, 'NETWORK_ERROR');
  assert.ok(!JSON.stringify(netErr).includes('spk_net_secret_123456'));

  // 覆盖非 Error 抛出、无 stream reader 响应、空响应文本及空 content 数组
  const stringThrowClient = createSparkDataClient({
    config: resolveConfig({ endpoint: 'https://spark-data.cn/mcp' }),
    fetchImpl: async () => {
      throw 'raw socket reset';
    },
  });
  const rawErr = await stringThrowClient.callTool({ mcpToolName: 'resolve_symbol', argumentsObject: { query: '000001' }, requiresAuth: false });
  assert.equal(rawErr.error.code, 'NETWORK_ERROR');
  assert.match(rawErr.error.message, /raw socket reset/);

  const noStreamClient = createSparkDataClient({
    config: resolveConfig({ endpoint: 'https://spark-data.cn/mcp', maxResponseBytes: 16384 }),
    fetchImpl: async () => /** @type {any} */ ({
      ok: true,
      status: 200,
      headers: new Headers({ 'content-type': 'application/json' }),
      body: null,
      async text() {
        return JSON.stringify({ jsonrpc: '2.0', id: 1, result: { isError: false, content: [] } });
      },
    }),
  });
  const emptyContent = await noStreamClient.callTool({ mcpToolName: 'resolve_symbol', argumentsObject: { query: '000001' }, requiresAuth: false });
  assert.equal(emptyContent.ok, true);
  assert.equal(emptyContent.data, null);

  const noStreamOversizeClient = createSparkDataClient({
    config: resolveConfig({ endpoint: 'https://spark-data.cn/mcp', maxResponseBytes: 16384 }),
    fetchImpl: async () => /** @type {any} */ ({
      ok: true,
      status: 200,
      headers: new Headers({ 'content-type': 'application/json' }),
      body: null,
      async text() {
        return 'y'.repeat(20000);
      },
    }),
  });
  const tooBig = await noStreamOversizeClient.callTool({ mcpToolName: 'resolve_symbol', argumentsObject: { query: '000001' }, requiresAuth: false });
  assert.equal(tooBig.error.code, 'RESPONSE_TOO_LARGE');

  const emptyTextBlockClient = createSparkDataClient({
    config: resolveConfig({ endpoint: 'https://spark-data.cn/mcp' }),
    fetchImpl: async () => /** @type {any} */ ({
      ok: true,
      status: 200,
      headers: new Headers({ 'content-type': 'application/json' }),
      body: null,
      async text() {
        return JSON.stringify({ jsonrpc: '2.0', id: 1, result: { isError: false, content: [{ type: 'text', text: '   ' }] } });
      },
    }),
  });
  const blankText = await emptyTextBlockClient.callTool({ mcpToolName: 'resolve_symbol', argumentsObject: { query: '000001' }, requiresAuth: false });
  assert.equal(blankText.ok, true);
  assert.equal(blankText.data, null);

  // 覆盖 Node 20.0-20.2 无 AbortSignal.any 降级路径与非整数 status / 非对象 contract_meta 防护
  const savedAny = AbortSignal.any;
  try {
    /** @type {any} */ (AbortSignal).any = undefined;
    const caller1 = new AbortController();
    const timeout1 = new AbortController();
    const fallback1 = combineSignals(caller1.signal, timeout1);
    caller1.abort('manual cancel');
    assert.equal(fallback1.signal.aborted, true);
    assert.equal(fallback1.signal.reason, 'manual cancel');
    fallback1.cleanup();

    const caller2 = new AbortController();
    caller2.abort('already aborted');
    const timeout2 = new AbortController();
    const fallback2 = combineSignals(caller2.signal, timeout2);
    assert.equal(fallback2.signal.aborted, true);
    assert.equal(fallback2.signal.reason, 'already aborted');
    fallback2.cleanup();
  } finally {
    /** @type {any} */ (AbortSignal).any = savedAny;
  }

  const edgeTypeClient = createSparkDataClient({
    config: resolveConfig({ endpoint: 'https://spark-data.cn/mcp' }),
    fetchImpl: async () => /** @type {any} */ ({
      ok: true,
      status: 200,
      headers: new Headers({ 'content-type': 'application/json' }),
      body: null,
      async text() {
        return JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          result: { isError: false, content: [{ type: 'text', text: JSON.stringify({ contract_meta: ['not-obj'], data: { ok: 1 } }) }] },
        });
      },
    }),
  });
  const edgeRes = await edgeTypeClient.callTool({ mcpToolName: 'resolve_symbol', argumentsObject: { query: '000001' }, requiresAuth: false });
  assert.equal(edgeRes.ok, true);
  assert.equal('contractMeta' in edgeRes, false);
});
