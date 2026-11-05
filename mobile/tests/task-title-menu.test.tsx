import React from 'react';
import Renderer, { act } from 'react-test-renderer';
import { Keyboard, Text, TextInput } from 'react-native';
import { TaskTitleMenu } from '../src/components/TaskTitleMenu';
import { NativeTitleContextMenu } from '../src/components/NativeTitleContextMenu';
import { renameSessionTitle } from '../src/store/chat';
import { sessionTitleSource } from '../src/store/sessions';
import { SettingsScope } from '../src/ui/settings/controls';

jest.mock('../src/store/chat', () => ({
  ...jest.requireActual('../src/store/chat'),
  renameSessionTitle: jest.fn(),
}));
jest.mock('../src/store/sessions', () => ({
  ...jest.requireActual('../src/store/sessions'),
  sessionTitleSource: jest.fn(),
}));
jest.mock('../src/ui/toast', () => ({ showToast: jest.fn() }));
let tree: Renderer.ReactTestRenderer;
const view = (sessionId = 's1') => (
  <SettingsScope>
    <TaskTitleMenu machineId="m1" sessionId={sessionId} title="原有标题">
      <Text>原有标题</Text>
    </TaskTitleMenu>
  </SettingsScope>
);
const control = (id: string) =>
  tree.root.findAll(
    node =>
      node.props.testID === id && typeof node.props.onPress === 'function',
  )[0];
const input = () => tree.root.findByType(TextInput);
async function open() {
  await act(async () => {
    tree = Renderer.create(view());
  });
  await act(async () =>
    tree.root.findByType(NativeTitleContextMenu).props.onAction('rename'),
  );
}
beforeEach(() => {
  jest.clearAllMocks();
  (renameSessionTitle as jest.Mock).mockResolvedValue(undefined);
});
afterEach(async () => {
  if (tree) await act(async () => tree.unmount());
});
it('改名预填、限制长度，取消不写服务端', async () => {
  await open();
  expect(input().props.value).toBe('原有标题');
  expect(input().props.maxLength).toBe(120);
  await act(async () => control('rename-title-cancel').props.onPress());
  expect(renameSessionTitle).not.toHaveBeenCalled();
  expect(tree.root.findAllByType(TextInput)).toHaveLength(0);
});
it('空白不能保存；双击只提交一次；成功后关闭', async () => {
  let finish!: () => void;
  (renameSessionTitle as jest.Mock).mockImplementation(
    () =>
      new Promise<void>(resolve => {
        finish = resolve;
      }),
  );
  await open();
  await act(async () => input().props.onChangeText('  '));
  expect(control('rename-title-save').props.disabled).toBe(true);
  await act(async () => input().props.onChangeText('  海报设计  '));
  await act(async () => {
    control('rename-title-save').props.onPress();
    control('rename-title-save').props.onPress();
  });
  expect(renameSessionTitle).toHaveBeenCalledTimes(1);
  expect(renameSessionTitle).toHaveBeenCalledWith('m1', 's1', '海报设计');
  await act(async () => finish());
  expect(tree.root.findAllByType(TextInput)).toHaveLength(0);
});
it('保存失败保留输入并可重试', async () => {
  (renameSessionTitle as jest.Mock).mockRejectedValue(new Error('offline'));
  await open();
  await act(async () => input().props.onChangeText('待保存标题'));
  await act(async () => control('rename-title-save').props.onPress());
  expect(input().props.value).toBe('待保存标题');
  expect(control('rename-title-save').props.disabled).toBe(false);
  expect(tree.toJSON()).toEqual(expect.anything());
  expect(
    tree.root
      .findAllByType(Text)
      .some(node => node.props.children === '保存失败，请稍后重试'),
  ).toBe(true);
});
it('手动命名支持恢复自动标题，切换任务会关闭旧编辑框', async () => {
  (sessionTitleSource as jest.Mock).mockReturnValue('user');
  await open();
  await act(async () => control('rename-title-restore').props.onPress());
  expect(renameSessionTitle).toHaveBeenCalledWith('m1', 's1', '');
  await act(async () =>
    tree.root.findByType(NativeTitleContextMenu).props.onAction('rename'),
  );
  await act(async () => tree.update(view('s2')));
  expect(tree.root.findAllByType(TextInput)).toHaveLength(0);
});

it('切换任务后迟到的保存结果不能让新任务输入框失焦', async () => {
  let finish!: () => void;
  (renameSessionTitle as jest.Mock).mockImplementation(
    () =>
      new Promise<void>(resolve => {
        finish = resolve;
      }),
  );
  await open();
  await act(async () => control('rename-title-save').props.onPress());
  await act(async () => tree.update(view('s2')));
  const dismiss = jest
    .spyOn(Keyboard, 'dismiss')
    .mockImplementation(() => undefined);
  await act(async () => finish());
  expect(dismiss).not.toHaveBeenCalled();
  dismiss.mockRestore();
});
