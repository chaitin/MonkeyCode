/**
 * [INPUT]: 依赖 ModelFormScreen、store/models 的读写与 store/role 无关的纯表单状态。
 * [OUTPUT]: 验证禁止修改时仍可删除个人模型。 覆盖协议下拉、新建默认值、Token 档位、旧模型精确数值保留，以及切换接入后的连接测试。
 * [POS]: 模型表单的回归；单位换算错会把 200K 存成 200 token，模型直接不可用。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */

import React from 'react';
import ReactTestRenderer from 'react-test-renderer';
import AsyncStorage from '@react-native-async-storage/async-storage';

jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest'),
);
jest.mock(
  'react-native-safe-area-context',
  () => require('react-native-safe-area-context/jest/mock').default,
);

const mockSaveModel = jest.fn();
const mockWritePolicy = { canWrite: true, hint: '', refresh: jest.fn() };
jest.mock('../src/store/settings', () => ({ useMemberResourceWritePolicy: () => mockWritePolicy }));
jest.mock('../src/store/models', () => ({
  saveModel: (...args: unknown[]) => mockSaveModel(...args),
  loadUserModel: jest.fn(),
  removeModel: jest.fn(),
  invalidateModelCatalog: jest.fn(),
  loadModelCatalog: jest.fn().mockResolvedValue(undefined),
}));

jest.mock('../src/api/settings', () => ({ requestSettings: jest.fn() }));

import { requestSettings } from '../src/api/settings';
import { setActiveMachineId } from '../src/store/ui';
import ModelFormScreen from '../src/screens/ModelFormScreen';
import { Slider } from 'heroui-native/slider';
import { Select } from 'heroui-native/select';
import { loadUserModel } from '../src/store/models';

async function flush(): Promise<void> {
  await ReactTestRenderer.act(async () => {
    await new Promise<void>(resolve => setTimeout(resolve, 0));
  });
}

function texts(tree: ReactTestRenderer.ReactTestRenderer): string[] {
  const out: string[] = [];
  const walk = (node: ReactTestRenderer.ReactTestInstance | string): void => {
    if (typeof node === 'string') {
      out.push(node);
      return;
    }
    for (const child of node.children) walk(child);
  };
  walk(tree.root);
  return out;
}

/**
 * 找到带 testID 的节点。
 *
 * findAll 会同时命中组件层与宿主层，回调和 value 都挂在组件层（先返回），
 * 所以取第一个即可；点按用 onPress、输入用 onChangeText。
 */
function byTestID(
  tree: ReactTestRenderer.ReactTestRenderer,
  testID: string,
): ReactTestRenderer.ReactTestInstance {
  const found = tree.root.findAll(item => item.props.testID === testID);
  if (found.length === 0) throw new Error(`找不到节点 ${testID}`);
  return found[0];
}

async function render(
  modelId?: string,
): Promise<ReactTestRenderer.ReactTestRenderer> {
  let tree: ReactTestRenderer.ReactTestRenderer | null = null;
  await ReactTestRenderer.act(async () => {
    tree = ReactTestRenderer.create(
      <ModelFormScreen
        modelId={modelId}
        onBack={jest.fn()}
        onDone={jest.fn()}
      />,
    );
    await flush();
  });
  return tree!;
}

/** 填完必填项，省得每次保存都被校验拦下。 */
async function fillRequired(
  tree: ReactTestRenderer.ReactTestRenderer,
): Promise<void> {
  await ReactTestRenderer.act(async () => {
    byTestID(tree, 'model-form-name').props.onChangeText('测试模型');
    byTestID(tree, 'model-form-upstream').props.onChangeText('claude-sonnet-4');
    byTestID(tree, 'model-form-base-url').props.onChangeText(
      'https://api.example.com/v1',
    );
    byTestID(tree, 'model-form-api-key').props.onChangeText('sk-test');
  });
}

describe('模型表单的单位与档位', () => {
  beforeEach(() => {
    jest.mocked(requestSettings).mockReset();
    mockSaveModel.mockReset();
    mockSaveModel.mockResolvedValue({});
    return AsyncStorage.clear();
  });

  it('上下文使用固定档位，按 1024 折算后提交完整 Token 数（T32）', async () => {
    const tree = await render();
    const context = byTestID(tree, 'model-form-context');
    expect(context.props.value).toBe(200_000);
    expect(context.props.steps).toContain(200_000);
    expect(texts(tree)).toContain((200_000).toLocaleString());

    await fillRequired(tree);
    // 改值与点保存必须分两次 act：同一次里点保存拿到的是改值前的闭包
    await ReactTestRenderer.act(async () => {
      byTestID(tree, 'model-form-context').props.onChange(2);
    });
    await ReactTestRenderer.act(async () => {
      byTestID(tree, 'model-form-save').props.onPress();
      await flush();
    });

    expect(mockSaveModel).toHaveBeenCalledTimes(1);
    expect(mockSaveModel.mock.calls[0][1].contextWindow).toBe(131_072);
  });

  it('输出默认是 32K，能用滑块换到 128K', async () => {
    const tree = await render();
    // 滑块两端只剩刻度标签：档位按钮已去掉，点按钮与拖滑块是同一件事
    expect(texts(tree)).toEqual(expect.arrayContaining(['32K', '384K', '1M']));
    expect(
      tree.root.findAll(node => node.props.testID === 'step-chip-32000'),
    ).toHaveLength(0);

    await fillRequired(tree);
    // 滑块是无障碍 adjustable：increment 一次进一档，32K → 64K → 128K
    for (let step = 0; step < 2; step += 1) {
      await ReactTestRenderer.act(async () => {
        const slider = tree.root.findAll(
          node =>
            node.props.accessibilityLabel === '最大输出 Token' &&
            typeof node.props.onAccessibilityAction === 'function',
        )[0];
        slider.props.onAccessibilityAction({
          nativeEvent: { actionName: 'increment' },
        });
      });
    }

    await ReactTestRenderer.act(async () => {
      byTestID(tree, 'model-form-save').props.onPress();
      await flush();
    });
    expect(mockSaveModel.mock.calls[0][1].maxOutputTokens).toBe(128_000);
  });

  it('拖动按对数位置吸附预设，不会生成任意 Token 值', async () => {
    const tree = await render();
    const context = byTestID(tree, 'model-form-context').findByType(Slider);
    const output = byTestID(tree, 'model-form-output').findByType(Slider);
    await ReactTestRenderer.act(async () => {
      // 128K is log2(128/32) / log2(1024/32) along the 1024-based context track.
      context.props.onChange(
        (Math.log2(128 / 32) / Math.log2(1024 / 32)) * 1000,
      );
      output.props.onChange((Math.log2(32 / 4) / Math.log2(384 / 4)) * 1000);
    });
    expect(byTestID(tree, 'model-form-context').props.value).toBe(131_072);
    expect(byTestID(tree, 'model-form-output').props.value).toBe(32_000);
    await ReactTestRenderer.act(async () => {
      context.props.onChange(1000);
      output.props.onChange(0);
    });
    // 最高档 1024K = 1M tokens
    expect(byTestID(tree, 'model-form-context').props.value).toBe(1_048_576);
    expect(byTestID(tree, 'model-form-output').props.value).toBe(4_000);
  });

  it('协议下拉选择随保存提交，不再提供获取型号或固定说明', async () => {
    const tree = await render();
    await fillRequired(tree);
    await ReactTestRenderer.act(async () =>
      byTestID(tree, 'model-form-protocol').findByType(Select).props.onValueChange({
        value: 'openai_responses',
        label: 'OpenAI Responses',
      }),
    );
    expect(texts(tree)).not.toContain('获取型号');
    expect(texts(tree)).not.toContain('通过当前选择的执行设备检查上游连接。');
    expect(texts(tree)).toEqual(
      expect.arrayContaining(['接入配置', '模型能力']),
    );
    await ReactTestRenderer.act(async () => {
      byTestID(tree, 'model-form-save').props.onPress();
      await flush();
    });
    expect(mockSaveModel.mock.calls[0][1]).toMatchObject({
      protocol: 'openai_responses', contextWindow: 200_000, maxOutputTokens: 32_000,
      supportsReasoning: true, reasoning: { supported_efforts: ['low', 'medium', 'high', 'xhigh'], default_effort: 'medium' },
    });
  });

  it('没有执行设备也可以保存账号模型的档位和默认值', async () => {
    const tree = await render();
    try {
      await fillRequired(tree);
      expect(byTestID(tree, 'model-form-reasoning').props.value).toBe(true);
      await ReactTestRenderer.act(async () => { byTestID(tree, 'model-form-default-effort').props.onChange('high'); });
      await ReactTestRenderer.act(async () => { byTestID(tree, 'model-form-effort-medium').props.onValueChange(false); });
      await ReactTestRenderer.act(async () => { byTestID(tree, 'model-form-reasoning').props.onValueChange(false); });
      await ReactTestRenderer.act(async () => { byTestID(tree, 'model-form-reasoning').props.onValueChange(true); });
      await ReactTestRenderer.act(async () => { byTestID(tree, 'model-form-save').props.onPress(); await flush(); });
      expect(mockSaveModel).toHaveBeenCalledWith(null, expect.objectContaining({ supportsReasoning: true, reasoning: {
        supported_efforts: ['low', 'high', 'xhigh'], default_effort: 'high',
      } }));
      expect(requestSettings).not.toHaveBeenCalled();
    } finally {
      await ReactTestRenderer.act(async () => { tree.unmount(); });
    }
  });

  it('切换接入后可立即重新测试，旧错误不会覆盖新结果', async () => {
    setActiveMachineId('machine-1');
    const tree = await render();
    try {
      await fillRequired(tree);
      let rejectOld!: (error: Error) => void;
      const request = jest.mocked(requestSettings);
      request.mockImplementationOnce(() => new Promise((_resolve, reject) => { rejectOld = reject; }));
      request.mockResolvedValueOnce({ ok: true });
      const probe = () => byTestID(tree, 'model-form-test-connection').props.onPress();
      let oldProbe!: Promise<void>;
      await ReactTestRenderer.act(async () => { oldProbe = probe(); });
      await ReactTestRenderer.act(async () => {
        byTestID(tree, 'model-form-base-url').props.onChangeText('HTTPS://new.example.com/v1');
      });
      expect(byTestID(tree, 'model-form-test-connection').props.disabled).toBe(false);
      await ReactTestRenderer.act(async () => { await probe(); });
      expect(request.mock.calls.at(-1)?.[2]).toMatchObject({ base_url: 'https://new.example.com/v1' });
      await ReactTestRenderer.act(async () => {
        rejectOld(new Error('旧连接失败'));
        await oldProbe;
      });
      expect(texts(tree)).toContain('连接成功');
      expect(texts(tree)).not.toContain('旧连接失败');
    } finally {
      await ReactTestRenderer.act(async () => { tree.unmount(); setActiveMachineId(null); });
    }
  });

  it('策略禁止修改时保留删除入口，提交不会写入模型', async () => {
    (loadUserModel as jest.Mock).mockResolvedValueOnce({ id: 'model-1', modelId: 'one', displayName: '模型', protocol: 'anthropic', baseUrl: 'https://model.example', contextWindow: 200_000, maxOutputTokens: 8192 });
    mockWritePolicy.canWrite = false;
    const tree = await render('model-1');
    try {
      expect(byTestID(tree, 'model-form-delete').props.disabled).toBe(false);
      expect(byTestID(tree, 'model-form-save').props.disabled).toBe(true);
      await ReactTestRenderer.act(async () => byTestID(tree, 'model-form-save').props.onPress());
      expect(mockSaveModel).not.toHaveBeenCalled();
    } finally {
      mockWritePolicy.canWrite = true;
      await ReactTestRenderer.act(async () => tree.unmount());
    }
  });

  it('详情未读到时禁止提交旧表单', async () => {
    (loadUserModel as jest.Mock).mockRejectedValueOnce(new Error('offline'));
    const tree = await render('model-1');
    try {
      expect(byTestID(tree, 'model-form-save').props.disabled).toBe(true);
      await ReactTestRenderer.act(async () => { byTestID(tree, 'model-form-save').props.onPress(); await flush(); });
      expect(mockSaveModel).not.toHaveBeenCalled();
    } finally {
      await ReactTestRenderer.act(async () => { tree.unmount(); });
    }
  });

  it('编辑非预设值时原样保存，包含非整 K 的上下文与输出', async () => {
    (loadUserModel as jest.Mock).mockResolvedValueOnce({
      id: 'model-1',
      displayName: '原模型',
      modelId: 'old-model',
      protocol: 'anthropic',
      baseUrl: 'https://api.example.com',
      contextWindow: 1_048_576,
      maxOutputTokens: 8192,
      supportsVision: false,
      supportsReasoning: true,
      reasoning: { supported_efforts: ['low', 'high'], default_effort: 'high' },
    });
    const tree = await render('model-1');
    expect(byTestID(tree, 'model-form-context').props.value).toBe(1_048_576);
    expect(byTestID(tree, 'model-form-output').props.value).toBe(8192);
    await ReactTestRenderer.act(async () => {
      byTestID(tree, 'model-form-save').props.onPress();
      await flush();
    });
    expect(mockSaveModel.mock.calls[0][1]).toMatchObject({
      supportsReasoning: undefined,
      reasoning: undefined,
      contextWindow: 1_048_576,
      maxOutputTokens: 8192,
    });
  });
});
