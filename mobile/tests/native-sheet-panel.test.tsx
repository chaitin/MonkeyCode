import React, { useContext, useEffect } from 'react';
import { StyleSheet, Text } from 'react-native';
import Renderer, { act } from 'react-test-renderer';
import { SafeAreaInsetsContext } from 'react-native-safe-area-context';
import { SheetPanel } from '../src/ui/NativePage';
import { SheetHeightContext } from '../src/ui/sheet-height';

it('fits the resized Surface, preserves its body and keeps the header below the status bar', async () => {
  let mounts = 0;
  function Body() {
    const report = useContext(SheetHeightContext)!;
    useEffect(() => {
      mounts++;
      report(1600);
    }, [report]);
    return <Text>模型列表</Text>;
  }
  let tree!: Renderer.ReactTestRenderer;
  await act(async () => {
    tree = Renderer.create(
      <SafeAreaInsetsContext.Provider
        value={{ top: 48, bottom: 24, left: 0, right: 0 }}
      >
        <SheetPanel pageKey="sheet:model">
          <Body />
        </SheetPanel>
      </SafeAreaInsetsContext.Provider>,
    );
  });
  const host = (testID: string) =>
    tree.root.findAll(
      node => typeof node.type === 'string' && node.props.testID === testID,
    )[0];
  const resize = async (height: number) =>
    act(async () =>
      host('native-sheet-viewport').props.onLayout({
        nativeEvent: { layout: { height } },
      }),
    );
  try {
    await resize(350);
    expect(
      StyleSheet.flatten(host('native-sheet-panel').props.style).height,
    ).toBe(286);
    expect(
      StyleSheet.flatten(host('native-sheet-viewport').props.style).paddingTop,
    ).toBe(64);
    await resize(240);
    expect(
      StyleSheet.flatten(host('native-sheet-panel').props.style).height,
    ).toBe(176);
    await resize(1200);
    expect(
      Number(StyleSheet.flatten(host('native-sheet-panel').props.style).height),
    ).toBeGreaterThan(286);
    expect(mounts).toBe(1);
  } finally {
    await act(async () => tree.unmount());
  }
});
