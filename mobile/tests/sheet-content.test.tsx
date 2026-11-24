/** Fit height follows changing content; native sheets keep a visual bottom gap, custom hosts own their safe areas; list backgrounds fill the iOS safe area. */
import React from 'react';
import { Dimensions, Platform, ScrollView, StyleSheet, Text } from 'react-native';
import Renderer, { act } from 'react-test-renderer';
import { SafeAreaInsetsContext } from 'react-native-safe-area-context';
import { SheetContent } from '../src/components/SheetContent';
import { ModelSheet } from '../src/components/ModelSheet';
import { DeviceSheet } from '../src/components/DeviceSheet';
import { SheetHeightContext } from '../src/ui/sheet-height';
import { NATIVE_SHEET_TOP_INSET } from '../src/ui/sheet-geometry';
import { SheetCloseButton } from '../src/components/SheetControls';
jest.mock('../src/store/devices', () => ({
  useDevices: () => ({ devices: [] }),
}));
let tree: Renderer.ReactTestRenderer;
afterEach(async () => {
  await act(async () => tree?.unmount());
  jest.restoreAllMocks();
});
async function mount(element: React.ReactElement) {
  await act(async () => {
    tree = Renderer.create(element);
  });
}
function host(id: string) {
  return tree.root.findAll(
    node => node.props.testID === id && typeof node.type === 'string',
  )[0];
}
async function measure(body: number) {
  await act(async () => {
    host('sheet-header').props.onLayout({
      nativeEvent: { layout: { height: 80 } },
    });
    tree.root.findByType(ScrollView).props.onContentSizeChange(320, body);
  });
}
it('grows and shrinks with content while retaining the mounted body', async () => {
  let mounts = 0;
  function Body() {
    React.useEffect(() => {
      mounts++;
    }, []);
    return <Text>内容</Text>;
  }
  await mount(
    <SheetContent
      testID="sheet"
      title="标题"
      description="说明"
      closeTestID="close"
      onClose={jest.fn()}
    >
      <Body />
    </SheetContent>,
  );
  await measure(240);
  expect(StyleSheet.flatten(host('sheet').props.style).height).toBe(320);
  await measure(100);
  expect(StyleSheet.flatten(host('sheet').props.style).height).toBe(180);
  await measure(5000);
  const constrained = StyleSheet.flatten(host('sheet').props.style);
  expect(constrained.height).toBeLessThan(5080);
  expect(constrained.height).toBe(constrained.maxHeight);
  expect(mounts).toBe(1);
});
it('reports the full natural height to custom hosts so they can constrain independently', async () => {
  const report = jest.fn();
  await mount(
    <SheetHeightContext.Provider value={report}>
      <SheetContent
        testID="sheet"
        title="标题"
        description="说明"
        closeTestID="close"
        onClose={jest.fn()}
      >
        <Text>内容</Text>
      </SheetContent>
    </SheetHeightContext.Provider>,
  );
  await measure(5000);
  expect(report).toHaveBeenLastCalledWith(5080);
});
it('keeps a visual gap above the iOS sheet bottom without adding the home-indicator inset twice', async () => {
  jest.replaceProperty(Platform, 'OS', 'ios');
  const view = (custom: boolean) => (
    <SafeAreaInsetsContext.Provider
      value={{ top: 62, bottom: 34, left: 0, right: 0 }}
    >
      <SheetHeightContext.Provider value={custom ? jest.fn() : null}>
        <SheetContent
          testID="sheet"
          title="标题"
          description="说明"
          closeTestID="close"
          onClose={jest.fn()}
        >
          <Text>内容</Text>
        </SheetContent>
      </SheetHeightContext.Provider>
    </SafeAreaInsetsContext.Provider>
  );
  await mount(view(false));
  const nativePanel = StyleSheet.flatten(host('sheet').props.style);
  // 顶部让给系统拖拽条的 16pt 必须从可用高度里扣掉，否则面板会高过 sheet。
  expect(nativePanel.maxHeight).toBe(
    Dimensions.get('window').height - 62 - 34 - 32 - NATIVE_SHEET_TOP_INSET,
  );
  expect(
    StyleSheet.flatten(
      tree.root.findByType(ScrollView).props.contentContainerStyle,
    ).paddingBottom,
  ).toBe(16);
  await act(async () => tree.update(view(true)));
  expect(StyleSheet.flatten(host('sheet').props.style).maxHeight).toBe(
    Dimensions.get('window').height - 62 - 34 - 32,
  );
  expect(
    StyleSheet.flatten(
      tree.root.findByType(ScrollView).props.contentContainerStyle,
    ).paddingBottom,
  ).toBe(34);
});
it('keeps the title above the list: header never shrinks, list is clipped by its own host', async () => {
  await mount(
    <SheetContent
      testID="sheet"
      title="标题"
      description="说明"
      closeTestID="close"
      onClose={jest.fn()}
    >
      <Text>内容</Text>
    </SheetContent>,
  );
  const header = host('sheet-header');
  const headerStyle = StyleSheet.flatten(header.props.style);
  expect(headerStyle.flexShrink).toBe(0);
  // 加 zIndex 会让原生把 scrollHost 排到第一个子视图，触发 ScrollView frame 修正。
  expect(headerStyle.zIndex).toBeUndefined();

  const scroll = tree.root.findByType(ScrollView);
  const hostView = scroll.parent!;
  // 列表宿主自己裁切：原生把 ScrollView 挪到面板原点时，内容也不会爬到标题上
  expect(StyleSheet.flatten(hostView.props.style).overflow).toBe('hidden');

  // 面板里的顺序必须是「标题 → 列表宿主」，宿主不是面板本身
  const panel = host('sheet');
  const children = (panel.children as Array<
    Renderer.ReactTestInstance | string
  >).filter((child): child is Renderer.ReactTestInstance => typeof child !== 'string');
  expect(children).toHaveLength(2);
  expect(children[0].props.testID).toBe('sheet-header');
  expect(StyleSheet.flatten(children[1].props.style).overflow).toBe('hidden');
});
it('extends the scroll viewport without increasing the native detent', async () => {
  jest.replaceProperty(Platform, 'OS', 'ios');
  await mount(
    <SafeAreaInsetsContext.Provider
      value={{ top: 62, bottom: 34, left: 0, right: 0 }}
    >
      <SheetContent
        testID="sheet"
        title="标题"
        description="说明"
        scrollToBottomEdge
        closeTestID="close"
        onClose={jest.fn()}
      >
        <Text>内容</Text>
      </SheetContent>
    </SafeAreaInsetsContext.Provider>,
  );
  await measure(5000);
  const panel = StyleSheet.flatten(host('sheet').props.style);
  expect(panel.height).toBe(Dimensions.get('window').height - 62 - 32 - NATIVE_SHEET_TOP_INSET);
  expect(panel.height + panel.marginBottom).toBe(panel.height - 34);
  expect(StyleSheet.flatten(tree.root.findByType(ScrollView).props.contentContainerStyle).paddingBottom).toBe(50);
  expect(host('sheet-bottom-fill')).toBeUndefined();
});
it('adds one extra spacing step above the title and below the body on Android', async () => {
  jest.replaceProperty(Platform, 'OS', 'android');
  await mount(
    <SafeAreaInsetsContext.Provider
      value={{ top: 0, bottom: 20, left: 0, right: 0 }}
    >
      <SheetContent
        testID="sheet"
        title="标题"
        description="说明"
        closeTestID="close"
        onClose={jest.fn()}
      >
        <Text>内容</Text>
      </SheetContent>
    </SafeAreaInsetsContext.Provider>,
  );
  expect(
    StyleSheet.flatten(host('sheet-header').props.style).paddingTop,
  ).toBe(22);
  expect(
    StyleSheet.flatten(
      tree.root.findByType(ScrollView).props.contentContainerStyle,
    ).paddingBottom,
  ).toBe(28);
});
it('device and model sheets delegate sizing and closing to the same shared components', async () => {
  const close = jest.fn();
  for (const element of [
    <DeviceSheet onSelect={jest.fn()} onClose={close} />,
    <ModelSheet
      current={null}
      models={[]}
      loading={false}
      onSelect={jest.fn()}
      onClose={close}
    />,
  ]) {
    await mount(element);
    expect(tree.root.findAllByType(SheetContent)).toHaveLength(1);
    const button = tree.root.findByType(SheetCloseButton);
    await act(async () => button.props.onPress());
    await act(async () => tree.unmount());
  }
  expect(close).toHaveBeenCalledTimes(2);
});
