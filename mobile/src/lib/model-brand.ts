/**
 * [INPUT]: 依赖 src/assets/models 生成好的品牌图标键。
 * [OUTPUT]: 提供「型号名 → 品牌」的匹配函数 modelBrand(text)。
 * [POS]: 模型展示的纯映射；图标资源与键名由生成脚本维护，这里只管规则顺序。
 * [PROTOCOL]: 规则表有序，先写更具体的厂商；增删品牌要与 scripts/generate-model-icons.mjs 的 ICONS 对齐。
 */

import type { ModelBrandKey } from '../assets/models';

/** 型号名里的品牌线索。数组有序，先写更具体的规则。 */
export const MODEL_BRANDS: readonly {
  pattern: RegExp;
  key: ModelBrandKey;
  name: string;
}[] = [
  { pattern: /deepseek/i, key: 'deepseek', name: 'DeepSeek' },
  { pattern: /claude|anthropic/i, key: 'claude', name: 'Claude' },
  {
    pattern: /gpt|openai|chatgpt|davinci|babbage|^o[1-9](?:[-.]|$)/i,
    key: 'openai',
    name: 'OpenAI',
  },
  { pattern: /grok|\bxai\b/i, key: 'grok', name: 'Grok' },
  { pattern: /kimi|moonshot|\bk[23]\.\d\b/i, key: 'kimi', name: 'Kimi' },
  { pattern: /qwen|qwq|tongyi/i, key: 'qwen', name: 'Qwen' },
  { pattern: /minimax|\babab\b/i, key: 'minimax', name: 'MiniMax' },
  { pattern: /glm|zhipu|chatglm/i, key: 'zhipu', name: 'GLM' },
  { pattern: /hunyuan|^hy\d/i, key: 'hunyuan', name: 'Hunyuan' },
  { pattern: /gemini|gemma|palm/i, key: 'gemini', name: 'Gemini' },
  { pattern: /llama|meta-/i, key: 'meta', name: 'Llama' },
  { pattern: /mistral|mixtral|codestral/i, key: 'mistral', name: 'Mistral' },
  { pattern: /doubao|seed-/i, key: 'doubao', name: 'Doubao' },
  { pattern: /ernie|wenxin/i, key: 'wenxin', name: 'ERNIE' },
  { pattern: /baichuan/i, key: 'baichuan', name: 'Baichuan' },
  { pattern: /spark|xinghuo/i, key: 'spark', name: 'Spark' },
  { pattern: /\bstep-|stepfun/i, key: 'stepfun', name: 'StepFun' },
  { pattern: /internlm|intern-/i, key: 'internlm', name: 'InternLM' },
  { pattern: /command-[ar]|cohere/i, key: 'cohere', name: 'Cohere' },
  { pattern: /(?:^|[^a-z])yi-/i, key: 'yi', name: 'Yi' },
];

/**
 * 按型号名猜品牌。
 *
 * 传上游型号而不是显示名：显示名是用户自己起的（「我的 GPT」「Deepseek Flash 直连」），
 * 只有上游型号才可靠地指向厂商。认不出返回 null，由调用方退回首字母方块。
 */
export function modelBrand(
  text: string | undefined | null,
): ModelBrandKey | null {
  if (!text) return null;
  const match = MODEL_BRANDS.find(brand => brand.pattern.test(text));
  return match ? match.key : null;
}

/**
 * 从服务端目录的 `model` 字段取出「上游型号」。
 *
 * 这个字段有三种历史取值：资源 id、上游型号、`上游型号@资源id`。
 * 拼了后缀的那版必须剥掉，否则 `deepseek-v3@model-7` 里虽然是 deepseek，
 * 但 `@model-7` 会让规则匹配之外的逻辑（去重、显示）拿到脏值。
 *
 * 型号本身含 `@` 的情况（Vertex 的 `gemini-2.5-pro@001`）不受影响：
 * 只有后缀恰好等于 `@` + 资源 id 时才剥。
 */
export function upstreamModel(
  id: string,
  model: string | undefined | null,
): string {
  const value = (model ?? '').trim();
  if (!value) return '';
  const suffix = `@${id}`;
  if (value.length > suffix.length && value.endsWith(suffix)) {
    return value.slice(0, -suffix.length);
  }
  // 服务端只给资源 id 时没有型号可剥，原样返回；这种值通常认不出品牌，会退回首字母
  return value;
}
