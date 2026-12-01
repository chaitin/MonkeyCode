/**
 * [INPUT]: 依赖 ModelScreen、mock 的 store/models 目录与主题 provider。
 * [OUTPUT]: 覆盖模型列表渲染、归属徽标、编辑入口与添加入口。
 * [POS]: 模型配置页的界面回归；数据来自服务端目录，不再依赖设备在线。
 * 目录形状见 src/api/models 的 normalizeModelCatalog。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */

import React from 'react';

jest.mock(
  'react-native-safe-area-context',
  () => require('react-native-safe-area-context/jest/mock').default,
);

const mockModels = [
  {
    id: 'model-1',
    modelId: '',
    displayName: 'Claude Sonnet 4',
    protocol: 'anthropic',
    baseUrl: '',
    baseUrlKnown: false,
    apiKeyConfigured: false,
    contextWindow: 200_000,
    maxOutputTokens: 8192,
    supportsVision: true,
    supportsReasoning: false,
    ownership: 'system',
    ownerUserId: 'admin',
    mine: false,
  },
  {
    id: 'model-2',
    modelId: 'gpt-4o',
    displayName: '我的 GPT',
    protocol: 'openai_chat_completions',
    baseUrl: 'https://api.example.com/v1',
    baseUrlKnown: true,
    apiKeyConfigured: true,
    contextWindow: 128_000,
    maxOutputTokens: 4096,
    supportsVision: false,
    supportsReasoning: false,
    ownership: 'user',
    ownerUserId: 'user-1',
    mine: true,
  },
  {
    id: 'model-3',
    modelId: 'deepseek-v3',
    displayName: 'Claude Mythos 5 掺水版',
    protocol: 'openai_chat_completions',
    baseUrl: 'https://api.example.com/v1',
    baseUrlKnown: true,
    apiKeyConfigured: true,
    contextWindow: 32_000,
    maxOutputTokens: 4096,
    supportsVision: false,
    supportsReasoning: false,
    ownership: 'system',
    ownerUserId: 'admin',
    mine: false,
  },
];

const mockWritePolicy = { canWrite: true, hint: '', refresh: jest.fn() };
jest.mock('../src/store/settings', () => ({ ...jest.requireActual('../src/store/settings'), useMemberResourceWritePolicy: () => mockWritePolicy }));
jest.mock('../src/store/models', () => ({
  useModelCatalog: () => ({
    models: mockModels,
    loading: false,
    ready: true,
    error: null,
    reload: async () => undefined,
  }),
}));

import ReactTestRenderer from 'react-test-renderer';

import { ModelScreen } from '../src/screens/ModelScreen';
import { ThemeProvider } from '../src/ui/ThemeProvider';

let tree: ReactTestRenderer.ReactTestRenderer | null = null;

async function render(
  props: Partial<React.ComponentProps<typeof ModelScreen>> = {},
): Promise<React.ComponentProps<typeof ModelScreen>> {
  const handlers: React.ComponentProps<typeof ModelScreen> = {
    onBack: jest.fn(),
    onAdd: jest.fn(),
    onEdit: jest.fn(),
    ...props,
  };
  await ReactTestRenderer.act(async () => {
    tree = ReactTestRenderer.create(
      <ThemeProvider mode="dark" accent="ink" motionReduced>
        <ModelScreen {...handlers} />
      </ThemeProvider>,
    );
  });
  return handlers;
}

afterEach(() => {
  if (!tree) return;
  const current = tree;
  tree = null;
  ReactTestRenderer.act(() => {
    current.unmount();
  });
});

function texts(): string[] {
  return tree!.root
    .findAllByType(require('react-native').Text)
    .map(node => [node.props.children].flat().join(''));
}

function byTestId(id: string): ReactTestRenderer.ReactTestInstance[] {
  return tree!.root.findAll(node => node.props.testID === id);
}

/** 取一个真正带 onPress 的节点。 */
function pressable(id: string): ReactTestRenderer.ReactTestInstance {
  const found = byTestId(id).find(
    node => typeof node.props.onPress === 'function',
  );
  if (!found) throw new Error(`找不到可点击节点 ${id}`);
  return found;
}

describe('ModelScreen', () => {
  it('列出服务端目录并标出归属', async () => {
    await render();
    expect(texts()).toEqual(
      expect.arrayContaining(['Claude Sonnet 4', '我的 GPT', '系统', '我的']),
    );
    // 三组各自一张卡片，条数挂在各自组名右侧，不再是顶部一个「共 3 个」
    expect(texts()).toEqual(expect.arrayContaining(['1 个', '2 个']));
  });

  it('行首按上游型号显示品牌图标，认不出退回首字母', async () => {
    await render();

    /*
      图标的外层容器带 testID（品牌图是 View 里嵌 Image，回退是 View），
      所以按 testID 前缀收，不按 Image 类型收。
    */
    const ids = Array.from(
      new Set(
        tree!.root
          .findAll(node => typeof node.props.testID === 'string')
          .map(node => node.props.testID as string)
          .filter(id => id.startsWith('model-icon-')),
      ),
    );

    expect(ids.filter(id => id !== 'model-icon-fallback')).toHaveLength(2);
    /*
      model-1 没有上游型号，即使显示名叫「Claude Sonnet 4」也只能回退首字母：
      显示名是账号里随便起的，不能拿来判断厂商。
    */
    expect(byTestId('model-icon-fallback').length).toBeGreaterThan(0);
    expect(texts()).toContain('C');
    // model-2 的上游型号是 gpt-4o，命中 OpenAI 而不是显示名里的「我的 GPT」
    expect(ids).toContain('model-icon-openai');
    // model-3 显示名写着 Claude、上游却是 deepseek：必须按型号走，不能挂 Claude
    expect(byTestId('model-icon-deepseek').length).toBeGreaterThan(0);
    expect(byTestId('model-icon-claude')).toHaveLength(0);
  });

  it('只有自己的模型可点，点了进入编辑', async () => {
    const handlers = await render();
    const row = pressable('models-option-model-2');
    await ReactTestRenderer.act(async () => {
      row.props.onPress();
    });
    expect(handlers.onEdit).toHaveBeenCalledWith('model-2');

    const system = byTestId('models-option-model-1');
    expect(system[0].props.disabled).toBe(true);
  });

  it('提供添加入口', async () => {
    const handlers = await render();
    await ReactTestRenderer.act(async () => {
      pressable('models-add').props.onPress();
    });
    expect(handlers.onAdd).toHaveBeenCalled();
  });

  it('禁止创建模型时仍可从列表查看已有个人模型', async () => {
    mockWritePolicy.canWrite = false;
    try {
      await render();
      expect(byTestId('models-add')[0].props.disabled).toBe(true);
      expect(byTestId('models-option-model-2')[0].props.disabled).toBe(false);
    } finally { mockWritePolicy.canWrite = true; }
  });

  it('隐藏默认模型与思考强度', async () => {
    await render();
    expect(texts()).not.toEqual(
      expect.arrayContaining(['当前默认', '思考强度', '当前 中']),
    );
  });
});
