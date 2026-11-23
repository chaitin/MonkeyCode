/**
 * [INPUT]: 依赖 AsyncStorage 与本机偏好键。
 * [OUTPUT]: 提供外观偏好、当前设备、首启标记的读写与订阅（useUI）。
 * [POS]: 界面偏好的唯一来源；不 import 认证或设备服务，避免循环依赖。
 * [PROTOCOL]: 键名与默认值见 docs/UI-REFACTOR-PLAN.md §P1。写盘失败不回滚内存值：
 *             用户看到的效果必须立刻生效，下次启动读不到就回到默认。
 */

import { useEffect, useState } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { resolvePrivateImageUri } from '../native/file-transfer';

import { asLocale, initialLocale, type Locale } from '../i18n';
import { DEFAULT_ACCENT, type AccentName } from '../ui/palettes';
import { OEM } from '../oem';
import {
  DEFAULT_DISPLAY_SCALE,
  asDisplayScale,
  type DisplayScale,
} from '../ui/scale';
import type { ThemeMode } from '../ui/ThemeProvider';
import { isDevBuild } from '../lib/android-device-info';

/** 存储键。改键名等于让所有用户回到默认值，不要随手改。 */
export const UI_KEYS = {
  themeMode: 'ui.themeMode',
  accent: 'ui.accent',
  /** 用户是否手动改过强调色；锁定的 OEM 包不看这个值，也不写它 */
  accentUserSet: 'ui.accentUserSet',
  /** 用户是否手动设置或清空过背景；与 accentUserSet 同构 */
  chatBackgroundUserSet: 'ui.chatBackgroundUserSet',
  motionReduced: 'ui.motionReduced',
  /**
   * 用户是否手动改过「精简动效」。
   *
   * 自动性能检测只能写 motionReduced，不能写这个标记；用户一旦手动切换，
   * 后续启动检测就完全不再覆盖他的选择。
   */
  motionReducedUserSet: 'ui.motionReducedUserSet',
  activeMachineId: 'ui.activeMachineId',
  /**
   * 上面那个设备属于哪个账号（`serverUrl#userId`）。
   *
   * 设备是账号下的资源：换了账号，之前选中的 machineId 在新账号里根本不存在，
   * 但它是持久化的，会被 `currentMachineId` 的兜底链沿用，
   * 于是新账号一进来就拿旧机器的 id 去取票，服务端回 device_not_found
   * （表现就是「添加新账号后还是之前那个账号」）。
   * 记下归属，换账号时一比就能清掉。
   */
  activeMachineAccount: 'ui.activeMachineAccount',
  introSeen: 'ui.introSeen',
  sessionGroups: 'ui.sessionGroups',
  /**
   * 侧栏各项目的展开状态。
   *
   * 外层键是缓存作用域（服务器 + 用户 + 设备），内层是项目 id：
   * 光用 project.id 会在换账号 / 换设备后串值——两台设备的项目 id
   * 可能一样，而「这个文件夹收没收起」是用户对那台设备上那份数据的态度（T1）。
   */
  drawerProjects: 'ui.drawerProjects',
  /**
   * 震动反馈开关。
   *
   * 默认开：触觉反馈是不占屏幕的确认信号，关掉它用户只能靠视觉去确认每一个动作。
   * 关过的用户写 '0'，不能与「还没设置过」混为一谈。
   */
  haptics: 'ui.haptics',
  /**
   * 显示比例档位（compact / standard / large）。
   *
   * 存档位字符串而不是倍数：以后调整三档的具体比例不必迁移旧数据。
   */
  displayScale: 'ui.displayScale',
  chatBackground: 'ui.chatBackground',
  chatBackgroundOpacity: 'ui.chatBackgroundOpacity',
  userMarkdown: 'ui.userMarkdown',
  /**
   * 对话内容从列表顶部开始排（默认开）还是贴底。
   *
   * 顶部对齐像文档，短对话从列表顶端往下排；关掉则像即时通讯，贴在输入框上方。
   * 这是纯阅读偏好，只影响本机渲染，不发给设备。
   */
  chatAlignTop: 'ui.chatAlignTop',
  /**
   * 对话顶部浮出的「消息定位气泡」开关（默认开）。
   *
   * 关闭后不再显示回到本轮提问的胶囊，只影响本机渲染，不发给设备。
   */
  messageAnchorBubble: 'ui.messageAnchorBubble',
  /**
   * 界面语言。
   *
   * 没存过时跟随系统（首次启动按手机语言选），一旦用户手动选过就一直是那个值。
   * 与其它偏好同一条读写路径，i18n 模块不另开存储。
   */
  locale: 'ui.locale',
  chatDebug: 'ui.chatDebug',
} as const;

export const CHAT_DEBUG_DEFAULTS = {
  visible: false, geometry: true, lifecycle: true, interaction: true,
  history: true, logging: false, countToast: false, disableVirtualScroll: false,
  disableAndroidBlur: false,
};
export type ChatDebugKey = keyof typeof CHAT_DEBUG_DEFAULTS;
function readChatDebug(raw: string | null | undefined) {
  const parsed = parseCollapsed(raw);
  // 未存过时按构建类型决定：开发包默认展开入口，正式包隐藏。
  const flags = { ...CHAT_DEBUG_DEFAULTS, visible: isDevBuild() };
  for (const key of Object.keys(flags) as ChatDebugKey[]) {
    if (typeof parsed[key] === 'boolean') flags[key] = parsed[key];
  }
  return flags;
}

export function setChatDebug(key: ChatDebugKey, value: boolean) {
  const chatDebug = { ...state.chatDebug, [key]: value };
  state = { ...state, chatDebug };
  persist(UI_KEYS.chatDebug, JSON.stringify(chatDebug));
  emit();
}

export interface UIState {
  chatDebug: typeof CHAT_DEBUG_DEFAULTS;
  themeMode: ThemeMode;
  accent: AccentName;
  chatBackground: string | null;
  /** Background opacity, 10%–50%; shared by the image and its header repaint. */
  chatBackgroundOpacity: number;
  userMarkdown: boolean;
  /** 对话内容顶部对齐（默认开）；false 时贴底（聊天软件形态） */
  chatAlignTop: boolean;
  /** 显示消息定位气泡（默认开）；关闭后不显示回到本轮提问的胶囊 */
  messageAnchorBubble: boolean;
  /** 精简动效：开启后页面切换不做位移与淡入 */
  motionReduced: boolean;
  /** 用户是否手动改过精简动效；true 后启动检测不再覆盖 */
  motionReducedUserSet: boolean;
  /** 震动反馈；关闭后所有触觉反馈静默跳过 */
  haptics: boolean;
  /** 显示比例档位：小 70% / 中 85% / 大 100% */
  displayScale: DisplayScale;
  /** 界面语言；首次启动由系统语言决定 */
  locale: Locale;
  /** 当前要连的设备；null 表示还没选过 */
  activeMachineId: string | null;
  /** activeMachineId 属于哪个账号（`serverUrl#userId`）；换账号时据此清空 */
  activeMachineAccount: string | null;
  /** 用户是否手动改过强调色；OEM 锁定时不写也不读 */
  accentUserSet: boolean;
  /** 用户是否手动设置或清空过背景 */
  chatBackgroundUserSet: boolean;
  /** 是否已经看过首次启动的功能介绍 */
  introSeen: boolean;
  /**
   * 任务列表各时间分组的展开状态。
   *
   * 只记用户手动改过的组：没有记录的组按分组自带的默认值（「更早」收起）。
   * 键是 SessionDayKind（today / yesterday / week / lastWeek / month / earlier），
   * 值 true 表示收起。故意不存数组，新增分组时不会因为旧数据缺项而报错。
   */
  sessionGroupsCollapsed: Record<string, boolean>;
  /**
   * 侧栏项目折叠状态：scope → projectId → 是否收起。
   *
   * 只记用户动过的项目，没记录的按展开处理（与侧栏原有默认一致）。
   * 不存平铺的 `scope:projectId` 键，避免项目 id 带分隔符时解析歧义。
   */
  drawerProjectsCollapsed: Record<string, Record<string, boolean>>;
  /** 偏好是否已经从磁盘读完；读完前不要渲染主界面，否则会闪一下默认主题 */
  ready: boolean;
}

export const DEFAULT_CHAT_BACKGROUND_OPACITY = 0.16;

function normalizeBackgroundOpacity(value: number): number {
  return Number.isFinite(value)
    ? Math.max(10, Math.min(50, Math.round(value * 100))) / 100
    : DEFAULT_CHAT_BACKGROUND_OPACITY;
}

const DEFAULT_STATE: UIState = {
  chatDebug: CHAT_DEBUG_DEFAULTS,
  themeMode: 'follow',
  accent: DEFAULT_ACCENT,
  chatBackground: null,
  chatBackgroundOpacity: DEFAULT_CHAT_BACKGROUND_OPACITY,
  userMarkdown: false,
  chatAlignTop: true,
  messageAnchorBubble: true,
  motionReduced: false,
  motionReducedUserSet: false,
  haptics: true,
  displayScale: DEFAULT_DISPLAY_SCALE,
  locale: initialLocale(),
  activeMachineId: null,
  activeMachineAccount: null,
  accentUserSet: false,
  chatBackgroundUserSet: false,
  introSeen: false,
  sessionGroupsCollapsed: {},
  drawerProjectsCollapsed: {},
  ready: false,
};

let state: UIState = { ...DEFAULT_STATE };
const listeners = new Set<() => void>();

function emit(): void {
  listeners.forEach(listener => listener());
}

/** 把任意字符串收窄成已知枚举，未知值回到默认，避免脏数据让界面变白。 */
function asThemeMode(value: string | null): ThemeMode {
  return value === 'light' || value === 'dark' || value === 'follow'
    ? value
    : DEFAULT_STATE.themeMode;
}

function asAccent(value: string | null): AccentName {
  if (!value) return DEFAULT_ACCENT;
  return Object.prototype.hasOwnProperty.call(ACCENT_SET, value)
    ? (value as AccentName)
    : DEFAULT_ACCENT;
}

/** Eight selectable presets; the retired green preset falls back to ink when restoring. */
const ACCENT_SET: Record<string, true> = {
  ink: true,
  clay: true,
  teal: true,
  blue: true,
  indigo: true,
  violet: true,
  pink: true,
  amber: true,
};

let loading: Promise<void> | null = null;

/**
 * 从磁盘读一次偏好。
 *
 * 多次调用共享同一个 Promise：启动时 App 与登录页可能同时等它，
 * 读两次会让 ready 抖动。
 */
export function loadUI(): Promise<void> {
  if (loading) return loading;
  loading = (async () => {
    try {
      // v3 的批量读是 getMany，返回 Record 而不是 [key, value][] 数组
      const map = await AsyncStorage.getMany([
        UI_KEYS.themeMode,
        UI_KEYS.accent,
        UI_KEYS.accentUserSet,
        UI_KEYS.chatBackgroundUserSet,
        UI_KEYS.motionReduced,
        UI_KEYS.motionReducedUserSet,
        UI_KEYS.activeMachineId,
        UI_KEYS.activeMachineAccount,
        UI_KEYS.introSeen,
        UI_KEYS.sessionGroups,
        UI_KEYS.haptics,
        UI_KEYS.displayScale,
        UI_KEYS.locale,
        UI_KEYS.drawerProjects,
        UI_KEYS.chatBackground,
        UI_KEYS.chatBackgroundOpacity,
        UI_KEYS.userMarkdown,
        UI_KEYS.chatAlignTop,
        UI_KEYS.messageAnchorBubble,
        UI_KEYS.chatDebug,
      ]);
      const storedMotionReduced = map[UI_KEYS.motionReduced];
      const storedMotionReducedUserSet =
        map[UI_KEYS.motionReducedUserSet];
      state = {
        themeMode: asThemeMode(map[UI_KEYS.themeMode] ?? null),
        chatDebug: readChatDebug(map[UI_KEYS.chatDebug]),
        accent: asAccent(map[UI_KEYS.accent] ?? null),
        chatBackground: resolvePrivateImageUri(
          map[UI_KEYS.chatBackground] || null,
        ),
        chatBackgroundOpacity: normalizeBackgroundOpacity(
          map[UI_KEYS.chatBackgroundOpacity]?.trim()
            ? Number(map[UI_KEYS.chatBackgroundOpacity])
            : DEFAULT_CHAT_BACKGROUND_OPACITY,
        ),
        userMarkdown: map[UI_KEYS.userMarkdown] === '1',
        // 只有明确写过的 '0' 才算关闭；读不到（老用户首次升级）保持默认开
        chatAlignTop: map[UI_KEYS.chatAlignTop] !== '0',
        messageAnchorBubble: map[UI_KEYS.messageAnchorBubble] !== '0',
        motionReduced: storedMotionReduced === '1',
        // 旧版本没有单独的「用户改过」标记：只要存过精简动效，就视为手动设置。
        // 自动检测会同时写 '0'，避免下次启动被误判成用户选择。
        motionReducedUserSet:
          storedMotionReducedUserSet == null
            ? storedMotionReduced != null
            : storedMotionReducedUserSet === '1',
        // 只有明确写过的 '0' 才算关闭；读不到（首次启动）保持默认开
        haptics: map[UI_KEYS.haptics] !== '0',
        displayScale: asDisplayScale(map[UI_KEYS.displayScale] ?? null),
        // 读不到就跟随系统；存过的值即使当前系统换了语言也保持用户选择
        locale: map[UI_KEYS.locale]
          ? asLocale(map[UI_KEYS.locale])
          : initialLocale(),
        activeMachineId: map[UI_KEYS.activeMachineId] || null,
        activeMachineAccount: map[UI_KEYS.activeMachineAccount] || null,
        accentUserSet: map[UI_KEYS.accentUserSet] === '1',
        chatBackgroundUserSet: map[UI_KEYS.chatBackgroundUserSet] === '1',
        introSeen: map[UI_KEYS.introSeen] === '1',
        sessionGroupsCollapsed: parseCollapsed(map[UI_KEYS.sessionGroups]),
        drawerProjectsCollapsed: parseCollapsedScopes(
          map[UI_KEYS.drawerProjects],
        ),
        ready: true,
      };
    } catch {
      // 读失败按首次启动处理：宁可多看一次介绍，也不要卡在空白页
      state = { ...DEFAULT_STATE, ready: true };
    }
    emit();
  })();
  return loading;
}

/**
 * 解析折叠状态。
 *
 * 解析失败返回空表：坏数据只该让分组回到默认展开，
 * 不该让整页偏好读取失败（那会连带主题一起回到默认）。
 */
function safeParse(raw: string | null | undefined): unknown {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return null;
  }
}

function parseCollapsed(
  raw: string | null | undefined,
): Record<string, boolean> {
  const parsed = safeParse(raw);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
  const out: Record<string, boolean> = {};
  for (const [key, value] of Object.entries(
    parsed as Record<string, unknown>,
  )) {
    if (typeof value === 'boolean') out[key] = value;
  }
  return out;
}

/**
 * 解析按作用域分层的折叠状态。
 *
 * 任何一层坏掉都只丢那一层：坏数据最多让侧栏回到默认展开，
 * 不该连带把主题之类的偏好一起打回默认。
 */
function parseCollapsedScopes(
  raw: string | null | undefined,
): Record<string, Record<string, boolean>> {
  const parsed = safeParse(raw);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
  const out: Record<string, Record<string, boolean>> = {};
  for (const [scope, value] of Object.entries(
    parsed as Record<string, unknown>,
  )) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) continue;
    const projects: Record<string, boolean> = {};
    for (const [projectId, collapsed] of Object.entries(
      value as Record<string, unknown>,
    )) {
      if (typeof collapsed === 'boolean') projects[projectId] = collapsed;
    }
    if (Object.keys(projects).length > 0) out[scope] = projects;
  }
  return out;
}

function persist(key: string, value: string | null): void {
  AsyncStorage.setItem(key, value ?? '').catch(() => undefined);
}

export function setThemeMode(mode: ThemeMode): void {
  if (state.themeMode === mode) return;
  state = { ...state, themeMode: mode };
  persist(UI_KEYS.themeMode, mode);
  emit();
}

export function setAccent(accent: AccentName): void {
  if (state.accent === accent) return;
  // 锁定的 OEM 包不记录「用户改过」：否则换回可编辑构建时会被误判成显式选择。
  state = { ...state, accent, ...(OEM.allowUserAccent ? { accentUserSet: true } : {}) };
  persist(UI_KEYS.accent, accent);
  if (OEM.allowUserAccent) persist(UI_KEYS.accentUserSet, '1');
  emit();
}

export function setChatBackground(value: string | null): void {
  state = { ...state, chatBackground: resolvePrivateImageUri(value), ...(OEM.allowUserBackground ? { chatBackgroundUserSet: true } : {}) };
  persist(UI_KEYS.chatBackground, value);
  if (OEM.allowUserBackground) persist(UI_KEYS.chatBackgroundUserSet, '1');
  emit();
}
export function setUserMarkdown(value: boolean): void {
  state = { ...state, userMarkdown: value };
  persist(UI_KEYS.userMarkdown, value ? '1' : '0');
  emit();
}

export function setChatAlignTop(value: boolean): void {
  if (state.chatAlignTop === value) return;
  state = { ...state, chatAlignTop: value };
  persist(UI_KEYS.chatAlignTop, value ? '1' : '0');
  emit();
}

export function setMessageAnchorBubble(value: boolean): void {
  if (state.messageAnchorBubble === value) return;
  state = { ...state, messageAnchorBubble: value };
  persist(UI_KEYS.messageAnchorBubble, value ? '1' : '0');
  emit();
}

export function setChatBackgroundOpacity(value: number): void {
  const opacity = normalizeBackgroundOpacity(value);
  if (state.chatBackgroundOpacity === opacity) return;
  state = { ...state, chatBackgroundOpacity: opacity };
  persist(UI_KEYS.chatBackgroundOpacity, String(opacity));
  emit();
}

export function setMotionReduced(reduced: boolean): void {
  const changed = state.motionReduced !== reduced;
  const alreadyUserSet = state.motionReducedUserSet;
  if (!changed && alreadyUserSet) return;
  state = {
    ...state,
    motionReduced: reduced,
    motionReducedUserSet: true,
  };
  if (changed) persist(UI_KEYS.motionReduced, reduced ? '1' : '0');
  if (!alreadyUserSet) persist(UI_KEYS.motionReducedUserSet, '1');
  emit();
}

/**
 * 启动性能检测的写入通道。
 *
 * 不设置 motionReducedUserSet：手动切换过之后，检测永远不能再改用户的选择。
 * 同时把标记写成 '0'，让旧数据迁移逻辑知道这是自动值而不是历史手动值。
 */
export function setMotionReducedAuto(reduced: boolean): void {
  if (state.motionReducedUserSet) return;
  if (state.motionReduced === reduced) {
    persist(UI_KEYS.motionReducedUserSet, '0');
    return;
  }
  state = { ...state, motionReduced: reduced };
  persist(UI_KEYS.motionReduced, reduced ? '1' : '0');
  persist(UI_KEYS.motionReducedUserSet, '0');
  emit();
}

export function setHaptics(value: boolean): void {
  if (state.haptics === value) return;
  state = { ...state, haptics: value };
  persist(UI_KEYS.haptics, value ? '1' : '0');
  emit();
}

/**
 * 改显示比例。
 *
 * 与其它外观偏好一样只写内存 + 磁盘：ThemeProvider 订阅 useUI，
 * 整棵界面会在下一次渲染换掉全套尺寸，不需要重启。
 */
export function setDisplayScale(scale: DisplayScale): void {
  if (state.displayScale === scale) return;
  state = { ...state, displayScale: scale };
  persist(UI_KEYS.displayScale, scale);
  emit();
}

/** 改界面语言；只写偏好，实际切换由 LocaleProvider 同步到 i18n 核心。 */
export function setLocalePreference(locale: Locale): void {
  if (state.locale === locale) return;
  state = { ...state, locale };
  persist(UI_KEYS.locale, locale);
  emit();
}

/** 账号键：服务器 + 用户。与设备缓存、角色配置用同一套口径。 */
export function accountKeyOf(serverUrl: string, userId: string): string {
  const server = serverUrl.trim().replace(/\/+$/, '').toLowerCase();
  return `${server}#${userId.trim()}`;
}

/**
 * 绑定当前登录账号；换了账号就把记住的设备清掉。
 *
 * 必须在算「当前设备」之前调用（App 的 wireSources 里）。
 * 首次登录（之前没记过账号）也走这里：那时 activeMachineId 本来就该是空的，
 * 清一次不会误伤。
 *
 * 冷启动时磁盘上的 activeMachineAccount 与恢复出来的账号一致，
 * 所以上次选的设备会被保留 —— 只有真的换了人才清。
 */
export function bindAccountKey(accountKey: string | null): void {
  if (state.activeMachineAccount === accountKey) return;
  state = {
    ...state,
    activeMachineAccount: accountKey,
    // 别人的设备 id 留着只会拿错票据，直接丢掉
    activeMachineId: null,
  };
  persist(UI_KEYS.activeMachineAccount, accountKey);
  persist(UI_KEYS.activeMachineId, null);
  emit();
}

export function setActiveMachineId(machineId: string | null): void {
  if (state.activeMachineId === machineId) return;
  state = { ...state, activeMachineId: machineId };
  persist(UI_KEYS.activeMachineId, machineId);
  emit();
}

/**
 * 记住某个时间分组是展开还是收起。
 *
 * 必须落盘：用户把「更早」展开之后，下次进来还应该看到展开的样子；
 * 只放内存的话每次冷启动都回到默认收起。
 */
export function setSessionGroupCollapsed(
  kind: string,
  collapsed: boolean,
): void {
  if (state.sessionGroupsCollapsed[kind] === collapsed) return;
  state = {
    ...state,
    sessionGroupsCollapsed: {
      ...state.sessionGroupsCollapsed,
      [kind]: collapsed,
    },
  };
  persist(UI_KEYS.sessionGroups, JSON.stringify(state.sessionGroupsCollapsed));
  emit();
}

/**
 * 记住侧栏某个项目是展开还是收起。
 *
 * `scope` 用 archiveScopeFor(machineId) 算出的「服务器 + 账号 + 设备」，
 * 换账号或换设备后各记各的，不会把别的机器上的文件夹状态套过来（T1）。
 */
export function setDrawerProjectCollapsed(
  scope: string,
  projectId: string,
  collapsed: boolean,
): void {
  if (!scope || !projectId) return;
  const current = state.drawerProjectsCollapsed[scope] ?? {};
  if (current[projectId] === collapsed) return;
  state = {
    ...state,
    drawerProjectsCollapsed: {
      ...state.drawerProjectsCollapsed,
      [scope]: { ...current, [projectId]: collapsed },
    },
  };
  persist(
    UI_KEYS.drawerProjects,
    JSON.stringify(state.drawerProjectsCollapsed),
  );
  emit();
}

export function setIntroSeen(seen: boolean): void {
  if (state.introSeen === seen) return;
  state = { ...state, introSeen: seen };
  persist(UI_KEYS.introSeen, seen ? '1' : '0');
  emit();
}

/** 读当前快照（非 hook，给事件回调与测试用）。 */
export function uiSnapshot(): UIState {
  return state;
}

/** 订阅偏好变化。 */
export function useUI(): UIState & {
  setThemeMode(mode: ThemeMode): void;
  setAccent(accent: AccentName): void;
  setMotionReduced(reduced: boolean): void;
  setMessageAnchorBubble(value: boolean): void;
  setHaptics(value: boolean): void;
  setActiveMachineId(machineId: string | null): void;
  /** 绑定当前账号；换了账号会清掉记住的设备 */
  bindAccountKey(accountKey: string | null): void;
  setIntroSeen(seen: boolean): void;
  setSessionGroupCollapsed(kind: string, collapsed: boolean): void;
  /** 记住侧栏某个项目是展开还是收起；按作用域隔离 */
  setDrawerProjectCollapsed(
    scope: string,
    projectId: string,
    collapsed: boolean,
  ): void;
} {
  const [, force] = useState(0);
  useEffect(() => {
    const listener = () => force(value => value + 1);
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }, []);
  return {
    ...state,
    setThemeMode,
    setAccent,
    setMotionReduced,
    setMessageAnchorBubble,
    setHaptics,
    setActiveMachineId,
    bindAccountKey,
    setIntroSeen,
    setSessionGroupCollapsed,
    setDrawerProjectCollapsed,
  };
}

/** 测试用：清掉内存状态与已读标记。 */
export function resetUIForTests(): void {
  state = { ...DEFAULT_STATE, ready: true };
  loading = null;
  emit();
}
