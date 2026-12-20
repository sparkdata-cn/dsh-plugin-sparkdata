# @sparkdata/dsh-plugin-market-data

[中文说明](https://github.com/sparkdata-cn/dsh-plugin-sparkdata/blob/main/README.zh-CN.md) | [SparkData Website](https://spark-data.cn) | [API Reference](https://spark-data.cn/api-reference) | [Hosted MCP](https://spark-data.cn/mcp)

Read-only DeepSeek Harness (DSH) bundle plugin that registers **9 China A-share, index, ETF, and mutual fund market and financial data tools** backed by the stateless SparkData hosted Streamable HTTP MCP endpoint (`https://spark-data.cn/mcp`).

- **Zero runtime dependencies & zero install build scripts**: pure ESM JavaScript running on Node.js `>=20`, so `dsh plugin add` requires no `allowBuilds` approval.
- **Keyless trial out of the box**: 4 public read-only tools work immediately with no API key; configuring `SPARKDATA_API_KEY` unlocks all 9 tools across 8 launched modules (197 structured operations).
- **DSH-native tool semantics**: every tool declares `host: "independent"`, `isConcurrencySafe: () => true`, cooperative `AbortSignal` propagation, structured lossless JSON output for both Native and PTC execution modes, and replay-safe `presentCall` / `presentResult` renderers.
- **Credential & transport safeguards**: strictly read-only, rejects HTTP redirects (`redirect: "manual"`) so bearer tokens never leak across origins, bounds response memory size, and redacts secret tokens from all error output.

## Installation

Add the bundle directly to a DeepSeek Harness profile:

```sh
dsh plugin add @sparkdata/dsh-plugin-market-data
```

If pnpm's 24-hour release cooldown is active on a newly published release, install with an explicit version:

```sh
dsh plugin add @sparkdata/dsh-plugin-market-data@0.1.0
```

## Configuration

No configuration is required to test the 4 keyless public tools (`sparkdata_resolve_symbol`, `sparkdata_preview_public_daily_bars`, `sparkdata_search_data_catalog`, `sparkdata_describe_operation`).

To enable all 9 read-only tools, obtain a free API key at [https://spark-data.cn/auth?mode=signup](https://spark-data.cn/auth?mode=signup) and set the environment variable before launching DSH:

```sh
export SPARKDATA_API_KEY="spk_your_api_key_here"
```

Alternatively, override the row in your profile's `cordis.patch.yml`:

```yaml
- id: sparkdata-market-data
  name: "@sparkdata/dsh-plugin-market-data"
  config:
    endpoint: "https://spark-data.cn/mcp"
    apiKeyEnvVar: "SPARKDATA_API_KEY"
    timeoutMs: 30000
    maxResponseBytes: 2097152
    toolPrefix: "sparkdata_"
```

| Field | Type | Default | Description |
| --- | --- | --- | --- |
| `endpoint` | `string` | `https://spark-data.cn/mcp` | Hosted read-only MCP URL (`https://` required; plain `http://` allowed only for `localhost` / `127.0.0.1`). |
| `apiKey` | `string` | `""` | Optional SparkData API key or read-only OAuth token. Prefer `SPARKDATA_API_KEY` over storing plaintext keys in YAML files. |
| `apiKeyEnvVar` | `string` | `"SPARKDATA_API_KEY"` | Environment variable name read when `apiKey` is empty. |
| `timeoutMs` | `integer` | `30000` | Per-call timeout budget in milliseconds (`1000..120000`). |
| `maxResponseBytes` | `integer` | `2097152` | Maximum accepted response body size in bytes (`16384..4194304`). |
| `toolPrefix` | `string` | `"sparkdata_"` | Prefix prepended to the 9 tool names (`^[a-z0-9_]{0,24}$`). |

> Never paste plaintext API keys into agent chat prompts. Use environment variables or local profile configuration.

## Registered Tools (9 Read-Only Tools)

All tool names below use the default `sparkdata_` prefix:

### Keyless Public Tools (4)

| Tool Name | Purpose |
| --- | --- |
| `sparkdata_resolve_symbol` | Resolve a China A-share, index, ETF, or mutual fund Chinese name, alias, or 6-digit code into canonical `XSHG:` / `XSHE:` / `XBSE:` IDs (including collision disambiguation such as `000001`). |
| `sparkdata_preview_public_daily_bars` | List supported public demo instruments or read up to 120 unadjusted daily OHLCV bars from public snapshots. |
| `sparkdata_search_data_catalog` | Browse and search 197 launched operations across 8 modules (`basic`, `financial`, `valuation`, `capital`, `index_sector`, `fund`, `research`, `intraday`). |
| `sparkdata_describe_operation` | Inspect exact case-sensitive input and output schemas for one launched structured operation before calling `sparkdata_query_operation`. |

### Authenticated Read-Only Tools (5)

| Tool Name | Purpose |
| --- | --- |
| `sparkdata_get_latest_quotes` | Fetch latest normalized quote snapshots (volume in shares, turnover in CNY yuan) for 1..20 canonical A-share, ETF, or index symbols. |
| `sparkdata_get_market_bars` | Fetch normalized historical OHLCV bars (`1d` / `1w` / `1M`) with explicit adjustment (`raw` / `forward` / `backward`) for 1..10 symbols within a 730-day window (`<=200` rows per interactive call). |
| `sparkdata_get_index_constituents` | Query mainland China index constituents and weights with optional historical `end_date` (`<=200` rows). |
| `sparkdata_get_stock_industry` | Query industry classifications across 6 standards (Shenwan SW2021 6-digit codes, CSRC, CITIC, CSI, GICS, National Economy) for 1..20 A-share stocks. |
| `sparkdata_query_operation` | Execute a single-page read-only call (`<=200` rows) to any launched structured operation and return flat unpacked records alongside `contractMeta`. |

## Recommended Agent Workflow

1. Resolve ambiguous names or bare codes first with `sparkdata_resolve_symbol` (for example, bare `000001` matches both `XSHG:000001` Shanghai Composite Index and `XSHE:000001` Ping An Bank).
2. For financial statements, capital flow, valuation, fund, or research data, call `sparkdata_search_data_catalog` -> `sparkdata_describe_operation` -> `sparkdata_query_operation`.
3. Inspect `contractMeta` for explicit adjustment mode, currency, unit definitions, point-in-time notes, and truncation flags before running calculations.

## Development & Testing

```sh
npm test
```

## Related Links

- SparkData Home: [https://spark-data.cn](https://spark-data.cn)
- Pricing & Rate Tiers: [https://spark-data.cn/en/plans](https://spark-data.cn/en/plans)
- Data Catalog: [https://spark-data.cn/data](https://spark-data.cn/data)
- Service Status: [https://spark-data.cn/status](https://spark-data.cn/status)
- Examples & Agent Skill: [https://github.com/sparkdata-cn/sparkdata-examples](https://github.com/sparkdata-cn/sparkdata-examples)
- Local MCP Server (`sparkdata-mcp`): [https://github.com/sparkdata-cn/sparkdata-mcp](https://github.com/sparkdata-cn/sparkdata-mcp)

## Disclaimer & License

Market and financial data returned by SparkData is provided for research, software development, and personal quantitative analysis only and does not constitute investment advice.

Licensed under the [Apache License 2.0](https://github.com/sparkdata-cn/dsh-plugin-sparkdata/blob/main/LICENSE).
