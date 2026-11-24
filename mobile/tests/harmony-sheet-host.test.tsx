import React, { useContext, useEffect } from 'react';
import fs from 'fs';
import path from 'path';
import * as RN from 'react-native';
import Renderer, { act } from 'react-test-renderer';
import { SafeAreaInsetsContext } from 'react-native-safe-area-context';
import { HarmonyPageNavigator } from '../src/ui/HarmonyPageNavigator';
import { SheetPanel } from '../src/ui/NativePage';
import { SheetHeightContext } from '../src/ui/sheet-height';
import { requestSheetDismiss } from '../src/ui/native-page-store';

jest.mock('../src/ui/harmony-native-navigation', () => ({
  harmonyNativeNavigation: { navigate: jest.fn(async () => undefined) },
}));

let tree: Renderer.ReactTestRenderer;
afterEach(async () => {
  await act(async () => tree?.unmount());
  jest.restoreAllMocks();
});

it('鸿蒙原生 sheet 只有全屏遮罩与透明 Surface，不重复限制面板大小和圆角', () => {
  const source = fs.readFileSync(
    path.join(
      __dirname,
      '../harmony/entry/src/main/ets/navigation/NativeNavigation.ets',
    ),
    'utf8',
  );
  const branch = source.slice(
    source.indexOf("if (param.name === 'sheet')"),
    source.indexOf('} else {', source.indexOf("if (param.name === 'sheet')")),
  );
  expect(branch).toContain('{ this.page(param) }');
  expect(branch).toContain(".height('100%')");
  expect(branch).toContain(".width('100%')");
  // 遮罩是独立的一层，只做透明度渐变；面板位移由 JS 侧负责。
  expect(branch).toContain('.backgroundColor(SHEET_MASK_COLOR)');
  expect(branch).toContain('.opacity(this.sheetMaskOpacity)');
  expect(branch).toContain('.hitTestBehavior(HitTestMode.None)');
  // 退场下滑作用在 Surface 容器上：位移它等于位移可见的面板。
  expect(branch).toContain('.translate({ y: this.sheetSurfaceOffset })');
  expect(source).toContain('this.sheetSurfaceOffset = SHEET_EXIT_OFFSET');
  expect(source).toContain("const SHEET_MASK_COLOR = '#55000000'");
  expect(branch).not.toContain(".height('92%')");
  expect(branch).not.toContain('.backgroundColor(param.background)');
  expect(branch).not.toMatch(/\.borderRadius\(|\.clip\(/);
  expect(source).toContain(
    "param.name === 'sheet' ? '#00000000' : param.background",
  );
  expect(source).toContain('NavDestinationMode.DIALOG');
  // 弹层用自定义转场：遮罩淡入，不用系统整页位移。
  expect(source).toContain('.customTransition(');
  expect(source).toContain('this.sheetMaskOpacity = isEnter ? 1 : 0');
});

function Body({ height }: { height: number }) {
  const report = useContext(SheetHeightContext)!;
  useEffect(() => report(height), [height, report]);
  return <RN.Text>弹层内容</RN.Text>;
}
function Panel({
  pageKey,
  height,
  dismiss,
}: {
  pageKey: string;
  height: number;
  dismiss?: () => void;
}) {
  return (
    <SafeAreaInsetsContext.Provider
      value={{ top: 48, bottom: 24, left: 0, right: 0 }}
    >
      <SheetPanel pageKey={pageKey} onDismiss={dismiss}>
        <Body height={height} />
      </SheetPanel>
    </SafeAreaInsetsContext.Provider>
  );
}
const host = (testID: string) =>
  tree.root.findAll(
    node => typeof node.type === 'string' && node.props.testID === testID,
  )[0];
const panelHeight = () =>
  RN.StyleSheet.flatten(host('native-sheet-panel').props.style).height;

it.each(['device', 'model'])(
  '%s 短列表自然贴底、长列表受 85%% 和真实可用视口约束',
  async kind => {
    jest
      .spyOn(require('react-native') as typeof RN, 'useWindowDimensions')
      .mockReturnValue({ width: 400, height: 1000, scale: 1, fontScale: 1 });
    const pageKey = 'sheet:' + kind;
    await act(async () => {
      tree = Renderer.create(<Panel pageKey={pageKey} height={160} />);
    });
    expect(panelHeight()).toBe(160);
    expect(
      RN.StyleSheet.flatten(host('native-sheet-viewport').props.style),
    ).toMatchObject({ flex: 1, justifyContent: 'flex-end', paddingTop: 64 });
    await act(async () =>
      tree.update(<Panel pageKey={pageKey} height={1600} />),
    );
    expect(panelHeight()).toBe(850);
    await act(async () =>
      host('native-sheet-viewport').props.onLayout({
        nativeEvent: { layout: { height: 400 } },
      }),
    );
    expect(panelHeight()).toBe(336);
    await act(async () =>
      tree.update(<Panel pageKey={pageKey} height={120} />),
    );
    expect(panelHeight()).toBe(120);
  },
);

it('授权页固定铺到 85% 上限，遮罩不接受关闭操作', async () => {
  jest
    .spyOn(require('react-native') as typeof RN, 'useWindowDimensions')
    .mockReturnValue({ width: 400, height: 1000, scale: 1, fontScale: 1 });
  await act(async () => {
    tree = Renderer.create(<Panel pageKey="sheet:webauth" height={120} />);
  });
  // 固定高度：内容再短也铺到上限，不会随内容跳动
  expect(panelHeight()).toBe(850);
  await act(async () =>
    tree.update(<Panel pageKey="sheet:webauth" height={2000} />),
  );
  expect(panelHeight()).toBe(850);
  expect(
    tree.root.findByProps({ testID: 'native-sheet-scrim' }).props.disabled,
  ).toBe(true);
  expect(
    tree.root.findByProps({ testID: 'native-sheet-scrim' }).props.onPress,
  ).toBeUndefined();
  await act(async () =>
    host('native-sheet-viewport').props.onLayout({
      nativeEvent: { layout: { height: 400 } },
    }),
  );
  expect(panelHeight()).toBe(336);
});

it('鸿蒙导航接通遮罩关闭、更新回调，卸载后清理', async () => {
  const oldDismiss = jest.fn();
  const newDismiss = jest.fn();
  const scene = () => null;
  const node = (dismiss?: () => void) => (
    <>
      <HarmonyPageNavigator
        route={{ name: 'sheet', kind: 'device' }}
        renderScene={scene}
        motionReduced
        onDismissSheet={dismiss}
      />
      <Panel
        pageKey="sheet:device"
        height={160}
        dismiss={requestSheetDismiss}
      />
    </>
  );
  await act(async () => {
    tree = Renderer.create(node(oldDismiss));
  });
  await act(async () =>
    tree.root.findByProps({ testID: 'native-sheet-scrim' }).props.onPress(),
  );
  expect(oldDismiss).toHaveBeenCalledTimes(1);
  await act(async () => tree.update(node(newDismiss)));
  await act(async () =>
    tree.root.findByProps({ testID: 'native-sheet-scrim' }).props.onPress(),
  );
  expect(oldDismiss).toHaveBeenCalledTimes(1);
  expect(newDismiss).toHaveBeenCalledTimes(1);
  await act(async () => tree.update(node()));
  requestSheetDismiss();
  expect(newDismiss).toHaveBeenCalledTimes(1);
  await act(async () => tree.update(node(newDismiss)));
  await act(async () => tree.unmount());
  requestSheetDismiss();
  expect(newDismiss).toHaveBeenCalledTimes(1);
});
