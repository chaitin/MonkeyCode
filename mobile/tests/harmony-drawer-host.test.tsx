import React, { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { Text, View } from 'react-native';
import Renderer, { act } from 'react-test-renderer';
import type { Route } from '../App';
import { HarmonyPageNavigator } from '../src/ui/HarmonyPageNavigator';
import {
  clearNativePages,
  nativePageContent,
  nativePageRevision,
  subscribeNativePage,
} from '../src/ui/native-page-store';
import { harmonyNativeNavigation } from '../src/ui/harmony-native-navigation';

jest.mock('../src/ui/harmony-native-navigation', () => ({
  harmonyNativeNavigation: { navigate: jest.fn(async () => undefined) },
}));

let tree: Renderer.ReactTestRenderer;
const mounted = jest.fn();
function Page({ route }: { route: Route }) {
  const [draft, setDraft] = useState('原草稿');
  useEffect(() => {
    mounted();
  }, []);
  return (
    <Text testID="page" onPress={() => setDraft('编辑后的草稿')}>
      {route.name + ':' + draft}
    </Text>
  );
}
function Surface({ pageKey }: { pageKey: string }) {
  const subscribe = useCallback(
    (listener: () => void) => subscribeNativePage(pageKey, listener),
    [pageKey],
  );
  const getRevision = useCallback(() => nativePageRevision(pageKey), [pageKey]);
  useSyncExternalStore(subscribe, getRevision);
  return <>{nativePageContent(pageKey)}</>;
}
function Host({
  route,
  label = '侧栏',
  onSettings = () => {},
}: {
  route: Route;
  label?: string;
  onSettings?: () => void;
}) {
  return (
    <>
      <HarmonyPageNavigator
        route={route}
        motionReduced
        renderScene={r => <Page route={r} />}
        renderMainPage={children => (
          <View testID="drawer">
            <Text testID="sidebar" onPress={onSettings}>
              {label}
            </Text>
            <View testID="conversation">{children}</View>
          </View>
        )}
      />
      <Surface pageKey="tasks" />
      <Surface pageKey="settings" />
      <Surface pageKey="sheet:device" />
    </>
  );
}
beforeEach(() => {
  mounted.mockClear();
  jest.clearAllMocks();
});
afterEach(async () => {
  await act(async () => tree?.unmount());
  clearNativePages();
});

it('抽屉与对话发布到同一个主页面 Surface，任务切换不重挂载草稿', async () => {
  await act(async () => {
    tree = Renderer.create(<Host route={{ name: 'newTask' }} />);
  });
  expect(
    tree.root
      .findByProps({ testID: 'drawer' })
      .findByProps({ testID: 'conversation' })
      .findByProps({ testID: 'page' }),
  ).toBeTruthy();
  await act(async () =>
    tree.root.findByProps({ testID: 'page' }).props.onPress(),
  );
  await act(async () =>
    tree.update(<Host route={{ name: 'chat', sessionId: 's1' }} />),
  );
  expect(tree.root.findByProps({ testID: 'page' }).props.children).toBe(
    'chat:编辑后的草稿',
  );
  expect(mounted).toHaveBeenCalledTimes(1);
  const navigate = harmonyNativeNavigation!.navigate as jest.Mock;
  expect(JSON.parse(navigate.mock.calls.at(-1)[0])).toMatchObject({
    key: 'tasks',
    name: 'tasks',
  });
});

it('设置和设备弹层不包抽屉，栈底主页面使用最新的侧栏回调', async () => {
  const oldAction = jest.fn();
  const newAction = jest.fn();
  await act(async () => {
    tree = Renderer.create(
      <Host route={{ name: 'tasks' }} onSettings={oldAction} />,
    );
  });
  await act(async () =>
    tree.update(
      <Host
        route={{ name: 'settings' }}
        label="新账号"
        onSettings={newAction}
      />,
    ),
  );
  expect(
    tree.root
      .findAllByType(View)
      .filter(node => node.props.testID === 'drawer'),
  ).toHaveLength(1);
  await act(async () =>
    tree.root.findByProps({ testID: 'sidebar' }).props.onPress(),
  );
  expect(oldAction).not.toHaveBeenCalled();
  expect(newAction).toHaveBeenCalledTimes(1);
  expect(tree.root.findByProps({ testID: 'sidebar' }).props.children).toBe(
    '新账号',
  );
  await act(async () =>
    tree.update(<Host route={{ name: 'sheet', kind: 'device' }} />),
  );
  expect(
    tree.root
      .findAllByType(View)
      .filter(node => node.props.testID === 'drawer'),
  ).toHaveLength(1);
  expect(
    tree.root.findAllByType(Text).filter(node => node.props.testID === 'page'),
  ).toHaveLength(3);
  await act(async () => tree.update(<Host route={{ name: 'tasks' }} />));
  expect(mounted).toHaveBeenCalledTimes(3);
});

it('导航宿主卸载后清理账号页面及抽屉闭包', async () => {
  await act(async () => {
    tree = Renderer.create(<Host route={{ name: 'tasks' }} />);
  });
  await act(async () => tree.unmount());
  expect(nativePageContent('tasks')).toBeNull();
});
