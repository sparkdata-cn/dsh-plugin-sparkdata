import assert from 'node:assert/strict';
import test from 'node:test';

import {
  Config,
  DEFAULTS,
  redactSecret,
  resolveApiKey,
  resolveConfig,
  validateConfig,
} from '../lib/config.js';

test('validateConfig: returns defaults for undefined, null, and empty object', () => {
  for (const input of [undefined, null, {}]) {
    const res = validateConfig(input);
    assert.ok('value' in res);
    assert.deepEqual(res.value, DEFAULTS);
  }
  assert.equal(Config['~standard'].version, 1);
  assert.equal(Config['~standard'].vendor, '@sparkdata/dsh-plugin-market-data');
  assert.ok('value' in Config['~standard'].validate({}));
});

test('validateConfig: accepts valid custom settings including loopback http', () => {
  const res = validateConfig({
    endpoint: 'http://127.0.0.1:8787/mcp',
    apiKey: '  spk_test_token_123456  ',
    apiKeyEnvVar: 'CUSTOM_KEY',
    timeoutMs: 15000,
    maxResponseBytes: 65536,
    toolPrefix: 'sd_',
  });
  assert.ok('value' in res);
  assert.equal(res.value.endpoint, 'http://127.0.0.1:8787/mcp');
  assert.equal(res.value.apiKey, 'spk_test_token_123456');
  assert.equal(res.value.apiKeyEnvVar, 'CUSTOM_KEY');
  assert.equal(res.value.timeoutMs, 15000);
  assert.equal(res.value.maxResponseBytes, 65536);
  assert.equal(res.value.toolPrefix, 'sd_');

  const emptyPrefix = resolveConfig({ endpoint: 'http://localhost:9000/mcp', toolPrefix: '' });
  assert.equal(emptyPrefix.toolPrefix, '');

  const ipv6Loopback = resolveConfig({ endpoint: 'http://[::1]:9000/mcp', endpointWhitespace: undefined });
  assert.equal(ipv6Loopback.endpoint, 'http://[::1]:9000/mcp');

  const blankEndpoint = resolveConfig({ endpoint: '   ', apiKeyEnvVar: '' });
  assert.equal(blankEndpoint.endpoint, DEFAULTS.endpoint);
  assert.equal(blankEndpoint.apiKeyEnvVar, DEFAULTS.apiKeyEnvVar);
});

test('validateConfig: rejects malformed config, non-https remote endpoint, userinfo, query, and out-of-range numbers', () => {
  assert.ok('issues' in validateConfig('not-an-object'));
  assert.ok('issues' in validateConfig([]));

  const badEndpointCases = [
    { endpoint: 123 },
    { endpoint: 'not-a-url' },
    { endpoint: 'http://spark-data.cn/mcp' },
    { endpoint: 'https://user:pass@spark-data.cn/mcp' },
    { endpoint: 'https://spark-data.cn/mcp?key=123' },
    { endpoint: 'https://spark-data.cn/mcp#frag' },
    { endpoint: 'ftp://spark-data.cn/mcp' },
  ];
  for (const cfg of badEndpointCases) {
    const res = validateConfig(cfg);
    assert.ok('issues' in res, `expected issues for ${JSON.stringify(cfg)}`);
  }

  const badFieldCases = [
    { apiKey: 123 },
    { apiKey: 'a'.repeat(513) },
    { apiKey: 'spk_abc\r\nX-Injected: 1' },
    { apiKeyEnvVar: '123INVALID' },
    { timeoutMs: '30000' },
    { timeoutMs: 500 },
    { timeoutMs: 999999 },
    { timeoutMs: 1000.5 },
    { maxResponseBytes: 1024 },
    { maxResponseBytes: 10 * 1024 * 1024 },
    { toolPrefix: 'Bad-Prefix!' },
    { toolPrefix: 'a'.repeat(25) },
  ];
  for (const cfg of badFieldCases) {
    const res = validateConfig(cfg);
    assert.ok('issues' in res, `expected issues for ${JSON.stringify(cfg)}`);
  }

  assert.throws(() => resolveConfig({ endpoint: 'http://example.com/mcp' }), TypeError);
});

test('resolveApiKey & redactSecret: handles priority, Bearer stripping, newline defense, and redaction', () => {
  const cfgDefault = resolveConfig({});
  assert.equal(resolveApiKey(cfgDefault, {}), '');
  assert.equal(resolveApiKey(cfgDefault, { SPARKDATA_API_KEY: 'Bearer spk_env_secret_987654' }), 'spk_env_secret_987654');
  assert.equal(resolveApiKey(cfgDefault, { SPARKDATA_API_KEY: 'spk_bad\nline' }), '');
  assert.equal(resolveApiKey(cfgDefault, { SPARKDATA_API_KEY: 'Bearer   ' }), '');

  const cfgExplicit = resolveConfig({ apiKey: 'Bearer spk_explicit_123456' });
  assert.equal(resolveApiKey(cfgExplicit, { SPARKDATA_API_KEY: 'spk_env_999999' }), 'spk_explicit_123456');

  const redacted = redactSecret(
    'Authorization: Bearer spk_explicit_123456 failed for sda_oauth_987654, sdr_refresh_token-, sdd_device.v1. and mycustomsecret',
    'mycustomsecret',
  );
  assert.ok(!redacted.includes('spk_explicit_123456'));
  assert.ok(!redacted.includes('sda_oauth_987654'));
  assert.ok(!redacted.includes('sdr_refresh_token-'));
  assert.ok(!redacted.includes('sdd_device.v1.'));
  assert.ok(!redacted.includes('mycustomsecret'));
  assert.ok(redacted.includes('[REDACTED]'));
  assert.ok(redacted.includes('[REDACTED_TOKEN]'));
});
