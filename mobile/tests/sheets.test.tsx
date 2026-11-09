/**
 * [INPUT]: 依赖 store/sheets 的请求状态与 ModelPicker 的触发按钮。
 * [OUTPUT]: 覆盖弹层请求的生命周期与「触发按钮只打开请求、不自己渲染 Modal」。
 * [POS]: T27 的回归；请求提前清空会让原生 sheet 在退场动画里变成空白。
 */

import React from 'react';
import { Keyboard, Text } from 'react-native';
import ReactTestRenderer from 'react-test-renderer';

jest.mock(
  'react-native-safe-area-context',
  () => require('react-native-safe-area-context/jest/mock').default,
);

import { ModelPicker } from '../src/components/ModelPicker';
import {
  closeSheet,
  openSheet,
  resetSheetsForTests,
  sheetRequest,
} from '../src/store/sheets';

beforeEach(() => {
  resetSheetsForTests();
});
afterEach(() => jest.restoreAllMocks());

describe('sheets store', () => {
  it('打开后能读到请求，关闭后清空', () => {
    openSheet({
      kind: 'model',
      current: 'm1',
      models: [],
      loading: false,
      onLoad: () => undefined,
      onSelect: () => undefined,
    });
    expect(sheetRequest()?.kind).toBe('model');
    closeSheet();
    expect(sheetRequest()).toBeNull();
  });

  it('后开的弹层覆盖先开的：不会叠两层', () => {
    openSheet({
      kind: 'model',
      current: null,
      models: [],
      loading: false,
      onLoad: () => undefined,
      onSelect: () => undefined,
    });
    openSheet({ kind: 'device', machineId: 'd1', onSelect: () => undefined });
    expect(sheetRequest()?.kind).toBe('device');
  });
});

describe('ModelPicker（T27）', () => {
  it('点触发器只提交弹层请求，自己不渲染面板', async () => {
    const onLoad = jest.fn();
    let tree: ReactTestRenderer.ReactTestRenderer;
    await ReactTestRenderer.act(async () => {
      tree = ReactTestRenderer.create(
        <ModelPicker
          current="m1"
          models={[]}
          loading={false}
          onLoad={onLoad}
          onSelect={jest.fn()}
        />,
      );
    });

    const trigger = tree!.root.find(
      node =>
        node.props.testID === 'model-picker-trigger' &&
        typeof node.props.onPress === 'function',
    );
    await ReactTestRenderer.act(async () => {
      trigger.props.onPress();
    });

    expect(onLoad).toHaveBeenCalled();
    expect(sheetRequest()).toMatchObject({ kind: 'model', current: 'm1' });
    // 面板由路由渲染，组件树里不该再有自绘的 sheet
    expect(
      tree!.root.findAll(node => node.props.testID === 'model-picker-sheet'),
    ).toHaveLength(0);
  });

  it('没有可用模型时触发按钮仍可点，文案是「选择模型」', async () => {
    let tree: ReactTestRenderer.ReactTestRenderer;
    await ReactTestRenderer.act(async () => {
      tree = ReactTestRenderer.create(
        <ModelPicker
          current={null}
          models={[]}
          loading={false}
          onLoad={() => undefined}
          onSelect={jest.fn()}
        />,
      );
    });
    const labels = tree!.root
      .findAllByType(Text)
      .flatMap(node => node.props.children)
      .filter((value: unknown) => typeof value === 'string');
    expect(labels).toContain('选择模型');
  });
});

it('clears input focus before publishing a model or device sheet request', () => {
  const dismiss = jest.spyOn(Keyboard, 'dismiss').mockImplementation(() => {
    expect(sheetRequest()).toBeNull();
  });
  openSheet({
    kind: 'model',
    current: null,
    models: [],
    loading: false,
    onLoad: jest.fn(),
    onSelect: jest.fn(),
  });
  expect(dismiss).toHaveBeenCalledTimes(1);
  expect(sheetRequest()?.kind).toBe('model');
  closeSheet();
  openSheet({ kind: 'device', machineId: 'm1', onSelect: jest.fn() });
  expect(dismiss).toHaveBeenCalledTimes(2);
  expect(sheetRequest()?.kind).toBe('device');
});
