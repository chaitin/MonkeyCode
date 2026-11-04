/**
 * [INPUT]: 依赖 ModelFormScreen、store/models 的读写与 store/role 无关的纯表单状态。
 * [OUTPUT]: 覆盖上下文按 K 显示与提交、输出档位选择、旧值不在档位时的「当前」项、恢复默认。
 * [POS]: 模型表单的回归；单位换算错会把 200K 存成 200 token，模型直接不可用。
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
jest.mock('../src/store/models', () => ({
  saveModel: (...args: unknown[]) => mockSaveModel(...args),
  loadUserModel: jest.fn(),
  removeModel: jest.fn(),
}));

import ModelFormScreen from '../src/screens/ModelFormScreen';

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

async function render(): Promise<ReactTestRenderer.ReactTestRenderer> {
  let tree: ReactTestRenderer.ReactTestRenderer | null = null;
  await ReactTestRenderer.act(async () => {
    tree = ReactTestRenderer.create(
      <ModelFormScreen onBack={jest.fn()} onDone={jest.fn()} />,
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
    mockSaveModel.mockReset();
    mockSaveModel.mockResolvedValue({});
    return AsyncStorage.clear();
  });

  it('上下文按 K 输入，提交时乘回 1000', async () => {
    const tree = await render();
    expect(byTestID(tree, 'model-form-context').props.value).toBe('200');

    await fillRequired(tree);
    // 改值与点保存必须分两次 act：同一次里点保存拿到的是改值前的闭包
    await ReactTestRenderer.act(async () => {
      byTestID(tree, 'model-form-context').props.onChangeText('128.5');
    });
    await ReactTestRenderer.act(async () => {
      byTestID(tree, 'model-form-save').props.onPress();
      await flush();
    });

    expect(mockSaveModel).toHaveBeenCalledTimes(1);
    expect(mockSaveModel.mock.calls[0][1].contextWindow).toBe(128_500);
  });

  it('输出默认是 8K，能用滑块换到 32K', async () => {
    const tree = await render();
    // 滑块两端只剩刻度标签：档位按钮已去掉，点按钮与拖滑块是同一件事
    expect(texts(tree)).toEqual(expect.arrayContaining(['8K', '1000K']));
    expect(
      tree.root.findAll(node => node.props.testID === 'step-chip-32000'),
    ).toHaveLength(0);

    await fillRequired(tree);
    // 滑块是无障碍 adjustable：increment 一次进一档，8K → 16K → 32K
    for (let step = 0; step < 2; step += 1) {
      await ReactTestRenderer.act(async () => {
        const slider = tree.root.findAll(
          node =>
            node.props.accessibilityRole === 'adjustable' &&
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
    expect(mockSaveModel.mock.calls[0][1].maxOutputTokens).toBe(32_000);
  });

  it('上下文为 0 时在字段旁显示错误，修正后允许保存', async () => {
    const tree = await render();
    await fillRequired(tree);
    await ReactTestRenderer.act(async () => {
      byTestID(tree, 'model-form-context').props.onChangeText('0');
    });
    await ReactTestRenderer.act(async () => {
      byTestID(tree, 'model-form-save').props.onPress();
      await flush();
    });
    expect(mockSaveModel).not.toHaveBeenCalled();
    expect(texts(tree)).toContain('上下文窗口必须大于 0');
    await ReactTestRenderer.act(async () => {
      byTestID(tree, 'model-form-context').props.onChangeText('128');
    });
    expect(texts(tree)).not.toContain('上下文窗口必须大于 0');
    await ReactTestRenderer.act(async () => {
      byTestID(tree, 'model-form-save').props.onPress();
      await flush();
    });
    expect(mockSaveModel).toHaveBeenCalledTimes(1);
    expect(mockSaveModel.mock.calls[0][1].contextWindow).toBe(128_000);
  });
});
