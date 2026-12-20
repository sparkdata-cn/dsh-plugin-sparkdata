// SparkData DeepSeek Harness 插件入口（零运行时依赖、纯只读托管式 HTTP MCP 桥接）。
//
// 生命周期约定：
// - apply() 显式返回 undefined，严格遵循 Cordis 插件契约（避免返回非 undefined 值触发 effect 校验异常）；
// - 所有工具注册均直接挂载在本次 apply 对应的 ctx.tools fiber 上，宿主卸载或热重载时自动释放。

import { Config, resolveConfig } from './config.js';
import { createSparkDataClient } from './mcp-client.js';
import { registerSparkDataTools } from './tools.js';

/** Cordis 插件标识名。 */
export const name = 'sparkdata-market-data';

/** 声明强依赖宿主 tools 服务。 */
export const inject = ['tools'];

/** 导出 Standard Schema v1 配置校验声明。 */
export { Config, resolveConfig, validateConfig, DEFAULTS, PLUGIN_VERSION } from './config.js';
export { createSparkDataClient, pruneJson, parseSseJsonRpc } from './mcp-client.js';
export { SPARKDATA_TOOL_SPECS, buildToolDefinition, registerSparkDataTools, renderToolResult } from './tools.js';

/**
 * Cordis 插件激活入口。
 * @param {Record<string, any>} ctx - DeepSeek Harness Cordis 上下文。
 * @param {unknown} [config] - 来自 cordis.patch.yml 的插件配置。
 * @returns {void} 严格返回 undefined。
 */
export function apply(ctx, config) {
  const resolved = resolveConfig(config);
  const client = createSparkDataClient({ config: resolved });
  registerSparkDataTools({ ctx, config: resolved, client });
}
