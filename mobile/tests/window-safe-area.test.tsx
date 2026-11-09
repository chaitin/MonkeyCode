import React, { useEffect } from 'react';
import { Text } from 'react-native';
import Renderer, { act } from 'react-test-renderer';
import {
  SafeAreaFrameContext,
  SafeAreaInsetsContext,
  useSafeAreaFrame,
  useSafeAreaInsets,
  type Metrics,
} from 'react-native-safe-area-context';
import {
  useWindowSafeAreaSource,
  WindowSafeArea,
} from '../src/ui/window-safe-area';

const windowMetrics: Metrics = {
  insets: { top: 48, bottom: 24, left: 0, right: 0 },
  frame: { x: 0, y: 0, width: 402, height: 874 },
};
function Context({
  value,
  children,
}: {
  value: Metrics;
  children: React.ReactNode;
}) {
  return (
    <SafeAreaFrameContext.Provider value={value.frame}>
      <SafeAreaInsetsContext.Provider value={value.insets}>
        {children}
      </SafeAreaInsetsContext.Provider>
    </SafeAreaFrameContext.Provider>
  );
}
function Source() {
  useWindowSafeAreaSource();
  return null;
}

it('keeps status-bar space during native Surface transforms, and follows real window changes without remounting', async () => {
  let mounts = 0;
  function Content() {
    const insets = useSafeAreaInsets();
    const frame = useSafeAreaFrame();
    useEffect(() => {
      mounts++;
    }, []);
    return <Text testID="geometry">{JSON.stringify({ insets, frame })}</Text>;
  }
  function App({ viewport, local }: { viewport: Metrics; local: Metrics }) {
    return (
      <>
        <Context value={viewport}>
          <Source />
        </Context>
        {/* Separate React root sees its transformed/clipped local bounds. */}
        <Context value={local}>
          <WindowSafeArea>
            <Content />
          </WindowSafeArea>
        </Context>
      </>
    );
  }
  let tree!: Renderer.ReactTestRenderer;
  await act(async () => {
    tree = Renderer.create(
      <App viewport={windowMetrics} local={windowMetrics} />,
    );
  });
  const read = () =>
    JSON.parse(tree.root.findByProps({ testID: 'geometry' }).props.children);
  try {
    for (const progress of [0.1, 0.5, 1, 0.4, 0]) {
      await act(async () =>
        tree.update(
          <App
            viewport={windowMetrics}
            local={{
              insets: {
                ...windowMetrics.insets,
                top: Math.max(0, 48 - 44 * progress),
              },
              frame: {
                ...windowMetrics.frame,
                x: progress * 338,
                y: progress * 44,
              },
            }}
          />,
        ),
      );
      expect(read()).toEqual(windowMetrics);
    }
    const landscape = {
      insets: { top: 0, bottom: 24, left: 48, right: 48 },
      frame: { x: 0, y: 0, width: 874, height: 402 },
    };
    await act(async () =>
      tree.update(<App viewport={landscape} local={windowMetrics} />),
    );
    expect(read()).toEqual(landscape);
    expect(mounts).toBe(1);
  } finally {
    await act(async () => tree.unmount());
  }
});
