// SparkData DSH 插件配置定义、Standard Schema v1 校验与安全脱敏工具。

/** 默认托管式只读 HTTP MCP 端点。 */
export const DEFAULT_ENDPOINT = 'https://spark-data.cn/mcp';

/** 默认单次请求超时（毫秒）。 */
export const DEFAULT_TIMEOUT_MS = 30000;

/** 默认单次响应体字节上限（2 MiB）。 */
export const DEFAULT_MAX_RESPONSE_BYTES = 2 * 1024 * 1024;

/** 默认工具名前缀（避免与用户已安装的其他插件工具重名）。 */
export const DEFAULT_TOOL_PREFIX = 'sparkdata_';

/** 读取环境变量凭据时默认查找的变量名。 */
export const DEFAULT_API_KEY_ENV_VAR = 'SPARKDATA_API_KEY';

/** 插件版本与客户端标识（与 package.json 保持一致）。 */
export const PLUGIN_VERSION = '0.1.0';
export const CLIENT_IDENTIFIER = `sparkdata-dsh-plugin/${PLUGIN_VERSION}`;

/** 默认配置对象（不可变）。 */
export const DEFAULTS = Object.freeze({
  endpoint: DEFAULT_ENDPOINT,
  apiKey: '',
  apiKeyEnvVar: DEFAULT_API_KEY_ENV_VAR,
  timeoutMs: DEFAULT_TIMEOUT_MS,
  maxResponseBytes: DEFAULT_MAX_RESPONSE_BYTES,
  toolPrefix: DEFAULT_TOOL_PREFIX,
});

const TOOL_PREFIX_PATTERN = /^[a-z0-9_]{0,24}$/;
const ENV_VAR_PATTERN = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const TOKEN_REDACTION_PATTERN = /(?<![A-Za-z0-9_])(?:spk|sda|sdr|sdd)_[A-Za-z0-9._-]{4,}/g;
const BEARER_REDACTION_PATTERN = /Bearer\s+[^\s"',;]+/gi;

/**
 * 判断主机名是否属于本地环回地址（仅允许本地调试/测试使用明文 http）。
 * @param {string} hostname - 解析后的主机名。
 * @returns {boolean} 是否为环回地址。
 */
function isLoopbackHost(hostname) {
  const lower = hostname.toLowerCase();
  return lower === '127.0.0.1' || lower === 'localhost' || lower === '[::1]' || lower === '::1';
}

/**
 * 校验并规范化 MCP 端点 URL。
 * @param {unknown} raw - 用户传入的 endpoint。
 * @param {string[]} issues - 错误信息收集器。
 * @returns {string} 合法端点地址。
 */
function validateEndpoint(raw, issues) {
  if (raw === undefined || raw === null || raw === '') {
    return DEFAULTS.endpoint;
  }
  if (typeof raw !== 'string') {
    issues.push('endpoint must be a string URL');
    return DEFAULTS.endpoint;
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return DEFAULTS.endpoint;
  }
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    issues.push('endpoint must be a valid absolute URL');
    return DEFAULTS.endpoint;
  }
  if (parsed.username || parsed.password) {
    issues.push('endpoint must not embed credentials in URL userinfo');
    return DEFAULTS.endpoint;
  }
  if (parsed.search || parsed.hash) {
    issues.push('endpoint must not include query parameters or fragments');
    return DEFAULTS.endpoint;
  }
  if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && isLoopbackHost(parsed.hostname))) {
    issues.push('endpoint must use https:// (plain http:// is allowed only for localhost/127.0.0.1)');
    return DEFAULTS.endpoint;
  }
  return parsed.toString();
}

/**
 * 校验正整数区间字段。
 * @param {unknown} raw - 原始输入。
 * @param {number} fallback - 默认值。
 * @param {number} min - 最小值（含）。
 * @param {number} max - 最大值（含）。
 * @param {string} field - 字段名。
 * @param {string[]} issues - 错误信息收集器。
 * @returns {number} 合法整数。
 */
function validateIntegerRange(raw, fallback, min, max, field, issues) {
  if (raw === undefined || raw === null || raw === '') {
    return fallback;
  }
  if (typeof raw !== 'number' || !Number.isFinite(raw) || !Number.isInteger(raw)) {
    issues.push(`${field} must be an integer between ${min} and ${max}`);
    return fallback;
  }
  if (raw < min || raw > max) {
    issues.push(`${field} must be between ${min} and ${max} (received ${raw})`);
    return fallback;
  }
  return raw;
}

/**
 * 校验可选字符串字段。
 * @param {unknown} raw - 原始输入。
 * @param {string} fallback - 默认值。
 * @param {string} field - 字段名。
 * @param {number} maxLength - 最大长度。
 * @param {string[]} issues - 错误信息收集器。
 * @returns {string} 裁剪后的字符串。
 */
function validateString(raw, fallback, field, maxLength, issues) {
  if (raw === undefined || raw === null) {
    return fallback;
  }
  if (typeof raw !== 'string') {
    issues.push(`${field} must be a string`);
    return fallback;
  }
  const trimmed = raw.trim();
  if (trimmed.length > maxLength) {
    issues.push(`${field} must be at most ${maxLength} characters`);
    return fallback;
  }
  return trimmed;
}

/**
 * 校验并规范化插件配置（实现 Standard Schema v1 校验语义）。
 * @param {unknown} input - 来自 cordis.patch.yml 的配置值。
 * @returns {{ value: Readonly<typeof DEFAULTS> } | { issues: Array<{ message: string }> }} 校验结果。
 */
export function validateConfig(input) {
  if (input !== undefined && input !== null && (typeof input !== 'object' || Array.isArray(input))) {
    return { issues: [{ message: 'config must be a plain object' }] };
  }

  const raw = /** @type {Record<string, unknown>} */ (input ?? {});
  const issues = [];

  const endpoint = validateEndpoint(raw.endpoint, issues);
  const apiKey = validateString(raw.apiKey, DEFAULTS.apiKey, 'apiKey', 512, issues);
  if (/[\r\n]/.test(apiKey)) {
    issues.push('apiKey must not contain newline characters');
  }

  const apiKeyEnvVar = validateString(raw.apiKeyEnvVar, DEFAULTS.apiKeyEnvVar, 'apiKeyEnvVar', 64, issues);
  if (apiKeyEnvVar && !ENV_VAR_PATTERN.test(apiKeyEnvVar)) {
    issues.push('apiKeyEnvVar must be a valid environment variable name (letters, digits, underscore)');
  }

  const timeoutMs = validateIntegerRange(raw.timeoutMs, DEFAULTS.timeoutMs, 1000, 120000, 'timeoutMs', issues);
  const maxResponseBytes = validateIntegerRange(
    raw.maxResponseBytes,
    DEFAULTS.maxResponseBytes,
    16 * 1024,
    4 * 1024 * 1024,
    'maxResponseBytes',
    issues,
  );

  const toolPrefix = validateString(raw.toolPrefix, DEFAULTS.toolPrefix, 'toolPrefix', 24, issues);
  if (!TOOL_PREFIX_PATTERN.test(toolPrefix)) {
    issues.push('toolPrefix must match ^[a-z0-9_]{0,24}$');
  }

  if (issues.length > 0) {
    return { issues: issues.map((message) => ({ message })) };
  }

  return {
    value: Object.freeze({
      endpoint,
      apiKey,
      apiKeyEnvVar: apiKeyEnvVar || DEFAULTS.apiKeyEnvVar,
      timeoutMs,
      maxResponseBytes,
      toolPrefix,
    }),
  };
}

/**
 * 校验配置并在非法时直接抛出 TypeError（符合 DSH 响亮失败原则）。
 * @param {unknown} input - 原始配置。
 * @returns {Readonly<typeof DEFAULTS>} 校验后的不可变配置。
 */
export function resolveConfig(input) {
  const result = validateConfig(input);
  if ('issues' in result) {
    const detail = result.issues.map((item) => `- ${item.message}`).join('\n');
    throw new TypeError(`Invalid @sparkdata/dsh-plugin-market-data config:\n${detail}`);
  }
  return result.value;
}

/**
 * 解析当前生效的只读凭据：优先使用显式 config.apiKey，其次回退环境变量。
 * @param {Readonly<typeof DEFAULTS>} config - 已校验的配置。
 * @param {NodeJS.ProcessEnv} [env] - 环境变量映射（便于单测注入）。
 * @returns {string} 去除 Bearer 前缀与空白后的纯令牌；无凭据时返回空字符串。
 */
export function resolveApiKey(config, env = process.env) {
  const explicit = typeof config.apiKey === 'string' ? config.apiKey.trim() : '';
  const fromEnv = !explicit && config.apiKeyEnvVar && env
    ? String(env[config.apiKeyEnvVar] ?? '').trim()
    : '';
  const token = explicit || fromEnv;
  if (!token) {
    return '';
  }
  const stripped = token.replace(/^Bearer(?:\s+|$)/i, '').trim();
  if (!stripped || /[\r\n]/.test(stripped)) {
    return '';
  }
  return stripped;
}

/**
 * 对错误文本与日志片段执行凭据脱敏，严禁回显任何明文令牌。
 * @param {string} text - 待脱敏文本。
 * @param {string} [secret] - 当前使用的令牌。
 * @returns {string} 脱敏后的安全文本。
 */
export function redactSecret(text, secret = '') {
  let out = String(text ?? '');
  if (secret) {
    out = out.split(secret).join('[REDACTED]');
  }
  out = out.replace(BEARER_REDACTION_PATTERN, 'Bearer [REDACTED]');
  out = out.replace(TOKEN_REDACTION_PATTERN, '[REDACTED_TOKEN]');
  return out;
}

/** 宿主 Cordis 使用的 Standard Schema v1 校验声明。 */
export const Config = Object.freeze({
  '~standard': Object.freeze({
    version: 1,
    vendor: '@sparkdata/dsh-plugin-market-data',
    validate: validateConfig,
  }),
});
