# @sparkdata/dsh-plugin-market-data

[English](https://github.com/sparkdata-cn/dsh-plugin-sparkdata/blob/main/README.md) | [SparkData 官网](https://spark-data.cn) | [在线文档](https://spark-data.cn/api-reference) | [托管式 HTTP MCP](https://spark-data.cn/mcp)

面向 DeepSeek Harness（DSH）的只读插件包：通过 SparkData 托管式无状态只读 HTTP MCP（`https://spark-data.cn/mcp`）直接注册 **9 个中国 A 股、指数、ETF 与公募基金行情及财务数据工具**。

- **零运行时依赖、零安装构建脚本**：纯 ESM JavaScript（Node.js `>=20`），通过 `dsh plugin add` 安装无需授权 `allowBuilds`。
- **开箱免 Key 试用**：4 个公开只读工具无需 API Key 即可直接调用；配置环境变量 `SPARKDATA_API_KEY` 后可解锁全部 9 个工具，覆盖 8 大已上线模块（197 个结构化数据操作）。
- **原生适配 DSH 工具契约**：全部工具声明 `host: "independent"`（跨宿主机独立运行）、`isConcurrencySafe: () => true`（支持并行批量取数）、协作式 `AbortSignal` 取消透传、无损 JSON 规范化输出（同时支持 Native 与 PTC 编程调用模式）以及纯函数 `presentCall` / `presentResult`。
- **传输与凭据安全防护**：严格只读、禁用跨站重定向（`redirect: "manual"`）防止 Bearer 令牌外泄、流式响应字节上限保护、错误文本自动对密钥脱敏。

## 安装

直接安装到 DeepSeek Harness profile：

```sh
dsh plugin add @sparkdata/dsh-plugin-market-data
```

若刚发布新版本处于 pnpm 24 小时冷却期，可显式指定版本号安装：

```sh
dsh plugin add @sparkdata/dsh-plugin-market-data@0.1.0
```

## 配置说明

不配置任何凭据即可直接使用 4 个免 Key 公开工具（`sparkdata_resolve_symbol`、`sparkdata_preview_public_daily_bars`、`sparkdata_search_data_catalog`、`sparkdata_describe_operation`）。

如需解锁全部 9 个只读工具，可前往 [https://spark-data.cn/auth?mode=signup](https://spark-data.cn/auth?mode=signup) 免费注册获取 API Key，并在启动 DSH 前设置环境变量：

```sh
export SPARKDATA_API_KEY="spk_your_api_key_here"
```

也可以在 profile 自己的 `cordis.patch.yml` 中覆写插件参数：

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

| 字段 | 类型 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `endpoint` | `string` | `https://spark-data.cn/mcp` | 托管式只读 HTTP MCP 地址（强制 `https://`，仅本机调试 `localhost` / `127.0.0.1` 放行 `http://`）。 |
| `apiKey` | `string` | `""` | 可选 SparkData API Key 或只读 OAuth 令牌。优先推荐使用环境变量 `SPARKDATA_API_KEY`，避免明文落入配置文件。 |
| `apiKeyEnvVar` | `string` | `"SPARKDATA_API_KEY"` | 当 `apiKey` 留空时读取的环境变量名。 |
| `timeoutMs` | `integer` | `30000` | 单次请求超时预算（毫秒，`1000..120000`）。 |
| `maxResponseBytes` | `integer` | `2097152` | 单次响应体最大允许字节数（`16384..4194304`）。 |
| `toolPrefix` | `string` | `"sparkdata_"` | 注册到 `ctx.tools` 的工具名前缀（需匹配 `^[a-z0-9_]{0,24}$`）。 |

> 请勿将明文 API Key 直接粘贴进与 Agent 的对话内容中，推荐始终通过环境变量配置。

## 注册的 9 个只读工具

以下名称均基于默认前缀 `sparkdata_`：

### 免 Key 公开只读工具（4 个）

| 工具名 | 功能说明 |
| --- | --- |
| `sparkdata_resolve_symbol` | 将中国 A 股、指数、ETF 或公募基金的中文简称、别名或 6 位代码解析为规范代码（`XSHG:` / `XSHE:` / `XBSE:`），自动提示 `000001` 等跨交易所重码消歧。 |
| `sparkdata_preview_public_daily_bars` | 留空列出公开演示标的，或传入演示标的读取最近最多 120 根不复权日线快照。 |
| `sparkdata_search_data_catalog` | 按模块、分类或关键词检索 8 大已上线模块（`basic`、`financial`、`valuation`、`capital`、`index_sector`、`fund`、`research`、`intraday`）共 197 个结构化数据操作。 |
| `sparkdata_describe_operation` | 查询单个已上线操作大小写敏感的精确入参、出参与契约说明（调用 `sparkdata_query_operation` 前必调）。 |

### 需 API Key 鉴权的只读工具（5 个）

| 工具名 | 功能说明 |
| --- | --- |
| `sparkdata_get_latest_quotes` | 批量获取 1..20 只规范标的的最新归一化行情快照（成交量单位为股，成交额单位为人民币元）。 |
| `sparkdata_get_market_bars` | 批量获取 1..10 只标的在 730 天窗口内的 `1d` / `1w` / `1M` 历史 K 线，显式声明复权口径（`raw` / `forward` / `backward`），单次交互返回 `<=200` 行。 |
| `sparkdata_get_index_constituents` | 查询境内指数成分股及权重，支持指定历史截面 `end_date`（`<=200` 行）。 |
| `sparkdata_get_stock_industry` | 查询 1..20 只 A 股在 6 套行业分类标准（申万 SW2021 6 位码、证监会、中信、中证、GICS、国民经济）下的归属。 |
| `sparkdata_query_operation` | 单页只读调用任意已上线结构化数据操作（`<=200` 行），返回平铺记录与 `contractMeta` 契约元数据。 |

## 推荐调用顺序

1. 遇到裸代码或中文简称时，先调用 `sparkdata_resolve_symbol` 确认唯一规范代码（例如裸 `000001` 会同时返回上证指数 `XSHG:000001` 与平安银行 `XSHE:000001`）。
2. 查询财务报表、资金流向、估值因子、基金或卖方研报数据时，遵循 `sparkdata_search_data_catalog` → `sparkdata_describe_operation` → `sparkdata_query_operation` 三步协议。
3. 计算前核对返回对象中的 `contractMeta`（复权口径、币种、单位、公告披露时点与截断标记）。

## 本地测试

```sh
npm test
```

## 相关链接

- SparkData 官网：[https://spark-data.cn](https://spark-data.cn)
- 套餐与速率档位：[https://spark-data.cn/pricing](https://spark-data.cn/pricing)
- 数据目录：[https://spark-data.cn/data](https://spark-data.cn/data)
- 服务状态页：[https://spark-data.cn/status](https://spark-data.cn/status)
- 公开示例与 Agent Skill：[https://github.com/sparkdata-cn/sparkdata-examples](https://github.com/sparkdata-cn/sparkdata-examples)
- 本地 MCP 服务（`sparkdata-mcp`）：[https://github.com/sparkdata-cn/sparkdata-mcp](https://github.com/sparkdata-cn/sparkdata-mcp)

## 免责声明与开源许可

本插件返回的市场与财务数据仅供投研学习、软件开发与个人量化研究使用，不构成任何投资建议。

本项目基于 [Apache License 2.0](https://github.com/sparkdata-cn/dsh-plugin-sparkdata/blob/main/LICENSE) 协议开源。
