/**
 * [INPUT]: 依赖主题 token 与 ui/Icon。
 * [OUTPUT]: 底部浮动胶囊导航：任务 / 项目 / 新建任务 / 设置。
 *           选中项铺一块与底色相反的半透明玻璃（液态玻璃），文字用主题色。
 * [POS]: 主界面唯一的底部栏；任务、设置两个 tab 常驻，项目 tab 由构建模式决定。
 * [PROTOCOL]: 新增 tab 时同步 TabName 与 TAB_ICON/TAB_LABEL；
 *             顺序固定为「任务 → 项目 → 新建 → 设置」：任务与项目是同一类
 *             浏览型页面，放在一起；设置放最右，隔开中间的新建按钮。
 *             prod 构建通过 showProjects=false 隐藏项目 tab（见 src/build.ts）。
 */

import React from 'react';
import { StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { HapticPressable } from '../ui/HapticPressable';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { haptic } from '../lib/haptics';
import { FrostedPanel } from './FrostedPanel';
import { Icon, type IconName } from '../ui/Icon';
import { IconGlyph, type GlyphName } from '../ui/IconGlyph';
import { dockBottomPadding } from '../ui/dock-spacing';
import { type Theme } from '../ui/theme';
import { useStyles, useTheme } from '../ui/ThemeProvider';

export type TabName = 'tasks' | 'projects' | 'settings';

export interface BottomTabsProps {
  active: TabName;
  onSelect(tab: TabName): void;
  /**
   * 是否显示「项目」tab。
   *
   * prod 构建关闭：项目页是开发/内测期的入口，正式包只保留任务流。
   * 默认 true，让既有调用与测试保持四格布局。
   */
  showProjects?: boolean;
  /** 中间按钮：新建任务 */
  onCreate(): void;
  /** 新建中的禁用态，防止连点建出两个空会话 */
  creating?: boolean;
  /**
   * 禁用新建。
   *
   * 设备离线时用：建会话要向那台电脑发请求，注定失败。
   * 让它可点会把人带进新建页填一堆东西再失败——比按钮灰着更糟。
   */
  createDisabled?: boolean;
  /** createDisabled 为真时的说明，长按或读屏可见 */
  createDisabledHint?: string;
}

/** 用 View 几何画的 tab 图标（ui/Icon）。 */
const TAB_ICON: Partial<Record<TabName, IconName>> = {
  tasks: 'list',
  projects: 'folder',
};

/**
 * 用字体字形画的 tab。
 *
 * 「设置」需要齿轮：自绘的滑轨图标在 22px 下更像「筛选」，和任务列表的
 * 多选/排序入口撞意思。齿轮只有曲线，View 几何画不好，所以走 iconfont
 * （见 ui/IconGlyph 与 scripts/generate-icon-font.py 的 settings 字形）。
 */
const TAB_GLYPH: Partial<Record<TabName, GlyphName>> = {
  settings: 'settings',
};

const TAB_LABEL: Record<TabName, string> = {
  tasks: '任务',
  projects: '项目',
  settings: '设置',
};

/** tab 图标的字号：与原来 Icon 的 22 一致，切图标不改布局。 */
const TAB_ICON_SIZE = 22;

/** 一个 tab 的图标：优先用字体字形，没有字形时回落到 View 几何。 */
function TabIcon({
  tab,
  color,
}: {
  tab: TabName;
  color: string;
}): React.JSX.Element {
  const glyph = TAB_GLYPH[tab];
  if (glyph) {
    return <IconGlyph name={glyph} size={TAB_ICON_SIZE} color={color} />;
  }
  const name = TAB_ICON[tab] as IconName;
  return <Icon name={name} size={TAB_ICON_SIZE} color={color} />;
}

/** 按显示顺序排；中间的「新建」由 FAB 自己插进来。 */
export const TAB_ORDER: TabName[] = ['tasks', 'projects', 'settings'];

/**
 * 玻璃块相对 tab 的横向内缩。
 *
 * 取 2：玻璃块比点击区窄 4，相邻两块的视觉间距因此是 tabGap + 4。
 * 取 0 时两块在吸附状态下会连成一片，分不清哪一格是当前页。
 */
const GLASS_INSET_X = 2;

/**
 * 设计基准里的 tab 格数（任务 / 项目 / 设置）。
 *
 * 单个 tab 的宽度**永远按三格算**，与当前实际显示几格无关：
 * prod 隐藏「项目」后，剩下两格 tab 保持原宽度，整条胶囊跟着变短，
 * 而不是把两格拉宽填满。间距个数同理固定为 3——四格之间三条缝。
 */
const DESIGN_TAB_COUNT = 3;

/**
 * 单个 tab 相对「均分值」再收窄多少 dp。
 *
 * 均分值是按 flex 逻辑算出来的，玻璃块四周会显得偏松：图标与文字本来就窄，
 * 格子宽一点只是让两侧空白变大，看着像没对齐。收 6 之后视觉上与玻璃块贴合，
 * 三格/两格两种情况同步变窄，彼此仍等宽。
 * 导出给测试断言用。
 */
export const TAB_WIDTH_TRIM = 0;

/**
 * 新建按钮的首帧宽度估计。
 *
 * 它的真实宽度由内容决定（图标 + 「新建任务」四个字），只能等 onLayout 量。
 * 在那之前用这个常量算 tab 宽度：估错几个像素的后果只是首帧胶囊略宽或略窄，
 * onLayout 一到就换成实测值，不会影响最终布局。
 */
const FAB_ESTIMATED_WIDTH = 106;

/**
 * 单个 tab。抽成组件是为了让布局顺序显式可读：
 * 顺序固定为「任务、项目、新建、设置」，FAB 占中间一格、与 tab 同级。
 */
function TabButton({
  tab,
  active,
  onSelect,
  width,
}: {
  tab: TabName;
  active: TabName;
  onSelect(tab: TabName): void;
  /** 固定格宽，由 BottomTabs 按设计基准算好传进来 */
  width: number;
}): React.JSX.Element {
  const theme = useTheme();
  const styles = useStyles(makeStyles);
  const selected = tab === active;
  return (
    <HapticPressable
      testID={`tab-${tab}`}
      accessibilityRole="tab"
      accessibilityState={{ selected }}
      accessibilityLabel={TAB_LABEL[tab]}
      // 震感由下面的 onPress 决定：同页重复点不震，所以这里不自动震
      feedback="none"
      onPress={() => {
        // 切页给一档轻的确认感；不要在没有实际切换时也震（同页重复点）
        if (!selected) haptic('light');
        onSelect(tab);
      }}
      style={({ pressed }) => [
        styles.tab,
        { width },
        pressed && styles.tabPressed,
      ]}
    >
      {/*
        选中态是一块与底色相反的半透明（液态玻璃），不是描边：
        描边会把图标圈起来，像被框住的控件；一层淡玻璃更像「光落在这一格上」。
        未选中项保持原色，不压暗——「没选中」不等于「不能用」。

        玻璃块的颜色常驻、用 opacity 显隐：Android 上背景色从透明变成有色时，
        圆角轮廓不会跟着重建，块会变成直角（实测任务页正常、切到设置页就方了）。
      */}
      <View
        testID={`tab-glass-${tab}`}
        pointerEvents="none"
        style={[styles.tabGlass, !selected && styles.tabGlassHidden]}
      />
      <TabIcon
        tab={tab}
        color={selected ? theme.color.primary : theme.color.textSecondary}
      />
      <Text style={[styles.label, selected && styles.labelActive]}>
        {TAB_LABEL[tab]}
      </Text>
    </HapticPressable>
  );
}

/**
 * 底部导航。
 *
 * 一条浮在内容之上的胶囊，不是贴边横条：页面底色和胶囊都是白的，
 * 靠阴影与一圈极淡的描边把层次拉开，列表可以滚到它后面。
 *
 * 四格横排：任务 / 项目 / 新建任务 / 设置（原型 16L 的 dock）。
 * 「新建任务」是中间那颗黑色按钮，占的是普通一格的宽度，视觉上靠
 * 实心主色与更大的字号高出两侧 tab 一档。
 *
 * prod 构建隐藏项目格：胶囊**不拉满宽度**，改用「按三格算出的固定格宽」
 * 加上少一格的距离，整体居中变短。之前用 flex 均分，少一格就把剩下两格
 * 拉宽，同一颗按钮在两种包里大小不一样（真机对比很明显）。
 */
export function BottomTabs({
  active,
  onSelect,
  showProjects = true,
  onCreate,
  creating = false,
  createDisabled = false,
  createDisabledHint,
}: BottomTabsProps): React.JSX.Element {
  const theme = useTheme();
  const styles = useStyles(makeStyles);
  /*
    胶囊用绝对定位浮在内容之上，不参与父级的 flex 布局，
    因此拿不到根容器的底部让位——必须自己让出系统导航栏。
  */
  const insets = useSafeAreaInsets();
  const { width: windowWidth } = useWindowDimensions();
  /** 新建按钮的实测宽度；首帧还没有，用估计值兜底 */
  const [fabWidth, setFabWidth] = React.useState(0);

  /*
    单个 tab 的宽度 = 四格设计里 flex 均分出来的那一份再收窄一点：
    (可用宽度 - 左右内距 - 三条缝 - 新建按钮) / 3 - TAB_WIDTH_TRIM。
    分母固定是设计格数，不随 prod 少一格而变——这正是「保持原宽度」的意思。
  */
  const available = windowWidth - theme.gutter * 2;
  const measuredFab = fabWidth > 0 ? fabWidth : FAB_ESTIMATED_WIDTH;
  const tabWidth = Math.max(
    0,
    (available -
      theme.dock.padding * 2 -
      theme.dock.tabGap * DESIGN_TAB_COUNT -
      measuredFab) /
      DESIGN_TAB_COUNT -
      TAB_WIDTH_TRIM,
  );

  return (
    <View
      style={[
        styles.root,
        {
          paddingBottom: dockBottomPadding(
            insets.bottom,
            undefined,
            theme.dock,
          ),
        },
      ]}
      pointerEvents="box-none"
    >
      {/*
        胶囊宽度由内容决定（alignSelf: center），不再 stretch：
        格宽固定之后，少一格就自然短一截，不需要再算总宽。

        背景交给 FrostedPanel：真实模糊 + 半透明染色。
        列表滚到胶囊下面时，底下的文字被糊成色块，不再与 tab 标签抢注意力。
      */}
      <FrostedPanel
        testID="dock-panel"
        radius={theme.radius.pill}
        tint={theme.color.dockGlass}
        style={styles.dock}
      >
        <View pointerEvents="none" style={styles.dockSheen} />
        <TabButton
          tab="tasks"
          active={active}
          onSelect={onSelect}
          width={tabWidth}
        />
        {showProjects ? (
          <TabButton
            tab="projects"
            active={active}
            onSelect={onSelect}
            width={tabWidth}
          />
        ) : null}

        {/*
          新建按钮占中间一格，不绝对定位：
          它夹在两格 tab 之间，宽度由内容决定（图标 + 文字）。
        */}
        <HapticPressable
          testID="tab-create"
          accessibilityRole="button"
          accessibilityLabel="新建任务"
          accessibilityState={{ disabled: creating || createDisabled }}
          accessibilityHint={createDisabled ? createDisabledHint : undefined}
          disabled={creating || createDisabled}
          onLayout={event => {
            // 只在变化时写状态，否则每次布局都重渲染一遍
            const next = event.nativeEvent.layout.width;
            if (Math.abs(next - fabWidth) > 0.5) setFabWidth(next);
          }}
          onPress={onCreate}
          style={({ pressed }) => [
            styles.fab,
            pressed && styles.fabPressed,
            (creating || createDisabled) && styles.fabDisabled,
          ]}
        >
          <Icon
            name="plus"
            size={18}
            color={theme.color.primaryForeground}
            strokeWidth={2}
          />
          <Text style={styles.createLabel}>新建任务</Text>
        </HapticPressable>

        <TabButton
          tab="settings"
          active={active}
          onSelect={onSelect}
          width={tabWidth}
        />
      </FrostedPanel>
    </View>
  );
}

const makeStyles = (theme: Theme) =>
  StyleSheet.create({
    // 根容器本身透明：只有胶囊是白的，页面内容能从两侧与下方透出来
    root: {
      alignItems: 'center',
      backgroundColor: 'transparent',
      // 与页面大标题同一条左边界（原型 dock 左右各 18）
      paddingHorizontal: theme.gutter,
    },
    dock: {
      flexDirection: 'row',
      alignItems: 'center',
      /*
      不 stretch：宽度由内容决定，prod 少一格就自动短一截并居中。
      格宽固定在 TabButton 上（按四格设计算），这里不再用 flex 均分。
    */
      alignSelf: 'center',
      height: theme.dock.height,
      // 相邻两格之间留一条缝，把连成一片的点击区拆成独立落点
      gap: theme.dock.tabGap,
      paddingHorizontal: theme.dock.padding,
      /*
      底色 / 描边 / 阴影都由 FrostedPanel 负责：
      这里只留布局，避免两处各写一遍而慢慢走样。
    */
    },
    /*
    玻璃上沿的高光。

    纯半透明底在浅色页面上几乎看不出边界，靠这条 1px 的亮线把
    「一块玻璃压在这里」交代清楚；深色下换成更明显的白，否则会被底色吃掉。
  */
    dockSheen: {
      position: 'absolute',
      left: theme.radius.pill,
      right: theme.radius.pill,
      top: 0,
      height: StyleSheet.hairlineWidth * 2,
      borderRadius: theme.radius.pill,
      backgroundColor:
        theme.mode === 'dark'
          ? 'rgba(255,255,255,0.22)'
          : 'rgba(255,255,255,0.75)',
    },
    tab: {
      /*
      宽度不用 flex：由 TabButton 按「四格设计」算好后以 style 传入。
      prod 少一格时靠这一份固定宽度保持按钮大小不变。
    */
      height: theme.dock.height,
      alignItems: 'center',
      justifyContent: 'center',
      gap: 4,
      // 玻璃块是绝对定位的子级，超出 tab 的部分不裁掉会盖住相邻 tab
      overflow: 'hidden',
    },
    tabPressed: { opacity: 0.55 },
    /*
    激活层的玻璃块。

    四条内边距一致：上下取胶囊的 padding，左右铺满 tab（tab 本身已在
    胶囊的 padding 之内、彼此之间还有 tabGap）——玻璃块的四边因此与胶囊
    外框平行，四周留白相同。

    高度 = dock.height - 2 * padding = 52，与中间那颗「新建任务」等高，
    圆角 pill 得到横向胶囊，与外圈同一种形状语言。

    颜色常驻、靠 tabGlassHidden 的 opacity 关掉：Android 上背景色从无到有
    时圆角不会跟着重建，块会变直角（实测过）。
  */
    tabGlass: {
      position: 'absolute',
      left: GLASS_INSET_X,
      right: GLASS_INSET_X,
      top: theme.dock.padding,
      bottom: theme.dock.padding,
      borderRadius: theme.radius.pill,
      backgroundColor: theme.color.dockActiveGlass,
    },
    tabGlassHidden: { opacity: 0 },
    label: {
      ...theme.typography.caption,
      // 未选中也要读得清：faint 太接近禁用态的灰，容易和灰掉的新建按钮混淆
      color: theme.color.textMuted,
    },
    labelActive: { color: theme.color.primary, ...theme.typography.emphasis },

    /*
    新建按钮占中间一格。

    高度 52 落在胶囊（72 - 2×6 = 60）之内，上下各留 4；
    宽度由内容决定（图标 + 「新建任务」），左右 tab 靠 flex 均分剩下的空间。
  */
    fab: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 6,
      height: theme.dock.fab,
      paddingHorizontal: theme.space.gap + 2,
      borderRadius: theme.radius.pill,
      backgroundColor: theme.color.primary,
      shadowColor: '#000',
      shadowOpacity: 0.2,
      shadowRadius: 14,
      shadowOffset: { width: 0, height: 6 },
      elevation: 10,
    },
    fabPressed: { backgroundColor: theme.color.primaryPressed },
    fabDisabled: { opacity: 0.5 },
    createLabel: {
      ...theme.typography.description,
      color: theme.color.primaryForeground,
    },
  });

export default BottomTabs;
