/**
 * [INPUT]: 依赖 src/lib/model-brand 的规则表与匹配函数、src/assets/models 的图标键。
 * [OUTPUT]: 覆盖全部品牌规则、优先级、大小写、空值与真实模型名。
 * [POS]: 品牌识别的纯函数回归；规则顺序改错（比如 gpt 抢走 qwen）会在这里失败。
 * [PROTOCOL]: 增删品牌时同步补一条规则用例，并确认图标资源里有同名键。
 */

import { MODEL_ICONS } from '../src/assets/models';
import {
  MODEL_BRANDS,
  modelBrand,
  upstreamModel,
} from '../src/lib/model-brand';

describe('modelBrand', () => {
  it('每条规则都能命中最有代表性的型号名', () => {
    const cases: [string, string][] = [
      ['deepseek-v3.2', 'deepseek'],
      ['claude-sonnet-4-5', 'claude'],
      ['gpt-5', 'openai'],
      ['grok-4', 'grok'],
      ['kimi-k2', 'kimi'],
      ['qwen3-coder-480b', 'qwen'],
      ['MiniMax-M3', 'minimax'],
      ['GLM 5.3 Flash', 'zhipu'],
      ['hunyuan-turbo', 'hunyuan'],
      ['gemini-2.5-pro', 'gemini'],
      ['llama-3.1-405b', 'meta'],
      ['mistral-large', 'mistral'],
      ['doubao-seed-1.6', 'doubao'],
      ['ernie-4.5', 'wenxin'],
      ['baichuan2-13b', 'baichuan'],
      ['spark-4.0', 'spark'],
      ['step-2-16k', 'stepfun'],
      ['internlm2.5', 'internlm'],
      ['command-r-plus', 'cohere'],
      ['yi-34b', 'yi'],
    ];
    for (const [text, brand] of cases) {
      expect([text, modelBrand(text)]).toEqual([text, brand]);
    }
  });

  it('每条规则都有对应的图标资源', () => {
    for (const rule of MODEL_BRANDS) {
      expect(MODEL_ICONS[rule.key]).toBeDefined();
    }
    // 规则表与图标键集合一一对应，不多不少
    expect(MODEL_BRANDS.map(rule => rule.key).sort()).toEqual(
      Object.keys(MODEL_ICONS).sort(),
    );
  });

  it.each(['K2.5', 'k3.1', 'K3.0-preview', 'moonshotai/K2.5', 'k2.5-thinking'])(
    'Kimi 的上游型号 %s 使用 Kimi 品牌（T27）',
    model => expect(modelBrand(model)).toBe('kimi'),
  );

  it.each(['K4.1', 'K2x5', 'K2.50', 'AK2.5', 'K23.1', 'k3'])(
    '不把相似型号 %s 误判成 Kimi',
    model => expect(modelBrand(model)).toBeNull(),
  );

  it('同一品牌有多种写法', () => {
    expect(modelBrand('Anthropic Claude')).toBe('claude');
    expect(modelBrand('chatgpt-4o')).toBe('openai');
    expect(modelBrand('text-davinci-003')).toBe('openai');
    expect(modelBrand('moonshot-v1-128k')).toBe('kimi');
    expect(modelBrand('QwQ-32B')).toBe('qwen');
    expect(modelBrand('tongyi-qianwen')).toBe('qwen');
    expect(modelBrand('abab-chat')).toBe('minimax');
    expect(modelBrand('chatglm3-6b')).toBe('zhipu');
    expect(modelBrand('hy3-preview')).toBe('hunyuan');
    expect(modelBrand('gemma-3-27b')).toBe('gemini');
    expect(modelBrand('palm-2')).toBe('gemini');
    expect(modelBrand('meta-llama-3-8b')).toBe('meta');
    expect(modelBrand('mixtral-8x22b')).toBe('mistral');
    expect(modelBrand('codestral-2501')).toBe('mistral');
    expect(modelBrand('seed-oss-36b')).toBe('doubao');
    expect(modelBrand('wenxin-4.0')).toBe('wenxin');
    expect(modelBrand('xinghuo-4.0')).toBe('spark');
    expect(modelBrand('stepfun-pro')).toBe('stepfun');
    expect(modelBrand('intern-s1')).toBe('internlm');
    expect(modelBrand('command-a')).toBe('cohere');
    expect(modelBrand('xAI grok-3')).toBe('grok');
  });

  it('先命中更具体的规则：deepseek 先于 claude，gpt 不抢 qwen', () => {
    // 规则表有序，前面的规则先赢
    expect(modelBrand('deepseek-claude-hybrid')).toBe('deepseek');
    expect(modelBrand('claude-gpt-5')).toBe('claude');
    expect(modelBrand('kimi-qwen3')).toBe('kimi');
    expect(modelBrand('qwen-minimax-m3')).toBe('qwen');
    expect(modelBrand('glm-gemini')).toBe('zhipu');
    expect(modelBrand('hunyuan-llama')).toBe('hunyuan');

    // gpt 规则只认自己的写法，不会把 qwen / claude 认成 OpenAI
    expect(modelBrand('gpt-6')).toBe('openai');
    expect(modelBrand('qwen3-max')).toBe('qwen');
    expect(modelBrand('claude-opus-4')).toBe('claude');
  });

  it('大小写不敏感', () => {
    expect(modelBrand('DEEPSEEK-V3')).toBe('deepseek');
    expect(modelBrand('ClAuDe 4')).toBe('claude');
    expect(modelBrand('GPT-4O')).toBe('openai');
    expect(modelBrand('GlM-4.6')).toBe('zhipu');
  });

  it('空串、空白与未知名返回 null', () => {
    expect(modelBrand('')).toBeNull();
    expect(modelBrand('   ')).toBeNull();
    expect(modelBrand(undefined)).toBeNull();
    expect(modelBrand(null)).toBeNull();
    expect(modelBrand('acme-9000')).toBeNull();
    expect(modelBrand('内部模型 9000')).toBeNull();
  });

  it('覆盖应用里真实出现的模型名', () => {
    expect(modelBrand('deepseek-flash')).toBe('deepseek');
    expect(modelBrand('Deepseek Flash 直连')).toBe('deepseek');
    expect(modelBrand('Claude Mythos 5 掺水版')).toBe('claude');
    expect(modelBrand('GLM 5.3 Flash')).toBe('zhipu');
    expect(modelBrand('GPT 6 Luna')).toBe('openai');
    expect(modelBrand('Grok 4.6')).toBe('grok');
    expect(modelBrand('MiniMax-M3')).toBe('minimax');
  });

  it('OpenAI 的 o 系列只在开头算型号', () => {
    expect(modelBrand('o1-preview')).toBe('openai');
    expect(modelBrand('o3')).toBe('openai');
    expect(modelBrand('o4-mini')).toBe('openai');
    expect(modelBrand('pro1')).toBeNull();
  });
});

describe('upstreamModel', () => {
  it('剥掉服务端拼上的 @资源id', () => {
    expect(upstreamModel('model-1', 'claude-sonnet-4@model-1')).toBe(
      'claude-sonnet-4',
    );
    expect(upstreamModel('model-9', 'gpt-4o@model-9')).toBe('gpt-4o');
  });

  it('型号自带 @ 时只剥恰好等于 @资源id 的后缀', () => {
    // Vertex 的型号本身带 @001，不能被当成资源 id 后缀
    expect(upstreamModel('model-1', 'gemini-2.5-pro@001')).toBe(
      'gemini-2.5-pro@001',
    );
  });

  it('只给资源 id 或空值时原样返回', () => {
    expect(upstreamModel('model-1', 'model-1')).toBe('model-1');
    expect(upstreamModel('model-1', '')).toBe('');
    expect(upstreamModel('model-1', undefined)).toBe('');
  });

  it('剥完后缀能直接认出品牌', () => {
    expect(modelBrand(upstreamModel('model-1', 'deepseek-v3@model-1'))).toBe(
      'deepseek',
    );
  });
});
