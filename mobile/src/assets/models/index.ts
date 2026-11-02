/**
 * [INPUT]: 依赖同目录下的品牌 PNG（由 scripts/generate-model-icons.mjs 生成）。
 * [OUTPUT]: 品牌键 → 图片资源。MODEL_ICONS 是彩色原版，MODEL_ICONS_DARK 是白色剪影。
 * [POS]: 模型行首图标的静态资源清单；App 运行时只读这里，不感知上游图标包。
 * [PROTOCOL]: 图标来自 @lobehub/icons-static-svg@1.95.1（MIT），`pnpm icons:models` 重新生成，不要手改。
 */

/** 彩色原版（浅色主题）。Metro 只认字面量 require，不能拼路径。 */
export const MODEL_ICONS = {
  baichuan: require('./baichuan.png'),
  claude: require('./claude.png'),
  cohere: require('./cohere.png'),
  deepseek: require('./deepseek.png'),
  doubao: require('./doubao.png'),
  gemini: require('./gemini.png'),
  grok: require('./grok.png'),
  hunyuan: require('./hunyuan.png'),
  internlm: require('./internlm.png'),
  kimi: require('./kimi.png'),
  meta: require('./meta.png'),
  minimax: require('./minimax.png'),
  mistral: require('./mistral.png'),
  openai: require('./openai.png'),
  qwen: require('./qwen.png'),
  spark: require('./spark.png'),
  stepfun: require('./stepfun.png'),
  wenxin: require('./wenxin.png'),
  yi: require('./yi.png'),
  zhipu: require('./zhipu.png'),
} as const;

/** 图标键：品牌识别结果只能是其中之一。 */
export type ModelBrandKey = keyof typeof MODEL_ICONS;

/** 白色剪影（深色主题），与 MODEL_ICONS 同键。 */
export const MODEL_ICONS_DARK = {
  baichuan: require('./baichuan-dark.png'),
  claude: require('./claude-dark.png'),
  cohere: require('./cohere-dark.png'),
  deepseek: require('./deepseek-dark.png'),
  doubao: require('./doubao-dark.png'),
  gemini: require('./gemini-dark.png'),
  grok: require('./grok-dark.png'),
  hunyuan: require('./hunyuan-dark.png'),
  internlm: require('./internlm-dark.png'),
  kimi: require('./kimi-dark.png'),
  meta: require('./meta-dark.png'),
  minimax: require('./minimax-dark.png'),
  mistral: require('./mistral-dark.png'),
  openai: require('./openai-dark.png'),
  qwen: require('./qwen-dark.png'),
  spark: require('./spark-dark.png'),
  stepfun: require('./stepfun-dark.png'),
  wenxin: require('./wenxin-dark.png'),
  yi: require('./yi-dark.png'),
  zhipu: require('./zhipu-dark.png'),
} as const;
