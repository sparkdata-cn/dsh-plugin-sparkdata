// SparkData 托管式只读 HTTP MCP 零依赖客户端（Streamable HTTP / JSON-RPC 2.0）。

import { CLIENT_IDENTIFIER, redactSecret, resolveApiKey } from './config.js';

/** 免费注册与控制台入口（供缺 Key/鉴权错误提示使用）。 */
export const SIGNUP_URL = 'https://spark-data.cn/auth?mode=signup';
export const PLANS_URL = 'https://spark-data.cn/plans';
export const DOCS_URL = 'https://spark-data.cn/api-reference';

let nextRequestId = 1;

/**
 * 将任意值规范化为 DSH 工具注册表要求的无损 JSON 值。
 * 清理 undefined、函数、Symbol、NaN、Infinity，并将 -0 归零。
 * @param {unknown} value - 待清洗值。
 * @param {WeakSet<object>} [seen] - 防循环引用集合。
 * @returns {unknown} 无损 JSON 值。
 */
export function pruneJson(value, seen = new WeakSet()) {
  if (value === null) {
    return null;
  }
  const kind = typeof value;
  if (kind === 'string' || kind === 'boolean') {
    return value;
  }
  if (kind === 'number') {
    if (!Number.isFinite(value)) {
      return null;
    }
    return Object.is(value, -0) ? 0 : value;
  }
  if (kind === 'bigint') {
    return value.toString();
  }
  if (kind !== 'object') {
    return null;
  }
  const obj = /** @type {object} */ (value);
  if (seen.has(obj)) {
    return '[Circular]';
  }
  seen.add(obj);
  try {
    if (Array.isArray(obj)) {
      return obj.map((item) => pruneJson(item, seen));
    }
    /** @type {Record<string, unknown>} */
    const out = {};
    for (const [key, item] of Object.entries(obj)) {
      if (item === undefined || typeof item === 'function' || typeof item === 'symbol') {
        continue;
      }
      if (typeof item === 'number' && !Number.isFinite(item)) {
        continue;
      }
      out[key] = pruneJson(item, seen);
    }
    return out;
  } finally {
    seen.delete(obj);
  }
}

/**
 * 将外部已取消的 AbortSignal 原因规整为可透传的 AbortError。
 * 遵循 DSH 约定：调用方取消必须原样抛出 AbortError，不得吞成普通业务错误。
 * @param {AbortSignal} signal - 已触发取消的信号。
 * @returns {Error} 带 AbortError 名称或原始 reason 的错误对象。
 */
function toAbortError(signal) {
  const reason = signal.reason;
  if (reason instanceof Error) {
    return reason;
  }
  const message = typeof reason === 'string' && reason.trim()
    ? reason.trim()
    : 'Tool call aborted by caller';
  const err = new Error(message);
  err.name = 'AbortError';
  return err;
}

/**
 * 组合外部取消信号与本地超时控制器：
 * 在 Node >=20.3.0 使用原生 AbortSignal.any()；在 Node 20.0–20.2 自动降级为事件转发并在结束后解除监听。
 * @param {AbortSignal | undefined} callerSignal - 调用方传入的取消信号。
 * @param {AbortController} timeoutController - 本地超时控制器。
 * @returns {{ signal: AbortSignal, cleanup: () => void }} 组合后的信号与清理函数。
 */
export function combineSignals(callerSignal, timeoutController) {
  if (!callerSignal) {
    return { signal: timeoutController.signal, cleanup() {} };
  }
  if (typeof AbortSignal.any === 'function') {
    return {
      signal: AbortSignal.any([callerSignal, timeoutController.signal]),
      cleanup() {},
    };
  }
  const forwardAbort = () => {
    timeoutController.abort(callerSignal.reason);
  };
  if (callerSignal.aborted) {
    forwardAbort();
    return { signal: timeoutController.signal, cleanup() {} };
  }
  callerSignal.addEventListener('abort', forwardAbort, { once: true });
  return {
    signal: timeoutController.signal,
    cleanup() {
      callerSignal.removeEventListener('abort', forwardAbort);
    },
  };
}

/**
 * 解析 SSE（text/event-stream）响应中最后一条有效 JSON-RPC data 帧。
 * @param {string} rawText - SSE 原始文本。
 * @returns {Record<string, unknown> | null} 解析后的 JSON 对象。
 */
export function parseSseJsonRpc(rawText) {
  const normalized = rawText.replace(/\r\n/g, '\n');
  const events = normalized.split('\n\n');
  /** @type {Record<string, unknown> | null} */
  let lastPayload = null;
  for (const block of events) {
    const dataLines = [];
    for (const line of block.split('\n')) {
      if (line.startsWith('data:')) {
        dataLines.push(line.slice(5).trimStart());
      }
    }
    if (dataLines.length === 0) {
      continue;
    }
    const joined = dataLines.join('\n').trim();
    if (!joined || joined === '[DONE]') {
      continue;
    }
    try {
      const parsed = JSON.parse(joined);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        lastPayload = /** @type {Record<string, unknown>} */ (parsed);
      }
    } catch {
      // 忽略非 JSON 心跳或注释帧
    }
  }
  return lastPayload;
}

/**
 * 流式读取 HTTP 响应体，并在超过 maxBytes 时立即中止，防止超大响应导致 OOM。
 * @param {Response} response - Fetch 响应对象。
 * @param {number} maxBytes - 最大允许字节数。
 * @returns {Promise<{ ok: true, text: string, bytes: number } | { ok: false, bytes: number }>} 读取结果。
 */
async function readBoundedText(response, maxBytes) {
  if (!response.body || typeof response.body.getReader !== 'function') {
    const text = await response.text();
    const bytes = Buffer.byteLength(text, 'utf8');
    if (bytes > maxBytes) {
      return { ok: false, bytes };
    }
    return { ok: true, text, bytes };
  }

  const reader = response.body.getReader();
  const chunks = [];
  let totalBytes = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      if (!value) {
        continue;
      }
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        await reader.cancel().catch(() => {});
        return { ok: false, bytes: totalBytes };
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const merged = Buffer.concat(chunks.map((chunk) => Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength)));
  return { ok: true, text: merged.toString('utf8'), bytes: totalBytes };
}

/**
 * 按 HTTP 状态码构建清晰、可执行、零敏感泄露的故障提示。
 * @param {number} status - HTTP 状态码。
 * @param {string} rawMessage - 服务端或本地脱敏错误文本。
 * @param {string | null} retryAfter - Retry-After 响应头（若有）。
 * @returns {{ code: string, message: string, hint: string, httpStatus: number, upgradeUrl?: string }} 规范错误对象。
 */
function mapHttpError(status, rawMessage, retryAfter) {
  if (status === 401) {
    return {
      code: 'UNAUTHORIZED',
      message: rawMessage || 'Authentication failed or API key is missing/invalid.',
      hint: `Set SPARKDATA_API_KEY in your environment (or config.apiKey in cordis.patch.yml). Register a free API key at ${SIGNUP_URL}. Never paste plaintext keys into chat messages.`,
      httpStatus: status,
      upgradeUrl: SIGNUP_URL,
    };
  }
  if (status === 403) {
    return {
      code: 'FORBIDDEN',
      message: rawMessage || 'Your current plan does not include this operation or module.',
      hint: `Review active module entitlements and upgrade options at ${PLANS_URL}.`,
      httpStatus: status,
      upgradeUrl: PLANS_URL,
    };
  }
  if (status === 413) {
    return {
      code: 'PAYLOAD_TOO_LARGE',
      message: rawMessage || 'Request or hosted MCP response exceeded the size cap.',
      hint: 'Narrow the symbol list, date range, or limit (hosted MCP caps interactive results at <=200 rows and 256 KiB).',
      httpStatus: status,
    };
  }
  if (status === 429) {
    const retryNote = retryAfter ? ` Retry after ${retryAfter}s.` : ' Wait briefly and retry.';
    return {
      code: 'RATE_LIMITED',
      message: rawMessage || 'Rate limit exceeded for SparkData hosted MCP.',
      hint: `Too many requests.${retryNote} See rate tiers at ${PLANS_URL}.`,
      httpStatus: status,
      upgradeUrl: PLANS_URL,
    };
  }
  if (status >= 300 && status < 400) {
    return {
      code: 'HTTP_REDIRECT_BLOCKED',
      message: `Blocked HTTP ${status} redirect from MCP endpoint to protect credentials.`,
      hint: 'Use the canonical endpoint https://spark-data.cn/mcp directly without redirects.',
      httpStatus: status,
    };
  }
  return {
    code: status >= 500 ? 'UPSTREAM_HTTP_ERROR' : 'HTTP_ERROR',
    message: rawMessage || `SparkData MCP returned HTTP ${status}.`,
    hint: status >= 500
      ? 'SparkData service encountered a temporary error. Retry in a few seconds or check https://spark-data.cn/status.'
      : `Verify request parameters against ${DOCS_URL}.`,
    httpStatus: status,
  };
}

/**
 * 尝试把 MCP text 内容解析为 JSON 对象。
 * @param {string} text - 文本载荷。
 * @returns {unknown} 解析后的 JSON 对象；非 JSON 文本时返回原始字符串。
 */
function tryParseJsonText(text) {
  const trimmed = text.trim();
  if (!trimmed) {
    return null;
  }
  if (!(trimmed.startsWith('{') || trimmed.startsWith('['))) {
    return text;
  }
  try {
    return JSON.parse(trimmed);
  } catch {
    return text;
  }
}

/**
 * 从 MCP tools/call 结果的 content 数组中提取结构化载荷与原始文本。
 * @param {Record<string, unknown>} result - JSON-RPC result 对象。
 * @returns {{ parsed: unknown, rawText: string }} 提取结果。
 */
function extractMcpContent(result) {
  if (result.structuredContent !== undefined) {
    const rawText = typeof result.structuredContent === 'string'
      ? result.structuredContent
      : JSON.stringify(result.structuredContent);
    return { parsed: result.structuredContent, rawText };
  }
  const content = Array.isArray(result.content) ? result.content : [];
  const texts = [];
  for (const block of content) {
    if (block && typeof block === 'object' && block.type === 'text' && typeof block.text === 'string') {
      texts.push(block.text);
    }
  }
  const rawText = texts.join('\n');
  if (texts.length === 1) {
    return { parsed: tryParseJsonText(texts[0]), rawText };
  }
  if (texts.length > 1) {
    return { parsed: texts.map((item) => tryParseJsonText(item)), rawText };
  }
  return { parsed: null, rawText: '' };
}

/**
 * 创建 SparkData 托管式只读 HTTP MCP 客户端。
 * @param {{
 *   config: Readonly<{ endpoint: string, apiKey: string, apiKeyEnvVar: string, timeoutMs: number, maxResponseBytes: number, toolPrefix: string }>,
 *   fetchImpl?: typeof fetch,
 *   env?: NodeJS.ProcessEnv,
 * }} options - 客户端构造参数。
 */
export function createSparkDataClient(options) {
  const { config, fetchImpl = globalThis.fetch, env = process.env } = options;

  /**
   * 调用一个 SparkData MCP 只读工具。
   * @param {{
   *   mcpToolName: string,
   *   argumentsObject: Record<string, unknown>,
   *   requiresAuth: boolean,
   *   signal?: AbortSignal,
   * }} request - 工具调用参数。
   * @returns {Promise<Record<string, unknown>>} 规范化无损 JSON 结果。
   */
  async function callTool(request) {
    const { mcpToolName, argumentsObject, requiresAuth, signal } = request;

    if (signal?.aborted) {
      throw toAbortError(signal);
    }

    const token = resolveApiKey(config, env);
    if (requiresAuth && !token) {
      return /** @type {Record<string, unknown>} */ (pruneJson({
        ok: false,
        tool: mcpToolName,
        mode: 'authenticated',
        error: {
          code: 'MISSING_API_KEY',
          message: `Tool "${mcpToolName}" requires a SparkData API key or read-only OAuth token.`,
          hint: `Set ${config.apiKeyEnvVar} in your environment (or configure apiKey in your profile cordis.patch.yml). Free keys are available at ${SIGNUP_URL}. Without a key, you can test resolve_symbol, preview_public_daily_bars, search_data_catalog, and describe_operation. Never paste plaintext keys into chat.`,
          httpStatus: 401,
          upgradeUrl: SIGNUP_URL,
        },
        meta: {
          endpoint: config.endpoint,
          authenticated: false,
        },
      }));
    }

    const requestId = nextRequestId++;
    const payload = JSON.stringify({
      jsonrpc: '2.0',
      id: requestId,
      method: 'tools/call',
      params: {
        name: mcpToolName,
        arguments: argumentsObject,
      },
    });

    /** @type {Record<string, string>} */
    const headers = {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      'User-Agent': CLIENT_IDENTIFIER,
      'X-SparkData-Client': CLIENT_IDENTIFIER,
    };
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }

    const timeoutController = new AbortController();
    let timedOut = false;
    const timeoutHandle = setTimeout(() => {
      timedOut = true;
      timeoutController.abort(new Error(`Request timed out after ${config.timeoutMs}ms`));
    }, config.timeoutMs);

    const { signal: combinedSignal, cleanup: cleanupSignal } = combineSignals(signal, timeoutController);

    try {
      const response = await fetchImpl(config.endpoint, {
        method: 'POST',
        headers,
        body: payload,
        redirect: 'manual',
        signal: combinedSignal,
      });

      if (response.status >= 300 && response.status < 400) {
        return /** @type {Record<string, unknown>} */ (pruneJson({
          ok: false,
          tool: mcpToolName,
          mode: requiresAuth ? 'authenticated' : 'public',
          error: mapHttpError(response.status, '', null),
          meta: {
            endpoint: config.endpoint,
            authenticated: Boolean(token),
            httpStatus: response.status,
            requestId,
          },
        }));
      }

      const bodyResult = await readBoundedText(response, config.maxResponseBytes);
      if (!bodyResult.ok) {
        return /** @type {Record<string, unknown>} */ (pruneJson({
          ok: false,
          tool: mcpToolName,
          mode: requiresAuth ? 'authenticated' : 'public',
          error: {
            code: 'RESPONSE_TOO_LARGE',
            message: `MCP response exceeded configured maxResponseBytes (${config.maxResponseBytes} bytes).`,
            hint: 'Reduce limit, symbol count, or date range and retry.',
            httpStatus: response.status,
          },
          meta: {
            endpoint: config.endpoint,
            authenticated: Boolean(token),
            httpStatus: response.status,
            requestId,
          },
        }));
      }

      const contentType = String(response.headers?.get?.('content-type') ?? '').toLowerCase();
      const retryAfter = response.headers?.get?.('retry-after') ?? null;

      if (!response.ok) {
        const parsedErr = tryParseJsonText(bodyResult.text);
        let detail = bodyResult.text.slice(0, 400);
        /** @type {Record<string, unknown> | undefined} */
        let structuredInner;
        if (parsedErr && typeof parsedErr === 'object' && !Array.isArray(parsedErr)) {
          const record = /** @type {Record<string, unknown>} */ (parsedErr);
          const nested = /** @type {Record<string, unknown> | undefined} */ (
            record.error && typeof record.error === 'object' && !Array.isArray(record.error)
              ? record.error
              : undefined
          );
          const nestedData = /** @type {Record<string, unknown> | undefined} */ (
            nested?.data && typeof nested.data === 'object' && !Array.isArray(nested.data)
              ? nested.data
              : undefined
          );
          if (nestedData?.error && typeof nestedData.error === 'object' && !Array.isArray(nestedData.error)) {
            structuredInner = /** @type {Record<string, unknown>} */ (nestedData.error);
          }
          const candidate = structuredInner?.message ?? nested?.message ?? record.detail ?? record.message ?? record.title;
          if (typeof candidate === 'string' && candidate.trim()) {
            detail = candidate.trim();
          }
        }
        const effectiveRetryAfter = retryAfter
          ?? (structuredInner?.retry_after !== undefined && structuredInner?.retry_after !== null
            ? String(structuredInner.retry_after)
            : null);
        const mapped = mapHttpError(response.status, redactSecret(detail, token), effectiveRetryAfter);
        if (structuredInner) {
          if (typeof structuredInner.code === 'string' && structuredInner.code.trim()) {
            mapped.code = structuredInner.code.trim().toUpperCase();
          }
          const rawHint = typeof structuredInner.action_hint === 'string' && structuredInner.action_hint.trim()
            ? structuredInner.action_hint.trim()
            : typeof structuredInner.hint === 'string' && structuredInner.hint.trim()
              ? structuredInner.hint.trim()
              : '';
          if (rawHint) {
            mapped.hint = redactSecret(rawHint, token);
          }
          if (typeof structuredInner.upgrade_url === 'string' && structuredInner.upgrade_url.startsWith('https://')) {
            mapped.upgradeUrl = structuredInner.upgrade_url;
          }
        }
        return /** @type {Record<string, unknown>} */ (pruneJson({
          ok: false,
          tool: mcpToolName,
          mode: requiresAuth ? 'authenticated' : 'public',
          error: mapped,
          meta: {
            endpoint: config.endpoint,
            authenticated: Boolean(token),
            httpStatus: response.status,
            requestId,
          },
        }));
      }

      /** @type {Record<string, unknown> | null} */
      let rpcEnvelope = null;
      if (contentType.includes('text/event-stream')) {
        rpcEnvelope = parseSseJsonRpc(bodyResult.text);
      } else {
        const parsed = tryParseJsonText(bodyResult.text);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          rpcEnvelope = /** @type {Record<string, unknown>} */ (parsed);
        }
      }

      if (!rpcEnvelope) {
        return /** @type {Record<string, unknown>} */ (pruneJson({
          ok: false,
          tool: mcpToolName,
          mode: requiresAuth ? 'authenticated' : 'public',
          error: {
            code: 'INVALID_JSONRPC_RESPONSE',
            message: 'SparkData MCP returned a non-JSON-RPC response payload.',
            hint: 'Confirm endpoint points to https://spark-data.cn/mcp and retry.',
            httpStatus: response.status,
          },
          meta: {
            endpoint: config.endpoint,
            authenticated: Boolean(token),
            httpStatus: response.status,
            requestId,
          },
        }));
      }

      if (rpcEnvelope.error && typeof rpcEnvelope.error === 'object') {
        const rpcErr = /** @type {Record<string, unknown>} */ (rpcEnvelope.error);
        const errMessage = redactSecret(String(rpcErr.message ?? 'JSON-RPC error'), token);
        return /** @type {Record<string, unknown>} */ (pruneJson({
          ok: false,
          tool: mcpToolName,
          mode: requiresAuth ? 'authenticated' : 'public',
          error: {
            code: `JSONRPC_${String(rpcErr.code ?? 'ERROR')}`,
            message: errMessage,
            hint: `Verify tool arguments and schema via describe_operation or ${DOCS_URL}.`,
            httpStatus: response.status,
          },
          meta: {
            endpoint: config.endpoint,
            authenticated: Boolean(token),
            httpStatus: response.status,
            requestId,
          },
        }));
      }

      const rpcResult = rpcEnvelope.result && typeof rpcEnvelope.result === 'object' && !Array.isArray(rpcEnvelope.result)
        ? /** @type {Record<string, unknown>} */ (rpcEnvelope.result)
        : {};

      const { parsed, rawText } = extractMcpContent(rpcResult);

      if (rpcResult.isError === true) {
        const obj = parsed && typeof parsed === 'object' && !Array.isArray(parsed)
          ? /** @type {Record<string, unknown>} */ (parsed)
          : null;
        const inner = obj?.error && typeof obj.error === 'object' && !Array.isArray(obj.error)
          ? /** @type {Record<string, unknown>} */ (obj.error)
          : obj;
        const statusNum = Number.isInteger(inner?.status) ? /** @type {number} */ (inner.status) : response.status;
        const codeStr = typeof inner?.code === 'string' && inner.code.trim()
          ? inner.code.trim().toUpperCase()
          : 'MCP_TOOL_ERROR';
        const messageStr = redactSecret(
          typeof inner?.message === 'string' && inner.message.trim()
            ? inner.message.trim()
            : rawText || `SparkData MCP tool "${mcpToolName}" returned an error.`,
          token,
        );
        const hintStr = redactSecret(
          typeof inner?.action_hint === 'string' && inner.action_hint.trim()
            ? inner.action_hint.trim()
            : typeof inner?.hint === 'string' && inner.hint.trim()
              ? inner.hint.trim()
              : `Inspect operation schema with describe_operation or check ${DOCS_URL}.`,
          token,
        );
        const upgradeUrl = typeof inner?.upgrade_url === 'string' && inner.upgrade_url.startsWith('https://')
          ? inner.upgrade_url
          : undefined;

        return /** @type {Record<string, unknown>} */ (pruneJson({
          ok: false,
          tool: mcpToolName,
          mode: requiresAuth ? 'authenticated' : 'public',
          error: {
            code: codeStr,
            message: messageStr,
            hint: hintStr,
            httpStatus: statusNum,
            ...(upgradeUrl ? { upgradeUrl } : {}),
          },
          meta: {
            endpoint: config.endpoint,
            authenticated: Boolean(token),
            httpStatus: response.status,
            requestId,
            bytes: bodyResult.bytes,
          },
        }));
      }

      // 成功结果：若载荷包含 contract_meta 与 data 则结构化拆解，便于 DSH PTC 代码直接访问字段
      const parsedObj = parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? /** @type {Record<string, unknown>} */ (parsed)
        : null;
      const contractMeta = parsedObj
        && parsedObj.contract_meta
        && typeof parsedObj.contract_meta === 'object'
        && !Array.isArray(parsedObj.contract_meta)
        ? /** @type {Record<string, unknown>} */ (parsedObj.contract_meta)
        : undefined;
      const dataPayload = parsedObj && 'data' in parsedObj ? parsedObj.data : parsed;

      return /** @type {Record<string, unknown>} */ (pruneJson({
        ok: true,
        tool: mcpToolName,
        mode: requiresAuth ? 'authenticated' : 'public',
        ...(contractMeta ? { contractMeta } : {}),
        data: dataPayload,
        meta: {
          endpoint: config.endpoint,
          authenticated: Boolean(token),
          httpStatus: response.status,
          requestId,
          bytes: bodyResult.bytes,
        },
      }));
    } catch (error) {
      if (signal?.aborted) {
        throw toAbortError(signal);
      }
      if (timedOut) {
        return /** @type {Record<string, unknown>} */ (pruneJson({
          ok: false,
          tool: mcpToolName,
          mode: requiresAuth ? 'authenticated' : 'public',
          error: {
            code: 'REQUEST_TIMEOUT',
            message: `Request to SparkData MCP timed out after ${config.timeoutMs}ms.`,
            hint: 'Retry with a narrower date range or increase timeoutMs in cordis.patch.yml.',
          },
          meta: {
            endpoint: config.endpoint,
            authenticated: Boolean(token),
            requestId,
          },
        }));
      }
      const message = redactSecret(
        error instanceof Error ? error.message : String(error ?? 'Network request failed'),
        token,
      );
      return /** @type {Record<string, unknown>} */ (pruneJson({
        ok: false,
        tool: mcpToolName,
        mode: requiresAuth ? 'authenticated' : 'public',
        error: {
          code: 'NETWORK_ERROR',
          message: `Failed to reach SparkData MCP: ${message}`,
          hint: 'Check outbound HTTPS connectivity to https://spark-data.cn/mcp and retry.',
        },
        meta: {
          endpoint: config.endpoint,
          authenticated: Boolean(token),
          requestId,
        },
      }));
    } finally {
      clearTimeout(timeoutHandle);
      cleanupSignal();
    }
  }

  return Object.freeze({ callTool });
}
