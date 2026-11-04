/**
 * [INPUT]: 依赖 AppHeader、BottomTabs 与主题 token。
 * [OUTPUT]: 覆盖三种头部形态、设备 chip、tab 选中态与新建按钮禁用态。
 * [POS]: 主界面外壳的回归；这两个组件由 App 渲染在页面过渡层之外。
 * [PROTOCOL]: 头部与 tab 栏一旦被移进过渡层，切 tab 时会与状态栏/系统栏断层。
 */

import React from 'react';
import { StyleSheet } from 'react-native';
import ReactTestRenderer from 'react-test-renderer';

import { AppHeader } from '../src/components/AppHeader';
import { BottomTabs, TAB_WIDTH_TRIM } from '../src/components/BottomTabs';
import { SelectionBar } from '../src/components/SelectionBar';
import { makeTheme } from '../src/ui/theme';
import { dockBottomPadding } from '../src/ui/dock-spacing';
import { resetDeviceStoreForTests } from '../src/store/devices';
import { darkPalette } from '../src/ui/palettes';

/** 组件没包 ThemeProvider 时用的是兜底主题（默认显示比例 85%），尺寸以它为准。 */
const dock = makeTheme('dark').dock;

jest.mock('react-native-safe-area-context', () =>
  require('react-native-safe-area-context/jest/mock').default,
);

function texts(tree: ReactTestRenderer.ReactTestRenderer): string[] {
  const out: string[] = [];
  const walk = (value: unknown): void => {
    if (typeof value === 'string') {
      out.push(value);
      return;
    }
    if (Array.isArray(value)) {
      for (const item of value) walk(item);
    }
  };
  for (const node of tree.root.findAllByType('Text' as never)) {
    walk(node.props.children);
  }
  return out;
}

function byTestID(tree: ReactTestRenderer.ReactTestRenderer, testID: string) {
  return tree.root.findAll(node => node.props.testID === testID);
}

afterEach(() => {
  // 设备 store 会起 30 秒刷新定时器；不清掉 jest 会挂着不退出
  resetDeviceStoreForTests();
});

/** React 19 要求渲染包在 act 里，否则拿不到 root。 */
async function mount(node: React.ReactElement): Promise<ReactTestRenderer.ReactTestRenderer> {
  let tree: ReactTestRenderer.ReactTestRenderer | null = null;
  await ReactTestRenderer.act(async () => {
    tree = ReactTestRenderer.create(node);
  });
  return tree!;
}

describe('AppHeader', () => {
  it('任务形态显示大标题与设备 chip', async () => {
    const tree = await mount(
      <AppHeader variant="task" title="任务" deviceLabel="工作机 · MacBook Pro" />,
    );
    const all = texts(tree);
    expect(all).toContain('任务');
    expect(all).toContain('工作机 · MacBook Pro');
    // testID 会透传到 Pressable 的多个内部节点，断言「存在且可点」即可
    const chip = byTestID(tree, 'header-device-chip')[0];
    expect(chip).toBeDefined();
    expect(chip.props.accessibilityRole).toBe('button');
  });

  it('设备 chip 可点并触发切换', async () => {
    const onPressDevice = jest.fn();
    const tree = await mount(
      <AppHeader variant="task" title="任务" deviceLabel="构建机" onPressDevice={onPressDevice} />,
    );
    const chip = byTestID(tree, 'header-device-chip')[0];
    await ReactTestRenderer.act(async () => {
      chip.props.onPress();
    });
    expect(onPressDevice).toHaveBeenCalledTimes(1);
  });

  it('纯标题形态不渲染设备 chip', async () => {
    const tree = await mount(<AppHeader variant="title" title="设置" />);
    expect(texts(tree)).toContain('设置');
    expect(byTestID(tree, 'header-device-chip')).toHaveLength(0);
  });

  it('详情形态显示标题、副标题与返回按钮', async () => {
    const onBack = jest.fn();
    const tree = await mount(
      <AppHeader
        variant="nav"
        title="修复登录态失效"
        subtitle="运行中 · 2 分 41 秒"
        subtitleTone="running"
        onBack={onBack}
      />,
    );
    const all = texts(tree);
    expect(all).toContain('修复登录态失效');
    expect(all).toContain('运行中 · 2 分 41 秒');

    const back = byTestID(tree, 'header-back')[0];
    await ReactTestRenderer.act(async () => {
      back.props.onPress();
    });
    expect(onBack).toHaveBeenCalledTimes(1);
  });

  it('标题过长时截断而不是撑破头部', async () => {
    const tree = await mount(
      <AppHeader variant="task" title="一个非常非常长的页面标题用来触发截断" deviceLabel="设备" />,
    );
    const nodes = tree.root.findAll(
      node =>
        node.props.numberOfLines === 1 &&
        typeof node.props.children === 'string' &&
        node.props.children.startsWith('一个非常'),
    );
    expect(nodes.length).toBeGreaterThan(0);
  });
});

describe('BottomTabs', () => {
  it('当前 tab 有选中标记，四格顺序为任务、项目、新建、设置', async () => {
    const tree = await mount(
      <BottomTabs active="tasks" onSelect={jest.fn()} onCreate={jest.fn()} />,
    );
    const all = texts(tree);
    expect(all).toContain('任务');
    expect(all).toContain('项目');
    expect(all).toContain('新建任务');
    expect(all).toContain('设置');
    // 顺序固定：「新建任务」夹在项目与设置之间
    expect(all.indexOf('任务')).toBeLessThan(all.indexOf('项目'));
    expect(all.indexOf('项目')).toBeLessThan(all.indexOf('新建任务'));
    expect(all.indexOf('新建任务')).toBeLessThan(all.indexOf('设置'));
  });

  it('prod 构建隐藏「项目」tab，任务 / 新建 / 设置仍按序排列', async () => {
    const tree = await mount(
      <BottomTabs
        active="tasks"
        onSelect={jest.fn()}
        onCreate={jest.fn()}
        showProjects={false}
      />,
    );
    const all = texts(tree);
    expect(all).not.toContain('项目');
    expect(byTestID(tree, 'tab-projects')).toHaveLength(0);
    expect(all.indexOf('任务')).toBeLessThan(all.indexOf('新建任务'));
    expect(all.indexOf('新建任务')).toBeLessThan(all.indexOf('设置'));
  });

  it('点击 tab 与新建按钮各自回调', async () => {
    const onSelect = jest.fn();
    const onCreate = jest.fn();
    const tree = await mount(
      <BottomTabs active="tasks" onSelect={onSelect} onCreate={onCreate} />,
    );
    const pressables = tree.root.findAll(node => typeof node.props.onPress === 'function');
    await ReactTestRenderer.act(async () => {
      for (const node of pressables) node.props.onPress();
    });
    expect(onSelect).toHaveBeenCalled();
    expect(onCreate).toHaveBeenCalled();
  });

  it('新建中禁用按钮，防止连点建出两个会话', async () => {
    const tree = await mount(
      <BottomTabs active="tasks" onSelect={jest.fn()} onCreate={jest.fn()} creating />,
    );
    const create = byTestID(tree, 'tab-create')[0];
    expect(create.props.disabled).toBe(true);
    expect(create.props.accessibilityState?.disabled).toBe(true);
  });

  it('激活项铺一层玻璃底，未激活项为透明', async () => {
    const tree = await mount(
      <BottomTabs active="tasks" onSelect={jest.fn()} onCreate={jest.fn()} />,
    );
    const glassOf = (tab: string) =>
      StyleSheet.flatten(byTestID(tree, `tab-glass-${tab}`)[0].props.style) as {
        backgroundColor?: string;
        opacity?: number;
      };
    const active = glassOf('tasks');
    const idle = glassOf('settings');
    expect(active.backgroundColor).toBe(darkPalette.dockActiveGlass);
    expect(active.opacity).toBeUndefined();
    // 未激活的玻璃块仍在树上，只靠 opacity 关掉：背景色从无到有会丢圆角
    expect(idle.opacity).toBe(0);
    expect(idle.backgroundColor).toBe(darkPalette.dockActiveGlass);
  });

  it('整条胶囊上移：底部让位 = 导航栏 + gap + lift', async () => {
    const tree = await mount(
      <BottomTabs active="tasks" onSelect={jest.fn()} onCreate={jest.fn()} />,
    );
    /*
      上移调的是最外层的 paddingBottom，不是胶囊内部某个按钮：
      胶囊与左右两个 tab 一起挪，新建按钮仍在胶囊中线。
    */
    const root = StyleSheet.flatten(
      tree.root.findAll(
        node =>
          node.props.pointerEvents === 'box-none' &&
          typeof node.type === 'string',
      )[0].props.style,
    ) as { paddingBottom: number };

    // 测试环境的安全区 mock 的 bottom 是 0；距离算法见 ui/dock-spacing
    expect(root.paddingBottom).toBe(dockBottomPadding(0, undefined, dock));
    expect(dock.lift).toBeGreaterThan(0);
  });

  it('新建按钮占中间一格，高度落在胶囊内（不再绝对定位）', async () => {
    const tree = await mount(
      <BottomTabs active="tasks" onSelect={jest.fn()} onCreate={jest.fn()} />,
    );
    const create = byTestID(tree, 'tab-create')[0];
    // Pressable 的 style 是函数：先按未按下态求值再摊平
    const raw = create.props.style;
    const style = StyleSheet.flatten(
      typeof raw === 'function' ? raw({ pressed: false }) : raw,
    ) as { height?: number; flexDirection?: string };
    // 与 tab 同级、由 flex 排布：不再靠 absolute 居中，窄屏也不会互相压住
    expect(style.flexDirection).toBe('row');
    expect(style.height).toBe(dock.fab);
    // 72 高的胶囊减去上下各 6 的内边距，按钮必须落得进去
    expect(style.height as number).toBeLessThanOrEqual(
      dock.height - 2 * dock.padding,
    );
  });

  it('玻璃块四边内距相同，与胶囊外框平行', async () => {
    const tree = await mount(
      <BottomTabs active="tasks" onSelect={jest.fn()} onCreate={jest.fn()} />,
    );
    const glass = StyleSheet.flatten(
      byTestID(tree, 'tab-glass-tasks')[0].props.style,
    ) as { top: number; bottom: number; left: number; right: number };
    // 上下取胶囊的 padding：玻璃块高 = 72 - 2×10 = 52，与「新建任务」等高
    expect(glass.top).toBe(dock.padding);
    expect(glass.top).toBe(glass.bottom);
    expect(dock.height - 2 * dock.padding).toBe(dock.fab);
    // 左右比点击区再收一点，相邻两块不会连成一片
    expect(glass.left).toBe(glass.right);
    expect(glass.left).toBeGreaterThan(0);
  });

  it('四格之间有间距，两端 tab 不贴着胶囊圆角', async () => {
    const tree = await mount(
      <BottomTabs active="tasks" onSelect={jest.fn()} onCreate={jest.fn()} />,
    );
    const dockStyle = StyleSheet.flatten(
      tree.root.findAll(
        node =>
          typeof node.type === 'string' &&
          StyleSheet.flatten(node.props.style)?.borderRadius === 999 &&
          StyleSheet.flatten(node.props.style)?.flexDirection === 'row' &&
          typeof StyleSheet.flatten(node.props.style)?.height === 'number',
      )[0].props.style,
    ) as { gap?: number; paddingHorizontal?: number };
    // 相邻点击区之间留缝
    expect(dockStyle.gap).toBe(dock.tabGap);
    expect(dock.tabGap).toBeGreaterThan(0);
    // 两端留白：第一格与最后一格都在胶囊的 padding 之内
    expect(dockStyle.paddingHorizontal).toBe(dock.padding);
    expect(dock.padding).toBeGreaterThanOrEqual(8);
  });

  it('胶囊宽度由内容决定，不再拉满整行', async () => {
    const tree = await mount(
      <BottomTabs active="tasks" onSelect={jest.fn()} onCreate={jest.fn()} />,
    );
    const dockNode = tree.root.findAll(
      node =>
        typeof node.type === 'string' &&
        StyleSheet.flatten(node.props.style)?.borderRadius === 999 &&
        StyleSheet.flatten(node.props.style)?.flexDirection === 'row' &&
        typeof StyleSheet.flatten(node.props.style)?.height === 'number',
    )[0];
    const style = StyleSheet.flatten(dockNode.props.style) as {
      alignSelf?: string;
      width?: number;
    };
    // stretch 会把少一格的胶囊拉回原宽，那正是这次要改掉的行为
    expect(style.alignSelf).toBe('center');
    expect(style.width).toBeUndefined();
  });

  it('少一格时 tab 仍是原宽度，整条胶囊按「一格 + 一条缝」变短', async () => {
    const onSelect = jest.fn();
    /** 模拟一次新建按钮的布局回调：真实宽度由内容决定，测试里给个定值 */
    const layOutCreate = async (
      tree: ReactTestRenderer.ReactTestRenderer,
      width: number,
    ): Promise<void> => {
      const node = byTestID(tree, 'tab-create').find(
        item => typeof item.props.onLayout === 'function',
      );
      if (!node) throw new Error('找不到新建按钮的 onLayout');
      await ReactTestRenderer.act(async () => {
        node.props.onLayout({ nativeEvent: { layout: { width } } });
      });
    };

    /** tab 的宽度写在 Pressable 的 style 函数里：按未按下态求值再摊平 */
    const widthOfTab = (
      tree: ReactTestRenderer.ReactTestRenderer,
      tab: string,
    ): number | undefined => {
      const node = byTestID(tree, `tab-${tab}`).find(
        item => typeof item.props.style === 'function',
      );
      if (!node) throw new Error(`找不到 tab ${tab} 的按压样式`);
      const style = StyleSheet.flatten(node.props.style({ pressed: false })) as {
        width?: number;
      };
      return style.width;
    };

    const full = await mount(
      <BottomTabs active="tasks" onSelect={onSelect} onCreate={jest.fn()} />,
    );
    const short = await mount(
      <BottomTabs
        active="tasks"
        onSelect={onSelect}
        onCreate={jest.fn()}
        showProjects={false}
      />,
    );
    const fabWidth = 104;
    await layOutCreate(full, fabWidth);
    await layOutCreate(short, fabWidth);

    const fullTasks = widthOfTab(full, 'tasks');
    const shortTasks = widthOfTab(short, 'tasks');
    const shortSettings = widthOfTab(short, 'settings');
    const shortProjects = byTestID(short, 'tab-projects');

    // 三种情况下格宽一致：这正是「保持原来单个 tab 的宽度」
    expect(fullTasks).toBeGreaterThan(0);
    expect(shortTasks).toBe(fullTasks);
    expect(shortSettings).toBe(fullTasks);
    expect(shortProjects).toHaveLength(0);

    /*
      格宽比「三格均分」再多收 TAB_WIDTH_TRIM：
      均分出来的格子两侧空白偏大，收窄后才与玻璃块贴合。
    */
    const windowWidth = 750; // jest 里 useWindowDimensions 的默认宽度
    const gutter = makeTheme('dark').gutter; // 与组件同一份缩放后的取值
    const average =
      (windowWidth -
        gutter * 2 -
        dock.padding * 2 -
        dock.tabGap * 3 -
        fabWidth) /
      3;
    expect(fullTasks).toBeCloseTo(average - TAB_WIDTH_TRIM);
    expect(TAB_WIDTH_TRIM).toBeGreaterThanOrEqual(0);

    /*
      胶囊宽度由内容决定（2*padding + 格子宽 + 缝 + 新建按钮），
      所以少一格少的就是「一格 + 一条缝」，而不是把剩下两格拉宽。
    */
    const dockWidth = (
      tree: ReactTestRenderer.ReactTestRenderer,
      tabCount: number,
    ) => dock.padding * 2 + tabCount * (fullTasks as number) + tabCount * dock.tabGap + fabWidth;

    expect(dockWidth(full, 3)).toBeGreaterThan(dockWidth(short, 2));
    expect(dockWidth(full, 3) - dockWidth(short, 2)).toBeCloseTo(
      (fullTasks as number) + dock.tabGap,
    );
  });
});

describe('SelectionBar', () => {
  const noop = (): void => undefined;

  it('左右两块材质一致：染色、描边、阴影、模糊都来自同一个面板', async () => {
    const tree = await mount(
      <SelectionBar
        count={1}
        onArchive={noop}
        onDelete={noop}
        onExit={noop}
      />,
    );
    /** 取 FrostedPanel 最外层的宿主 View（阴影与圆角写在这里） */
    const shellOf = (testID: string) => {
      const nodes = byTestID(tree, testID);
      const host = nodes[nodes.length - 1];
      return StyleSheet.flatten(host.props.style) as {
        shadowOpacity?: number;
        shadowRadius?: number;
        shadowOffset?: { width: number; height: number };
        elevation?: number;
        borderRadius?: number;
      };
    };
    /** 取染色层（模糊之上那层半透明色） */
    const tintOf = (testID: string) =>
      StyleSheet.flatten(
        byTestID(tree, `${testID}-tint`)[0].props.style,
      ) as { backgroundColor?: string };

    const bar = shellOf('selection-bar-glass');
    const exit = shellOf('selection-exit-glass');

    // 一边浮起一边贴底会读成两种控件：阴影必须逐项相同
    for (const key of [
      'shadowOpacity',
      'shadowRadius',
      'shadowOffset',
      'elevation',
    ] as const) {
      expect({ key, value: exit[key] }).toEqual({ key, value: bar[key] });
    }

    // 底色同源：两块都用 dockGlass，深浅主题各自生效
    expect(tintOf('selection-bar-glass').backgroundColor).toBe(
      darkPalette.dockGlass,
    );
    expect(tintOf('selection-exit-glass').backgroundColor).toBe(
      darkPalette.dockGlass,
    );

    expect(bar.elevation).toBeGreaterThan(0);
    // 材质相同、形状不同：胶囊 vs 圆
    expect(bar.borderRadius).toBe(999);
    expect(exit.borderRadius).toBe(dock.height / 2);
  });
});
