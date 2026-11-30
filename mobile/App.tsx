import { useMotionReduced } from './src/ui/motion';
/**
 * [INPUT]: 依赖登录态、设备目录、偏好 store、更新服务与各屏组件。
 * [OUTPUT]: 装配主题、登录态、页面状态机与任务抽屉；预取会话缓存，协调更新提醒和页面返回路径。
 * [POS]: 应用根组件；集中处理任务抽屉、路由、设备与账号上下文，不再渲染底部 dock。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 * 路由与返回路径见 docs/UI-REFACTOR-PLAN.md §P1；视觉基座见 §P0。
 */

import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  Alert,
  AppState,
  BackHandler,
  Keyboard,
  NativeModules,
  Platform,
  StatusBar,
  StyleSheet,
  View,
} from 'react-native';
import {
  initialWindowMetrics,
  SafeAreaProvider,
} from 'react-native-safe-area-context';

import { auth } from './src/auth/session';
import { IS_PROD_BUILD } from './src/build';
import { setUpdateServer, startAutomaticUpdates } from './src/update/service';
import { createLogger, describeError } from './src/lib/log';
import { autoReduceMotion } from './src/lib/motion-auto';
import { logEvent } from './src/log';
import { haptic, setHapticsEnabled } from './src/lib/haptics';
import {
  closeSheet,
  handleSheetBack,
  openSheet,
  sheetRequest,
  useSheetRequest,
  type SheetRequest,
} from './src/store/sheets';
import { ChatScreen } from './src/screens/ChatScreen';
import { ChatStatusSheet } from './src/components/ChatStatusSheet';
import { SettingsScreen } from './src/screens/SettingsScreen';
import {
  SettingsDetailScreen,
  type SettingsDetailPage,
} from './src/screens/SettingsDetailScreen';
import { LoginScreen } from './src/screens/LoginScreen';
import { IntroScreen } from './src/screens/IntroScreen';
import { PairingScreen } from './src/screens/PairingScreen';
import type { PairPayload } from './src/lib/qr-payload';
import { NoDeviceScreen } from './src/screens/NoDeviceScreen';
import { NewTaskScreen } from './src/screens/NewTaskScreen';
import { ProjectScreen, type ProjectChoice } from './src/screens/ProjectScreen';
import { ProjectsScreen } from './src/screens/ProjectsScreen';
import { ProjectsManageScreen } from './src/screens/ProjectsManageScreen';
import { DirectoryScreen } from './src/screens/DirectoryScreen';
import { ScanGuideSheet } from './src/components/ScanLoginButton';
import { WorkspaceDownloadSheet } from './src/components/WorkspaceDownloadSheet';
import { WorkspacePreviewSheet, WorkspaceScreen } from './src/screens/WorkspaceScreen';
import { AppearanceScreen } from './src/screens/AppearanceScreen';
import { RoleConfigScreen } from './src/screens/RoleConfigScreen';
import { ModelScreen } from './src/screens/ModelScreen';
import { ModelFormScreen } from './src/screens/ModelFormScreen';
import { SplashScreen } from './src/screens/SplashScreen';
import { EXIT_HINT, createBackExitGuard } from './src/lib/back-exit';
import { cancelQrScan, qrScanActive } from './src/native/qr-scanner';
import { offlineReadOnlyText } from './src/lib/link-failure';
import { setTrustedServerOrigin } from './src/lib/tls-trust';
import { isConnectable } from './src/lib/contract';
import {
  conversationScopeKey,
  isConversationRoute,
} from './src/lib/conversation-scope';
import {
  deviceEntryState,
  pickOfflineMachine,
  type DeviceEntryState,
} from './src/lib/device-entry';
import { setModelSource } from './src/store/models';
import { useResourceRecovery } from './src/store/resource-recovery';
import { tabScrollY } from './src/ui/home-scroll';
import { createNewProject } from './src/store/projects';
import {
  projectsErrorCode,
  projectsErrorText,
  type Project,
} from './src/api/projects';
import { projectName } from './src/lib/session-groups';
import { projectDisplayName } from './src/lib/project-tasks';
import { bindAccountKey, accountKeyOf } from './src/store/ui';
import { bindRoleConfig, roleKey } from './src/store/role';
import { configureClientReporting } from './src/report/reporter';
import { AppNav, AppTitle } from './src/components/AppNav';
import { TaskSidebar } from './src/components/TaskSidebar';
import { ConversationDrawer } from './src/components/ConversationDrawer';
import { DeviceSheet } from './src/components/DeviceSheet';
import { ServerSheet } from './src/components/ServerSheet';
import { AppUpdateSheet } from './src/components/AppUpdateSheet';
import { SettingsChoicesSheet } from './src/components/SettingsChoicesSheet';
import { ModelSheet } from './src/components/ModelSheet';
import { AttachmentSourceSheet } from './src/components/AttachmentButton';
import { WebAuthSheet } from './src/components/WebAuthSheet';
import { InAppToast } from './src/components/InAppToast';
import { ReplyBanner } from './src/components/ReplyBanner';
import { setDeviceSource, useDevices } from './src/store/devices';
import {
  allPinnedSessions,
  archiveSessions,
  deleteSessions,
  pinSessions,
  useSessionCreating,
} from './src/store/sessions';
import { exitSelection, useSessionSelection } from './src/store/selection';
import { loadUI, useUI } from './src/store/ui';
import { installLocales } from './src/i18n/locales';
import { LocaleProvider } from './src/i18n/LocaleProvider';
import { t } from './src/i18n';
import { prefetchTeamNames } from './src/store/account-groups';
import { useChatHistoryPrefetch } from './src/store/chat-prefetch';
import type { PendingAttachment } from './src/upload/attachments';
import { ThemeProvider, useTheme } from './src/ui/ThemeProvider';
import { useKeyboardHeight } from './src/ui/keyboard';
import { appKeyboardInset } from './src/ui/native-page-inset';
import { useWindowSafeAreaSource } from './src/ui/window-safe-area';
import {
  applySystemBarTheme,
  systemStatusBarProps,
} from './src/ui/system-bars';
import { showToast } from './src/ui/toast';
import { showAccountNotice } from './src/lib/account-notice';
import {
  RouteNavigator,
  usesSeparateNativePageStack,
} from './src/ui/RouteNavigator';
import { isSettingsRoute } from './src/ui/page-transition';
import type { AuthSession } from './src/types';

const log = createLogger('app');

/** 设备不可用时新建按钮的说明，与横幅用的是同一句。 */
const offlineReadOnlyHint = offlineReadOnlyText;

/** 启动页淡出时长，与 SplashScreen 内的动画时长一致。 */
const SPLASH_FADE_MS = 240;

/**
 * 页面路由。
 *
 * 设备不再进路由：它是全局选中态（store/ui 的 activeMachineId），
 * 因为原型里任务页、新建任务页、对话页都共用同一台设备。
 */
/** 从对话页返回新建页时要能一键回去的那个任务（T13）。 */
export interface ResumeTask {
  sessionId: string;
  cwd?: string;
  title?: string;
}

export type ConversationRoute =
  | { name: 'tasks' }
  | {
      name: 'newTask';
      from?: 'tasks' | 'projects';
      /** 从对话页按返回进来时带着上一个任务，新建页据此显示「回到 … 任务」 */
      resume?: ResumeTask;
    }
  | { name: 'chat'; sessionId: string; cwd?: string; title?: string };

export type PairingOrigin =
  | ConversationRoute
  | { name: 'intro'; autoScan?: number }
  | { name: 'accounts'; returnTo?: ConversationRoute; autoScan?: number };

export type Route =
  | { name: 'boot' }
  | { name: 'intro'; autoScan?: number }
  | { name: 'accounts'; returnTo?: ConversationRoute; autoScan?: number }
  | { name: 'pairing'; payload: PairPayload; returnTo: PairingOrigin }
  | { name: 'noDevice' }
  | ConversationRoute
  | { name: 'projects' }
  | { name: 'projectsManage' }
  | { name: 'project'; from?: 'tasks' | 'projects' }
  | {
      name: 'directory';
      target?: 'newTask' | 'newProject';
      from?: 'tasks' | 'projects';
    }
  | { name: 'workspace'; sessionId: string; cwd: string; title?: string }
  | { name: 'settings' }
  | { name: 'settingsDetail'; page: SettingsDetailPage; resourceId?: string }
  | { name: 'models' }
  | { name: 'modelForm'; modelId?: string }
  | { name: 'appearance' }
  | { name: 'roleConfig' }
  /**
   * 底部弹层路由（T27）。
   *
   * 模型选择与设备切换不再是自绘 Modal，而是原生栈里的 formSheet：
   * 进出场交给系统，页面在弹层下面保持挂载。弹什么由 store/sheets 决定，
   * 路由只保留可序列化的弹层种类；回调（onSelect）仍放在 store。
   */
  | { name: 'sheet'; kind?: SheetRequest['kind'] };

/** 返回上一层的映射；顶层返回 null 表示交回系统。 */
export function backRoute(route: Route): Route | null {
  switch (route.name) {
    case 'chat':
      /*
        对话页按返回：先落到新建对话页，并把刚才那个任务带过去（T13）。

        以前这里返回 null，落到「再按一次退出」——用户只是想回首页开个新对话，
        却被告知要退出应用，而且回不去刚看的任务（只能再从侧栏翻）。
        新建页会用 resume 渲染一个「回到 <任务名> 任务」的胶囊。
      */
      return {
        name: 'newTask',
        resume: {
          sessionId: route.sessionId,
          cwd: route.cwd,
          title: route.title,
        },
      };
    case 'workspace':
      return {
        name: 'chat',
        sessionId: route.sessionId,
        cwd: route.cwd,
        title: route.title,
      };
    case 'newTask':
      // 从项目页点「＋」进来的，返回要回项目页，否则用户会觉得跳错了 tab
      return route.from === 'projects' ? { name: 'projects' } : null;
    // 项目页与任务页是同级 Tab：返回交系统
    case 'projects':
      return null;
    case 'projectsManage':
      return { name: 'projects' };
    // 选择页返回它来的地方而不是固定回新建任务页：
    // 用户已经填了描述，不该整页丢掉；从项目管理来的要回管理页
    case 'project':
      return route.from === 'tasks'
        ? { name: 'tasks' }
        : { name: 'newTask', from: route.from };
    case 'directory':
      return route.target === 'newProject'
        ? { name: 'projectsManage' }
        : route.from === 'tasks'
        ? { name: 'tasks' }
        : { name: 'newTask', from: route.from };
    case 'models':
    case 'appearance':
    case 'roleConfig':
      return { name: 'settings' };
    case 'settingsDetail':
      return route.resourceId
        ? { name: 'settingsDetail', page: route.page }
        : { name: 'settings' };
    case 'modelForm':
      return { name: 'models' };
    case 'settings':
      return { name: 'tasks' };
    case 'accounts':
      return route.returnTo ?? { name: 'tasks' };
    case 'noDevice':
      return { name: 'accounts' };
    case 'pairing':
      return route.returnTo;
    // 弹层回到打开它的那一页；具体的上一页记在 App 的 sheetOrigin 里
    case 'sheet':
      return { name: 'tasks' };
    default:
      return null;
  }
}

/**
 * 把登录态注入设备服务。
 *
 * 设备服务不 import 认证模块（那会让两者无法独立测试和并行开发），
 * 而是接收一个「取 token」的函数。刷新由 auth 自己负责，这里只转发。
 */
function wireDeviceSource(session: AuthSession | null): void {
  if (!session) {
    setDeviceSource(null);
    return;
  }
  setDeviceSource({
    serverUrl: session.serverUrl,
    // 缓存按「服务器 + 用户 + 设备」隔离，userId 必须一起注入
    userId: session.userId,
    getToken: () => auth.accessToken(),
    // 没有 environment:read 的旧授权查不到云电脑，跳过而不是每轮吃 403
    scopes: session.scopes,
  });
}

/**
 * 把登录态注入模型服务。
 *
 * 模型目录直接读控制面（/api/v1/models），与设备无关；
 * 同样按「服务器 + 用户」隔离缓存。
 */
function wireModelSource(session: AuthSession | null): void {
  if (!session) {
    setModelSource(null);
    return;
  }
  setModelSource({
    serverUrl: session.serverUrl,
    userId: session.userId,
    getToken: () => auth.accessToken(),
  });
}

/**
 * 登录态变化时同时刷新两条目录来源、助手角色与「记住的设备」。
 *
 * 设备是账号下的资源：换账号必须先把 activeMachineId 清掉，
 * 否则新账号会拿旧账号的 machineId 去取票，服务端回 device_not_found
 * （表现就是「添加新账号后还是之前那个账号」）。
 * 清空后 App 会在新账号的设备目录到达后自动选中第一台可连的。
 */
function wireSources(session: AuthSession | null): void {
  wireDeviceSource(session);
  wireModelSource(session);
  // TLS 信任：产品 CA 只对本机服务端来源生效。退出登录必须清掉，
  // 否则上一个账号的服务器仍被信任。
  // 不 await：这条路径不紧跟请求，异步登记即可；探针那条（branding）必须 await。
  setTrustedServerOrigin(session ? session.serverUrl : null).catch(() => undefined);
  bindRoleConfig(session ? roleKey(session.serverUrl, session.userId) : null);
  bindAccountKey(
    session ? accountKeyOf(session.serverUrl, session.userId) : null,
  );
  /*
    启动时预取团队名（T18）：账号列表打开时直接用，不必先闪一下旧信息。
    异步、失败静默，不阻塞首屏。只在有登录态时做——退出登录后没必要
    再去探一遍所有账号的团队名。
  */
  if (session) {
    auth
      .listAccounts()
      .then(items => prefetchTeamNames(items.map(item => item.serverUrl)))
      .catch(() => undefined);
  }
  // 客户端信息上报：登录后注册本机设备，退出时停掉队列
  configureClientReporting(
    session
      ? {
          key: accountKeyOf(session.serverUrl, session.userId),
          serverUrl: session.serverUrl,
          // 每次取票都走 auth：token 过期时由它刷新，上报不自己管续期
          getToken: () => auth.accessToken(),
        }
      : null,
  );
}

function App({ appVersion }: { appVersion?: string }): React.JSX.Element {
  const [ready, setReady] = useState(false);
  // 字典在首帧之前就位：启动壳（SplashScreen）本身也要读文案。
  // installLocales 幂等，热重载与测试重复调用无副作用。
  installLocales();
  useEffect(() => {
    const startedAt = Date.now();
    loadUI()
      .catch(error => {
        logEvent('boot.stage', 'info', {
          scope: 'app',
          stage: 'prefs',
          ok: false,
          ms: Date.now() - startedAt,
          error,
        });
      })
      .finally(() => {
        logEvent('boot.stage', 'info', {
          scope: 'app',
          stage: 'prefs',
          ok: true,
          ms: Date.now() - startedAt,
        });
        setReady(true);
      });
  }, []);

  useEffect(() => {
    if (!ready) return;
    return autoReduceMotion();
  }, [ready]);

  const ui = useUI();
  const motionReduced = useMotionReduced();

  /*
    把「震动反馈」开关同步给 haptics：它是纯函数模块，不订阅 store，
    否则 lib 反向依赖 store 会绕成环。放在根组件上一次同步覆盖全应用。
  */
  useEffect(() => {
    setHapticsEnabled(ui.haptics);
  }, [ui.haptics]);

  if (!ready) {
    return (
      <SafeAreaProvider initialMetrics={initialWindowMetrics}>
        <View style={styles.boot}>
          <StatusBar barStyle="light-content" />
          <SplashScreen visible version={appVersion} />
        </View>
      </SafeAreaProvider>
    );
  }

  return (
    <SafeAreaProvider initialMetrics={initialWindowMetrics}>
      <ThemeProvider
        mode={ui.themeMode}
        accent={ui.accent}
        displayScale={ui.displayScale}
        motionReduced={motionReduced}
      >
        <LocaleProvider>
          <AppShell motionReduced={motionReduced} appVersion={appVersion} />
        </LocaleProvider>
      </ThemeProvider>
    </SafeAreaProvider>
  );
}

/** 路由状态机与页面外壳。拆出来是为了在 ThemeProvider 之内用 useTheme。 */
function AppShell({
  motionReduced,
  appVersion,
}: {
  motionReduced: boolean;
  appVersion?: string;
}): React.JSX.Element {
  const theme = useTheme();
  const [route, setRouteState] = useState<Route>({ name: 'boot' });
  /**
   * 启动时是否已经定过首屏。
   *
   * 定之前，restore() 内部触发的「无登录态」不能改路由，否则会先挂一屏
   * 登录页再切走（新安装能看到它退场）。
   */
  const startupRouted = useRef(false);
  const [session, setSession] = useState<AuthSession | null>(null);
  const [splash, setSplash] = useState<'on' | 'leaving' | 'off'>('on');
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [taskFormKey, setTaskFormKey] = useState(0);
  const openTasks = useCallback(() => {
    Keyboard.dismiss();
    setDrawerOpen(true);
  }, []);
  const { activeMachineId, introSeen, setIntroSeen, setActiveMachineId } =
    useUI();

  /** 新建任务页的选择结果与描述草稿，页面之间传递用 */
  const [picked, setPicked] = useState<{
    project?: ProjectChoice;
    directory?: string;
    draft?: string;
    attachments?: PendingAttachment[];
  }>({});

  /**
   * 项目页当前选中的项目。
   *
   * 放在 App 而不是项目页：任务页那颗「＋」也要知道用户正在看哪个项目，
   * 才能把 projectId 一起带进新建任务（否则新任务不归入项目视图）。
   */
  const [activeProject, setActiveProject] = useState<Project | null>(null);
  /** 选完目录、正在创建项目：期间底栏与按钮不响应重复提交 */
  const [creatingProject, setCreatingProject] = useState(false);

  const booted = useRef(false);

  /* ---------------- 任务列表多选 ---------------- */

  /*
    多选状态由 store/selection 持有：标题与底栏在这一层，选择圈在列表页，
    两者不是同一棵子树。这里只负责「把动作接到写操作上」。
  */
  const selection = useSessionSelection();
  /** 批量操作进行中：编辑条上的按钮全部禁用，避免连点重复提交 */
  const [bulkBusy, setBulkBusy] = useState(false);

  const archiveSelected = useCallback(async () => {
    if (bulkBusy || selection.count === 0) return;
    // 归档是「可撤回但确实动了东西」：给一档中等力度
    haptic('medium');
    setBulkBusy(true);
    try {
      const result = await archiveSessions(selection.ids);
      exitSelection();
      if (result.failed.length === 0) {
        showToast(t('app.archivedCount', { count: result.done.length }));
      } else if (result.done.length === 0) {
        showToast(
          t('app.archiveFailed', {
            reason: result.failed[0]?.reason ?? t('common.unknownReason'),
          }),
        );
      } else {
        showToast(
          t('app.archivedPartial', {
            done: result.done.length,
            failed: result.failed.length,
          }),
        );
      }
    } finally {
      setBulkBusy(false);
    }
  }, [bulkBusy, selection.ids, selection.count]);

  /**
   * 置顶 / 取消置顶所选。
   *
   * 方向按当前列表判断：选中的任务已经全部置顶时再点就是取消，
   * 与桌面端侧栏的批量置顶同一口径。置顶可撤回，不需要确认。
   */
  const pinSelected = useCallback(async () => {
    if (bulkBusy || selection.count === 0) return;
    const next = !allPinnedSessions(selection.ids);
    setBulkBusy(true);
    try {
      const result = await pinSessions(selection.ids, next);
      exitSelection();
      if (result.failed.length === 0) {
        showToast(
          next
            ? t('app.pinnedCount', { count: result.done.length })
            : t('app.unpinnedCount', { count: result.done.length }),
        );
      } else if (result.done.length === 0) {
        showToast(
          next
            ? t('app.pinFailed', {
                reason: result.failed[0]?.reason ?? t('common.unknownReason'),
              })
            : t('app.unpinFailed', {
                reason: result.failed[0]?.reason ?? t('common.unknownReason'),
              }),
        );
      } else {
        showToast(
          next
            ? t('app.pinnedPartial', {
                done: result.done.length,
                failed: result.failed.length,
              })
            : t('app.unpinnedPartial', {
                done: result.done.length,
                failed: result.failed.length,
              }),
        );
      }
    } finally {
      setBulkBusy(false);
    }
  }, [bulkBusy, selection.ids, selection.count]);

  /**
   * 删除所选。
   *
   * 归档可以反悔（任务还在归档区），删掉就没了，所以这里弹一次系统确认：
   * 原型 05L 没画这一步，但多选最容易误触，一条确认比一条道歉便宜。
   */
  const deleteSelected = useCallback(() => {
    if (bulkBusy || selection.count === 0) return;
    const count = selection.count;
    Alert.alert(
      t('app.deleteTasksTitle'),
      t('app.confirmDeleteTasks', { count }),
      [
        { text: t('common.cancel'), style: 'cancel' },
        {
          text: t('common.delete'),
          style: 'destructive',
          onPress: () => {
            // 不可撤销的动作先给一记警告级别的触觉，让手指知道「这下是真的」
            haptic('warning');
            void (async () => {
              setBulkBusy(true);
              try {
                const result = await deleteSessions(selection.ids);
                exitSelection();
                if (result.failed.length === 0) {
                  showToast(t('app.deletedCount', { count: result.done.length }));
                } else if (result.done.length === 0) {
                  showToast(
                    t('app.deleteFailed', {
                      reason:
                        result.failed[0]?.reason ?? t('common.unknownReason'),
                    }),
                  );
                } else {
                  showToast(
                    t('app.deletedPartial', {
                      done: result.done.length,
                      failed: result.failed.length,
                    }),
                  );
                }
              } finally {
                setBulkBusy(false);
              }
            })();
          },
        },
      ],
    );
  }, [bulkBusy, selection.count, selection.ids]);

  /* ---------------- 原生页面栈 ---------------- */
  const routeRef = useRef(route);
  routeRef.current = route;
  const settingsOrigin = useRef<Route>({ name: 'tasks' });
  const sheetOrigin = useRef<Route | null>(null);

  const setRoute = useCallback((next: Route) => {
    const current = routeRef.current;
    if (
      next.name === 'settings' &&
      [
        'tasks',
        'chat',
        'newTask',
        'projects',
        'projectsManage',
        'workspace',
      ].includes(current.name)
    ) {
      settingsOrigin.current = current;
    }
    const same =
      current.name === next.name &&
      JSON.stringify(current) === JSON.stringify(next);
    if (same) return;
    if (next.name !== 'sheet') Keyboard.dismiss();

    // 新建草稿由显式「新建任务」、创建成功或账号/设备切换清理；普通导航不清空。
    routeRef.current = next;
    setRouteState(next);
  }, []);

  useEffect(() => {
    if (splash !== 'off') return;
    setUpdateServer(auth.current()?.serverUrl ?? null);
    return startAutomaticUpdates(info => {
      const current = routeRef.current;
      // 不覆盖登录授权、设备选择等已有 sheet，也不打断正在下载或安装的更新弹层。
      if (sheetRequest() || current.name === 'sheet' || current.name === 'boot') return false;
      openSheet({ kind: 'app-update', info });
      return true;
    }, appVersion);
  }, [appVersion, setRoute, splash]);

  const openAccountManagement = useCallback(() => {
    const current = routeRef.current;
    const returnTo: ConversationRoute =
      current.name === 'tasks' ||
      current.name === 'chat' ||
      current.name === 'newTask'
        ? current
        : current.name === 'workspace'
        ? {
            name: 'chat',
            sessionId: current.sessionId,
            cwd: current.cwd,
            title: current.title,
          }
        : { name: 'tasks' };
    setRoute({ name: 'accounts', returnTo });
  }, [setRoute]);

  /*
    弹层路由（T27）。

    sheets store 里出现请求 → push `sheet`；关闭时回到打开它的那一页，
    等路由真的离开 `sheet` 之后再清请求——提前清会让退场动画里变空白。
  */
  const sheet = useSheetRequest();
  /**
   * 上一份弹层请求。
   *
   * 关闭时路由会先变回原页面、再播 pop 动画；如果这时立刻让 pageFor 读到 null，
   * 退场动画里就是一块空白。留一份副本，让弹层内容撑到真正卸载为止。
   */
  const lastSheet = useRef<ReturnType<typeof sheetRequest>>(null);
  if (sheet) lastSheet.current = sheet;
  const shownSheet = sheet ?? lastSheet.current;
  const dismissSheet = useCallback(() => {
    setRoute(sheetOrigin.current ?? { name: 'tasks' });
  }, [setRoute]);

  useEffect(() => {
    if (sheet && routeRef.current.name !== 'sheet') {
      sheetOrigin.current = routeRef.current;
      setRoute({ name: 'sheet', kind: sheet.kind });
      return;
    }
    if (
      sheet &&
      routeRef.current.name === 'sheet' &&
      routeRef.current.kind !== sheet.kind
    ) {
      setRoute({ name: 'sheet', kind: sheet.kind });
      return;
    }
    if (!sheet && routeRef.current.name !== 'sheet') {
      // 路由已经回到页面：这时候清掉请求，弹层组件才会卸载
      return;
    }
    if (!sheet && routeRef.current.name === 'sheet') {
      // 请求被外部清掉（例如页面卸载）：直接退回上一页，避免空弹层
      dismissSheet();
    }
  }, [dismissSheet, setRoute, sheet]);

  useEffect(() => {
    if (route.name === 'sheet') return;
    /*
      路由离开弹层有两种原因：
        1. 程序关的（点 X、转系统浏览器）——请求里已经处理过；
        2. 用户下拉手势关的（原生 formSheet）——没有任何按钮回调。
      第 2 种必须补一次 onDismiss，否则授权页关了但 signIn 还挂着，
      按钮要禁用三分钟。是否算「放弃」由请求自己判断（已回调 / 已转浏览器都不算）。
    */
    const leaving = sheetRequest();
    closeSheet();
    if (leaving?.kind === 'webauth') leaving.onDismiss();
  }, [route.name]);

  // Register before restore: an initial system-camera link must survive boot routing.
  const pendingPairing = useRef<PairPayload | null>(null);
  const startPairing = useCallback(
    (payload: PairPayload, origin?: PairingOrigin) => {
      const current = routeRef.current;
      const returnTo: PairingOrigin =
        origin ??
        (current.name === 'pairing'
          ? current.returnTo
          : current.name === 'intro' ||
            current.name === 'accounts' ||
            current.name === 'tasks' ||
            current.name === 'chat' ||
            current.name === 'newTask'
          ? current
          : { name: 'tasks' });
      setRoute({ name: 'pairing', payload, returnTo });
    },
    [setRoute],
  );
  useEffect(() => {
    auth.setPairingHandler?.(payload => {
      if (!startupRouted.current) {
        pendingPairing.current = payload;
        return;
      }
      startPairing(payload);
    });
    return () => auth.setPairingHandler?.(null);
  }, [startPairing]);

  // 启动：恢复登录态 → 决定首屏
  useEffect(() => {
    if (booted.current) return;
    booted.current = true;
    const bootStartedAt = Date.now();
    let cancelled = false;
    (async () => {
      const restoreStartedAt = Date.now();
      const done = log.timed('启动恢复登录态');
      const restored = await auth
        .restore({ backgroundRefresh: true })
        .catch(error => {
          log.warn('restore 抛错', describeError(error));
          return null;
        });
      done();
      if (cancelled) return;
      log.info('启动路由', {
        signedIn: Boolean(restored),
        userId: restored?.userId,
      });
      logEvent('boot.stage', 'info', {
        scope: 'app',
        stage: 'auth',
        ok: Boolean(restored),
        ms: Date.now() - restoreStartedAt,
      });
      logEvent('boot.stage', 'info', {
        scope: 'app',
        stage: 'route',
        ok: true,
        signed_in: Boolean(restored),
        ms: Date.now() - bootStartedAt,
      });
      setSession(restored);
      wireSources(restored);

      /*
        首屏定了以后才允许 onChange 改路由。

        定这个标记要早于 setRouteState：restore() 内部会把会话置空，
        那一下会触发 onChange，如果那时就让它跳 accounts，栈里会先挂一个
        登录页，等这首屏真正落地时用户能看到它退场——表现就是
        「新安装先进【登录服务器】，再跳到欢迎页」。
      */
      startupRouted.current = true;
      const initialRoute: PairingOrigin = restored
        ? { name: 'tasks' }
        : introSeen
        ? { name: 'accounts' }
        : { name: 'intro' };
      const payload = pendingPairing.current;
      pendingPairing.current = null;
      const nextRoute: Route = payload
        ? { name: 'pairing', payload, returnTo: initialRoute }
        : initialRoute;
      routeRef.current = nextRoute;
      setRouteState(nextRoute);
      setSplash('leaving');
      setTimeout(() => {
        if (!cancelled) setSplash('off');
      }, SPLASH_FADE_MS);
    })().catch(error => log.warn('启动流程异常', describeError(error)));
    return () => {
      cancelled = true;
    };
  }, [introSeen]);

  // 登录态变化（自动刷新失败、退出）时同步设备服务与路由
  useEffect(() => {
    return auth.onChange(next => {
      log.info('登录态变化', { signedIn: Boolean(next), userId: next?.userId });
      setSession(next);
      setUpdateServer(next?.serverUrl ?? null);
      wireSources(next);
      /*
        启动阶段不跳路由。

        restore() 在「本机没有登录态」时会 setSession(null)，这里跟着跳
        accounts 就会让首屏先是一个登录页，等真正的首屏（新安装是欢迎页）
        落地时它才退场——用户看到的是「先进登录服务器，再跳到欢迎页」。
        会话本身照样同步：上面两行已经做完了。
      */
      if (!startupRouted.current) return;
      if (!next) setRouteState({ name: 'accounts' });
    });
  }, []);

  /* ---------------- 返回键 ---------------- */

  const exitGuard = useRef(
    createBackExitGuard({ onHint: () => showToast(EXIT_HINT) }),
  );

  useEffect(() => {
    const subscription = AppState.addEventListener('change', next => {
      if (next === 'active') exitGuard.current.reset();
    });
    return () => subscription.remove();
  }, []);

  useEffect(() => {
    const subscription = BackHandler.addEventListener(
      'hardwareBackPress',
      () => {
        /*
          扫码界面开着时，返回键先关相机。

          Android 上这个按键到不了原生覆盖层自己注册的 OnBackPressedCallback：
          Bridgeless 的 ReactHostImpl.onBackPressed() 直接把 hardwareBackPress
          发给 JS 并返回 true，系统不再往下派发。所以由这里认出扫码状态、
          通知原生收尾；否则会一路走到「再按一次退出」，把相机留在黑屏上。
        */
        if (qrScanActive()) {
          haptic('light');
          cancelQrScan();
          return true;
        }
        if (drawerOpen && bulkBusy) return true;
        // 多选优先于一切导航：返回键先退出多选，再按一次才走正常的返回
        if (selection.active) {
          haptic('light');
          exitSelection();
          return true;
        }
        // 弹层优先于页面返回：先收起它，再按一次才离开当前页
        if (route.name === 'sheet') {
          /*
            弹层内容可能自带历史（授权页 WebView）。它先有机会消费这次返回：
            点进授权页的子页面之后按返回，应该后退一页而不是整个弹层消失。
          */
          haptic('light');
          if (handleSheetBack()) return true;
          dismissSheet();
          return true;
        }
        /*
          设置栈打开时，抽屉只是留在下面；返回应先退页面，
          不能把不可见的抽屉关掉，让用户按两次返回。
        */
        if (drawerOpen && !isSettingsRoute(route)) {
          setDrawerOpen(false);
          return true;
        }
        /*
          还没登录时，返回键不该把人送进主界面。

          未登录时账号页没有可返回的对话页面，
          于是底栏还在、内容全空——用户看到的是「一个空的任务列表」，
          而且退不回去，只能杀进程重来。这条路上唯一正确的行为是：
          没有登录态时，返回就是「是否退出应用」。
        */
        if (!session) {
          return exitGuard.current.handle();
        }
        const previous =
          route.name === 'settings' ? settingsOrigin.current
          : backRoute(route);
        if (previous) {
          haptic('light');
          setRoute(previous);
          return true;
        }
        return exitGuard.current.handle();
      },
    );
    return () => subscription.remove();
  }, [
    bulkBusy,
    dismissSheet,
    drawerOpen,
    route,
    session,
    setRoute,
    selection.active,
  ]);

  /* ---------------- 设备 ---------------- */

  const {
    devices,
    loading: devicesLoading,
    refreshSilently: refreshDevicesSilently,
    updatedAt: devicesUpdatedAt,
  } = useDevices();

  /**
   * 静默刷新设备目录。
   *
   * 给「安装桌面端」页的轮询用：必须稳定引用，否则每次渲染都会重置定时器。
   * silent=true 不切 loading，轮询期间页面不会闪骨架。
   */
  const pollDevices = useCallback(() => {
    refreshDevicesSilently().catch(() => undefined);
  }, [refreshDevicesSilently]);

  const connectable = useMemo(() => devices.filter(isConnectable), [devices]);
  const prefetchMachines = useMemo(
    () => connectable.map(device => device.machineId),
    [connectable],
  );
  useChatHistoryPrefetch(
    session ? accountKeyOf(session.serverUrl, session.userId) : null,
    prefetchMachines,
  );

  /**
   * 当前设备。
   *
   * 优先用用户选过的；选过的那台不在了（被撤销、换了账号）就回落到第一台可连的，
   * 并把回落结果写回偏好——否则每次启动都要重新算一遍。
   */
  const currentMachineId = useMemo(() => {
    if (
      activeMachineId &&
      connectable.some(d => d.machineId === activeMachineId)
    ) {
      return activeMachineId;
    }
    if (connectable.length > 0) return connectable[0].machineId;

    /*
      一台可连的都没有时按下面两步兜底，顺序不能反：

      1. 目录里有「装了且开了远程访问、只是离线」的设备 → 用它。
         它的任务列表可以离线查看，下拉刷新即可恢复。
      2. 目录本身没拉到（断网、服务端不可达）→ 沿用上次记住的那台。
         这时手上唯一的信息就是「用户上次在用哪台」，
         而缓存正是按 machineId 存的，选它才能把任务列表显示出来。
         不兜这一步，断网时用户会被丢进「没有可用的设备」，
         明明本机存着上次的任务。
    */
    return (
      pickOfflineMachine(devices, activeMachineId) ??
      activeMachineId ??
      undefined
    );
  }, [activeMachineId, connectable, devices]);

  useEffect(() => {
    if (currentMachineId && currentMachineId !== activeMachineId) {
      setActiveMachineId(currentMachineId);
    }
  }, [currentMachineId, activeMachineId, setActiveMachineId]);

  useResourceRecovery(
    session ? `${session.serverUrl}\n${session.userId}` : null,
    currentMachineId ?? null,
    connectable.some(device => device.machineId === currentMachineId),
  );

  // 换设备等于换一份项目列表：旧设备选中的项目 id 在新设备上没有意义
  useEffect(() => {
    setActiveProject(null);
    setPicked({});
  }, [currentMachineId]);

  const currentDevice = useMemo(
    () => devices.find(d => d.machineId === currentMachineId),
    [devices, currentMachineId],
  );

  /* ---------------- 回调 ---------------- */

  /**
   * 回「新对话」页。
   *
   * 换设备或换账号之后，旧的会话两边都不再成立：它属于上一台机器或上一个
   * 账号，留在原地会看到一份不属于当前作用域的记录，接着发消息还会打到
   * 已经换掉的设备上。所以统一回新建任务页，等用户重新开始。
   */
  const resetToNewConversation = useCallback(() => {
    setPicked({});
    setTaskFormKey(key => key + 1);
    setRoute({ name: 'tasks' });
  }, [setRoute]);

  const onSignedIn = useCallback(
    (next: AuthSession) => {
      log.info('登录成功，进入任务列表', { userId: next.userId });
      showAccountNotice(next, 'login').catch(() => undefined);
      setSession(next);
      wireSources(next);
      setIntroSeen(true);
      setRoute({ name: 'tasks' });
    },
    [setRoute, setIntroSeen],
  );

  const onAccountSwitched = useCallback(
    (next: AuthSession) => {
      log.info('账号菜单切换成功', { userId: next.userId });
      showAccountNotice(next, 'switch').catch(() => undefined);
      setSession(next);
      wireSources(next);
      resetToNewConversation();
    },
    [resetToNewConversation],
  );

  /*
    作用域（账号 + 设备）一变，就不再留在对话页。

    账号切换是显式的（走上面那个回调），设备却可能被动变化：用户自己切，
    或者当前这台掉线后 currentMachineId 回落到目录里另一台。两条路径都在这里
    收敛成一个结论：对话页里的会话属于旧作用域，直接回新对话页。

    设备切换弹层是从对话页（或侧栏）上打开的，此时路由是 sheet，
    所以还要把 sheetOrigin 一起改掉——不然关掉弹层又弹回旧会话。
  */
  const scopeKey = conversationScopeKey({
    serverUrl: session?.serverUrl,
    userId: session?.userId,
    machineId: currentMachineId,
  });
  const scopeRef = useRef(scopeKey);
  useEffect(() => {
    if (scopeRef.current === scopeKey) return;
    scopeRef.current = scopeKey;
    if (
      sheetOrigin.current !== null &&
      isConversationRoute(sheetOrigin.current)
    ) {
      sheetOrigin.current = { name: 'tasks' };
    }
    if (isConversationRoute(routeRef.current)) resetToNewConversation();
  }, [scopeKey, resetToNewConversation]);

  useEffect(() => {
    setDrawerOpen(false);
    setPicked({});
    settingsOrigin.current = { name: 'tasks' };
    exitSelection();
  }, [session?.serverUrl, session?.userId]);

  const openDevicePicker = () => {
    if (!currentMachineId) return;
    Keyboard.dismiss();
    openSheet({
      kind: 'device',
      machineId: currentMachineId,
      onSelect: machineId => {
        if (machineId !== currentMachineId) {
          sheetOrigin.current = { name: 'tasks' };
          setActiveMachineId(machineId);
        }
      },
    });
  };

  const signOut = useCallback(async () => {
    log.info('退出登录');
    await auth
      .signOut()
      .catch(error => log.warn('signOut 抛错', describeError(error)));
    setSession(null);
    wireSources(null);
    setActiveMachineId(null);
    setRoute({ name: 'accounts' });
  }, [setRoute, setActiveMachineId]);

  const openCreatedSession = useCallback(
    (sessionId: string, cwd: string) => {
      setPicked({});
      setTaskFormKey(key => key + 1);
      setRoute({ name: 'chat', sessionId, cwd });
    },
    [setRoute],
  );

  const creating = useSessionCreating();

  /** tab 栏的「＋」：进新建任务页，不再直接建空会话 */
  const onPressCreate = useCallback(() => {
    if (!currentMachineId) return;
    /*
      项目页上点「＋」时预填当前项目：用户正在看某个项目，
      下一个任务默认属于它；从任务页点则不带项目（全部任务视角）。

      cwd 必须用项目的**首目录**：服务端 session/new 会校验
      `project.cwd === cwd`，传其它目录会被 project_folder_mismatch 拒绝。
      首目录缺失时不预填——多目录项目等协议支持「按目录建任务」再放开。
    */
    const fromProjects = route.name === 'projects';
    const primary = activeProject?.directories[0];
    const project =
      fromProjects && activeProject && primary && !primary.missing
        ? {
            id: activeProject.id,
            name: projectDisplayName(activeProject),
            cwd: primary.path,
            missing: activeProject.missing,
          }
        : undefined;
    setTaskFormKey(key => key + 1);
    setPicked(project ? { project } : {});
    // 带上来源，新建任务页的返回键才知道回哪个 tab
    setRoute(
      fromProjects ? { name: 'newTask', from: 'projects' } : { name: 'tasks' },
    );
  }, [currentMachineId, route.name, activeProject, setRoute]);

  /**
   * 用选好的目录创建项目。
   *
   * 名称取目录末段（`projectName` 会过滤 chat-<uuid> 这类运行时目录）；
   * 取不到时用整段路径的末段兜底，保证服务端不会因为空名拒绝。
   * 成功与否都回到项目管理页：失败时用户在列表里能直接重试。
   */
  const createProjectFromDirectory = useCallback(
    async (path: string) => {
      if (!currentMachineId || creatingProject) return;
      const tail = path
        .trim()
        .replace(/[\\/]+$/, '')
        .split(/[\\/]/)
        .pop();
      const name = projectName(path) || tail || t('app.unnamedProject');
      setCreatingProject(true);
      try {
        const created = await createNewProject(currentMachineId, name, path);
        setActiveProject(created);
        showToast(t('app.projectCreated'));
      } catch (error) {
        const code = projectsErrorCode(error);
        log.warn('创建项目失败', { code, path });
        showToast(projectsErrorText(code));
      } finally {
        setCreatingProject(false);
        setRoute({ name: 'projectsManage' });
      }
    },
    [currentMachineId, creatingProject, setRoute],
  );

  /* ---------------- 页面 ---------------- */

  /*
    设备目录决定的入口状态。

    必须等目录真正拉过一次（devicesUpdatedAt）：冷启动第一帧 devices 是空数组，
    直接判定会先把引导页顶上来，一秒后才换成真正的列表。

    只看「有没有成功拉过一次」，不看 devicesError：
    失败时 store 保留着上一次的列表，用那份判定比「什么都不判定」更准。
    之前把 error 也当成 null，轮询（安装引导页每 3 秒一次）碰到一次网络抖动
    就会把已经算好的 enable 打回 null，页面文案从「开启远程访问 + 前两步打勾」
    退回「安装桌面端 + 全无勾」——用户正看着页面，勾会自己消失。
  */
  const entryState: DeviceEntryState | null =
    devicesUpdatedAt === null ? null : deviceEntryState(devices);

  /**
   * 当前设备不可用（离线 / 都不可连）。
   *
   * 「仅能查看历史对话」意味着新建任务也不该能点：建会话要向那台电脑发请求，
   * 注定失败。让它可点会把人带进新建页填一堆东西再失败，比按钮灰着更糟。
   */
  const deviceUnavailable = connectable.length === 0;

  /*
    设备上线状态与路由保持一致。

    这一页是独立的全屏引导（原型 03 有自己的返回键、没有底部 dock），
    不是任务页的内容区——嵌进去会出现「任务」大标题压着「安装桌面端」。
    所以用路由切换而不是条件渲染，两个布局永不同时存在。
  */
  useEffect(() => {
    if (!session || route.name === 'boot' || entryState === null) return;

    /*
      只有「一台设备都没有」才进引导页。
      offline 是可读状态，必须留在任务页（与在线唯一的差别是顶部提示）。

      「装了但没开远程访问」**不主动跳转**，两种落地方式：
      - 已经停在安装引导页：页面自身的文案与打勾随设备目录更新，
        从「安装桌面端」变成「开启桌面端远程访问」，无需换页。
      - 已经在任务页：顶部提示「本设备已关闭远程访问」，列表读缓存、
        新建与发送禁用。把整页顶走会让用户连缓存都看不到，
        而他其实只是刚才在电脑上把开关关了。

      两者分派在各自的页面里做，路由只负责「一台设备都没有」这一种硬情况。
    */
    if (entryState === 'setup' && route.name === 'tasks') {
      setRoute({ name: 'noDevice' });
    } else if (
      route.name === 'noDevice' &&
      (entryState === 'online' || entryState === 'offline')
    ) {
      // 设备真的可用了：从引导页回列表
      setRoute({ name: 'tasks' });
    }
  }, [entryState, session, route.name, setRoute]);

  const pageFor = (r: Route): React.ReactNode => {
    switch (r.name) {
      case 'intro':
        return (
          <IntroScreen
            onSignedIn={onSignedIn}
            onPairing={payload => startPairing(payload, r)}
            onRescan={() => setRoute({ ...r, autoScan: Date.now() })}
            autoScan={r.autoScan}
          />
        );

      case 'pairing':
        return (
          <PairingScreen
            payload={r.payload}
            onSignedIn={onSignedIn}
            active={
              route.name === 'pairing' &&
              route.payload.pairingId === r.payload.pairingId
            }
            onCancel={() => setRoute(r.returnTo)}
            /*
              失败后重新扫码：配对链接里的 secret 一次性，原地重试拿不到新的，
              所以回到来时的页面并让它直接拉起扫码界面。
              来时的页面没有扫码能力（例如从对话页经系统相机深链进来）时只返回。
            */
            onRescan={() => {
              const origin = r.returnTo;
              setRoute(
                origin.name === 'intro' || origin.name === 'accounts'
                  ? { ...origin, autoScan: Date.now() }
                  : origin,
              );
            }}
          />
        );

      case 'accounts':
        return (
          <LoginScreen
            managing={Boolean(session)}
            autoScan={r.autoScan}
            onRescan={() => setRoute({ ...r, autoScan: Date.now() })}
            onSwitched={onAccountSwitched}
            onBack={
              session
                ? () => setRoute(backRoute(r) ?? { name: 'tasks' })
                : undefined
            }
            onSignedIn={onSignedIn}
            onPairing={payload => startPairing(payload, r)}
          />
        );

      case 'noDevice':
        return (
          <NoDeviceScreen
            serverUrl={session?.serverUrl ?? ''}
            deviceCount={devices.length}
            /*
              判据直接用「目录里有没有设备」，与页面上的「已发现 N 台」同一个来源。
              走 deviceEntryState 会多一层 executionSupported / compatible 过滤，
              结果可能出现「已发现 1 台」却仍写着「安装桌面端」——
              用户明明在电脑上装好了、也登录了同一账号，页面却让他重装一遍。

              只要目录里有条目，就说明桌面端已经装上并登录（否则不会出现在
              这个账号的目录里），剩下的一步必然是「打开远程访问」。
            */
            state={devices.length > 0 ? 'enable' : 'setup'}
            onRefresh={pollDevices}
            onBack={() => setRoute({ name: 'accounts' })}
          />
        );

      case 'projects':
        return (
          <ProjectsScreen
            machineId={currentMachineId ?? ''}
            selectedProjectId={activeProject?.id ?? null}
            onSelectProject={setActiveProject}
            onOpenSession={(sessionId, cwd, title) =>
              setRoute({ name: 'chat', sessionId, cwd, title })
            }
            onOpenManage={() => setRoute({ name: 'projectsManage' })}
          />
        );

      case 'projectsManage':
        return (
          <ProjectsManageScreen
            machineId={currentMachineId ?? ''}
            onBack={() => setRoute({ name: 'projects' })}
            onAddProject={() =>
              setRoute({ name: 'directory', target: 'newProject' })
            }
            onOpenProject={project => {
              setActiveProject(project);
              setRoute({ name: 'projects' });
            }}
          />
        );

      case 'tasks':
      case 'newTask': {
        const from = r.name === 'tasks' ? 'tasks' : r.from;
        return (
          <NewTaskScreen
            key={`task-form:${currentMachineId ?? 'none'}:${taskFormKey}`}
            machineId={currentMachineId ?? ''}
            project={picked.project}
            directory={picked.directory}
            draft={picked.draft ?? ''}
            onDraftChange={draft => setPicked(prev => ({ ...prev, draft }))}
            attachments={picked.attachments ?? []}
            onAttachmentsChange={attachments =>
              setPicked(prev => ({ ...prev, attachments }))
            }
            onOpenTasks={openTasks}
            onPressDevice={openDevicePicker}
            unavailableHint={
              deviceUnavailable
                ? entryState === 'enable'
                  ? t('app.offlineReadOnly')
                  : devicesLoading
                  ? t('app.loadingDevices')
                  : offlineReadOnlyHint()
                : undefined
            }
            onBack={() =>
              setRoute(
                from === 'projects' ? { name: 'projects' } : { name: 'tasks' },
              )
            }
            onPickProject={() => setRoute({ name: 'project', from })}
            onPickDirectory={() => setRoute({ name: 'directory', from })}
            onClearPick={() =>
              setPicked(prev => ({
                project: undefined,
                directory: undefined,
                draft: prev.draft,
                attachments: prev.attachments,
              }))
            }
            onCreated={openCreatedSession}
            onOpenSession={(sessionId, cwd, title) =>
              setRoute({ name: 'chat', sessionId, cwd, title })
            }
            resumeTask={r.name === 'newTask' ? r.resume : undefined}
          />
        );
      }

      case 'project':
        return (
          <ProjectScreen
            machineId={currentMachineId ?? ''}
            onBack={() =>
              setRoute(
                r.from === 'tasks'
                  ? { name: 'tasks' }
                  : { name: 'newTask', from: r.from },
              )
            }
            onPick={project => {
              setPicked(prev => ({ ...prev, project, directory: undefined }));
              setRoute(
                r.from === 'tasks'
                  ? { name: 'tasks' }
                  : { name: 'newTask', from: r.from },
              );
            }}
          />
        );

      case 'directory':
        return (
          <DirectoryScreen
            key={JSON.stringify([session?.serverUrl, session?.userId, currentMachineId, r.target])}
            accountKey={session ? accountKeyOf(session.serverUrl, session.userId) : undefined}
            target={r.target === 'newProject' ? 'newProject' : 'workdir'}
            machineId={currentMachineId ?? ''}
            title={
              r.target === 'newProject'
                ? t('app.chooseProjectFolder')
                : t('newTask.chooseLocation')
            }
            backLabel={
              r.target === 'newProject'
                ? t('app.backToProjects')
                : t('app.backToNewTask')
            }
            onBack={() =>
              setRoute(
                r.target === 'newProject'
                  ? { name: 'projectsManage' }
                  : r.from === 'tasks'
                  ? { name: 'tasks' }
                  : { name: 'newTask', from: r.from },
              )
            }
            onPick={(path, project) => {
              // 从项目管理进来：选完目录直接建项目，再回管理页
              if (r.target === 'newProject') {
                createProjectFromDirectory(path).catch(() => undefined);
                return;
              }
              setPicked(prev => ({
                ...prev,
                directory: project ? undefined : path,
                project,
              }));
              setRoute(
                r.from === 'tasks'
                  ? { name: 'tasks' }
                  : { name: 'newTask', from: r.from },
              );
            }}
          />
        );

      case 'chat':
        return (
          <ChatScreen
            key={`chat:${currentMachineId ?? ''}`}
            machineId={currentMachineId ?? ''}
            sessionId={r.sessionId}
            active={route.name === 'chat' && route.sessionId === r.sessionId}
            serverUrl={session?.serverUrl}
            cwd={r.cwd}
            initialTitle={r.title}
            onBack={() => setRoute({ name: 'tasks' })}
            onOpenTasks={openTasks}
            onNewTask={onPressCreate}
            onOpenWorkspace={cwd =>
              setRoute({
                name: 'workspace',
                sessionId: r.sessionId,
                cwd,
                title: r.title,
              })
            }
          />
        );

      case 'workspace':
        return (
          <WorkspaceScreen
            machineId={currentMachineId ?? ''}
            sessionId={r.sessionId}
            accountKey={
              session ? accountKeyOf(session.serverUrl, session.userId) : undefined
            }
            cwd={r.cwd}
            onBack={() =>
              setRoute({
                name: 'chat',
                sessionId: r.sessionId,
                cwd: r.cwd,
                title: r.title,
              })
            }
          />
        );

      case 'settings':
        if (!session) return null;
        return (
          <SettingsScreen
            session={session}
            machineId={currentMachineId ?? null}
            onBack={() => setRoute(settingsOrigin.current)}
            onOpenAppearance={() => setRoute({ name: 'appearance' })}
            onOpenModels={() => setRoute({ name: 'models' })}
            onOpenRoleConfig={() => setRoute({ name: 'roleConfig' })}
            onOpenPage={page => setRoute({ name: 'settingsDetail', page })}
          />
        );

      case 'settingsDetail':
        return (
          <SettingsDetailScreen
            page={r.page}
            resourceId={r.resourceId}
            machineId={currentMachineId ?? null}
            onBack={() => setRoute(backRoute(r) ?? { name: 'settings' })}
            onOpen={(page, resourceId) =>
              setRoute({ name: 'settingsDetail', page, resourceId })
            }
          />
        );

      case 'models':
        return (
          <ModelScreen
            onBack={() => setRoute({ name: 'settings' })}
            onAdd={() => setRoute({ name: 'modelForm' })}
            onEdit={modelId => setRoute({ name: 'modelForm', modelId })}
          />
        );

      case 'modelForm':
        return (
          <ModelFormScreen
            modelId={r.modelId}
            onBack={() => setRoute({ name: 'models' })}
            onDone={() => setRoute({ name: 'models' })}
          />
        );

      case 'appearance':
        return (
          <AppearanceScreen onBack={() => setRoute({ name: 'settings' })} />
        );

      case 'roleConfig':
        return (
          <RoleConfigScreen
            onBack={() => setRoute({ name: 'settings' })}
            onDone={() => setRoute({ name: 'settings' })}
          />
        );

      case 'sheet':
        /*
          弹层内容。请求在关闭动画期间必须保留，所以这里读 store 而不是读路由参数；
          请求为空时返回 null（此时路由正在被 pop 掉）。
        */
        return shownSheet?.kind === 'webauth' ? (
          <WebAuthSheet
            url={shownSheet.url}
            serverUrl={shownSheet.serverUrl}
            teamName={shownSheet.teamName}
            onCallback={shownSheet.onCallback}
            onSystemBrowser={() => {
              shownSheet.onSystemBrowser();
              dismissSheet();
            }}
            onCancel={() => {
              shownSheet.onCancel();
              dismissSheet();
            }}
          />
        ) : shownSheet?.kind === 'workspace-preview' ? (
          <WorkspacePreviewSheet key={shownSheet.path} request={shownSheet} onClose={dismissSheet} />
        ) : shownSheet?.kind === 'workspace-download' ? (
          <WorkspaceDownloadSheet name={shownSheet.name} job={shownSheet.job} onClose={dismissSheet} />
        ) : shownSheet?.kind === 'scan-guide' ? (
          <ScanGuideSheet onStart={shownSheet.onStart} onClose={dismissSheet} />
        ) : shownSheet?.kind === 'server' ? (
          <ServerSheet
            serverUrl={shownSheet.serverUrl}
            onSubmit={serverUrl => {
              // Clear the address request first; a fast branding response may replace
              // it directly with authorization without losing the original account route.
              const request = shownSheet;
              closeSheet();
              request.onSubmit(serverUrl);
            }}
            onClose={dismissSheet}
          />
        ) : shownSheet?.kind === 'app-update' ? (
          <AppUpdateSheet info={shownSheet.info} onClose={dismissSheet} />
        ) : shownSheet?.kind === 'settings-choices' ? (
          <SettingsChoicesSheet request={shownSheet} onClose={dismissSheet} />
        ) : shownSheet?.kind === 'attachment-source' ? (
          <AttachmentSourceSheet onChoose={shownSheet.onChoose} onClose={dismissSheet} />
        ) : shownSheet?.kind === 'model' ? (
          <ModelSheet
            current={shownSheet.current}
            models={shownSheet.models}
            loading={shownSheet.loading}
            onSelect={shownSheet.onSelect}
            onClose={dismissSheet}
          />
        ) : shownSheet?.kind === 'chat-plan' ||
          shownSheet?.kind === 'chat-tasks' ||
          shownSheet?.kind === 'chat-context' ||
          shownSheet?.kind === 'chat-workspace' ? (
          <ChatStatusSheet request={shownSheet} onClose={dismissSheet} />
        ) : shownSheet?.kind === 'device' ? (
          <DeviceSheet
            machineId={shownSheet.machineId}
            onSelect={machineId => {
              shownSheet.onSelect(machineId);
              dismissSheet();
            }}
            onClose={dismissSheet}
          />
        ) : null;

      case 'boot':
        return null;

      default:
        return null;
    }
  };

  /**
   * 一整页 = 顶部标题栏 + 页面内容。
   *
   * 标题栏跟着页面一起滑：它属于这一页（「任务」「项目」「设置」标题不同），
   * 留在滑动层外面的话，pop 时会先冒出新页的标题压在还没退场的旧页上，
   * 屏幕顶部出现两个标题。任务抽屉独立于页面栈，覆盖当前页面。
   */
  const screenFor = (r: Route): React.ReactNode => {
    // A filling page wrapper defeats the native content-sized sheet measurement.
    if (r.name === 'sheet') return pageFor(r);
    const tabbed = r.name === 'projects';
    const title =
      r.name === 'settings' ? t('app.settings') : t('app.projects');
    return (
      <View style={styles.fill}>
        {tabbed && session ? (
          /*
            标题栏只留一条固定的导航行：大标题「任务」「项目」「设置」已经下放到
            各自页面的滚动内容里，跟着列表一起走（见 components/AppNav 的说明）。
          */
          <>
            <AppNav
              scrollY={tabScrollY('projects')}
              onOpenTasks={openTasks}
              action={
                r.name === 'projects'
                  ? {
                      label: t('app.manage'),
                      testID: 'projects-manage',
                      icon: 'list',
                      onPress: () => setRoute({ name: 'projectsManage' }),
                    }
                  : undefined
              }
            />
            {/*
              标题与导航行必须同级：标题折叠后要压在导航行的底色之上。
              放进页面里的话它们分属两棵子树，zIndex 互不生效，
              标题一缩上去就被导航条整条盖住（实测过）。
            */}
            <AppTitle
              hasLeading
              title={title}
              scrollY={tabScrollY('projects')}
            />
          </>
        ) : null}
        <View
          nativeID="header-blur-source"
          collapsable={false}
          style={styles.fill}
        >
          {pageFor(r)}
        </View>
      </View>
    );
  };

  /*
    系统栏图标跟着主题走。

    开了 edge-to-edge 后导航栏是透明的，页面的深色会透上去；但系统仍按
    「应用是亮色还是暗色」画那条对比底色——深色主题下不声明浅色图标，
    导航栏背后会出现一条白底（真机实测：深色页底部多出一条白色圆角横条）。
    状态栏由 <StatusBar> 的 barStyle 负责；鸿蒙适配版同样生效，
    backgroundColor 必须保持透明，不能把原生窗口的透明底重新涂成页面实色。
  */
  useEffect(() => {
    applySystemBarTheme(theme.mode === 'dark');
  }, [theme.mode]);

  /**
   * 键盘弹起时给根容器补的底部空间。
   *
   * edge-to-edge 下 `adjustResize` 不生效，必须自己消费 IME insets，
   * 否则输入框会被键盘盖住（真机实测：点输入框后一个字都看不见）。
   * Android 原生页面由各自的 NativePageContainer 处理，根只避让侧栏搜索。
   * 旧导航和鸿蒙仍使用根容器/独立 Surface 的 JS 键盘让位。
   */
  // Publish the untransformed window geometry to independent native page roots.
  useWindowSafeAreaSource();
  const keyboard = useKeyboardHeight();
  // 已经是「从屏幕底到键盘顶」的整段距离（含导航栏），不再减安全区
  const keyboardPad = appKeyboardInset(
    Platform.OS,
    keyboard,
    NativeModules.NativePageTrial?.enabled === true,
    drawerOpen,
  );

  /*
    根容器只让键盘，不再统一让出系统导航栏。

    以前这里用 max(insets.bottom, keyboardPad) 保底：页面底部因此留出
    一条只涂页面底色的色带，列表滚到那里就被硬切，看起来像导航栏不透明。
    导航栏本身是透明的（edge-to-edge），正确做法是内容一直铺到屏幕底，
    由贴底元素各自用 useBottomBarInset() 让出一截。
  */

  /*
    根容器只让键盘：键盘必须整体让位，否则输入框被盖住。

    系统导航栏（手势条 / 三键）不再在这里统一让：那是页面内部的事，
    由贴底元素各自用 useBottomBarInset() 处理；否则页面底部会多出一条
    只涂底色的色带，列表滚到那里被硬切，像导航栏不透明。
  */

  /** 深色底的页面：状态栏用浅色字。 */
  const darkStatusBar = theme.mode === 'dark';
  const sidebarDeviceSheet =
    drawerOpen && route.name === 'sheet' && shownSheet?.kind === 'device';
  const sidebarRoute = route.name === 'sheet' ? sheetOrigin.current : route;

  // 鸿蒙主页面在独立 Surface 中：抽屉必须跟页面一起发布，不能包住导航占位。
  const separatePageStack = usesSeparateNativePageStack();
  const renderDrawer = (children: React.ReactNode) => (
    <ConversationDrawer
      open={drawerOpen}
      enabled={
        Boolean(session) &&
        /*
          设置栈也算「可开着抽屉的页面」：独立原生页平台点设置不收起抽屉，
          设置页直接盖在仍打开的侧栏上；返回时侧栏保持原状态。
          legacy 页面栈仍在点设置时收起，所以这里同时保留 settings 栈的 enabled。
        */
        (isSettingsRoute(route) ||
          ['tasks', 'chat', 'newTask'].includes(route.name) ||
          sidebarDeviceSheet)
      }
      busy={bulkBusy}
      swipeEnabled={
        !selection.active &&
        route.name !== 'sheet' &&
        !isSettingsRoute(route)
      }
      onOpenChange={setDrawerOpen}
      renderSidebar={({ active, close, selectTask }) =>
        session ? (
          <TaskSidebar
            visible={active}
            session={session}
            machineId={currentMachineId ?? ''}
            deviceLabel={
              currentDevice?.displayName || t('app.selectDevice')
            }
            devicePlatform={currentDevice?.platform}
            deviceCloud={currentDevice?.cloud}
            deviceOnline={Boolean(
              currentDevice && isConnectable(currentDevice),
            )}
            deviceLoading={devicesLoading && devices.length === 0}
            remoteAccessDisabled={entryState === 'enable'}
            activeSessionId={
              sidebarRoute?.name === 'chat' ? sidebarRoute.sessionId : undefined
            }
            creating={creating}
            createDisabled={deviceUnavailable}
            createDisabledHint={offlineReadOnlyHint()}
            busy={bulkBusy}
            keepSidebarOnSettings={separatePageStack}
            onNavigate={close}
            onSelectTask={selectTask}
            onOpenSession={(sessionId, cwd, title) =>
              setRoute({ name: 'chat', sessionId, cwd, title })
            }
            onCreate={onPressCreate}
            onSettings={() => setRoute({ name: 'settings' })}
            onManageAccounts={openAccountManagement}
            onAccountSwitched={onAccountSwitched}
            onDevice={openDevicePicker}
            onPin={() => {
              pinSelected().catch(() => undefined);
            }}
            onArchive={() => {
              archiveSelected().catch(() => undefined);
            }}
            onDelete={deleteSelected}
          />
        ) : null
      }
    >
      {children}
    </ConversationDrawer>
  );
  const navigator = (
    <RouteNavigator
      key={
        session ? accountKeyOf(session.serverUrl, session.userId) : 'signed-out'
      }
      route={route}
      onRouteChange={setRoute}
      renderScene={screenFor}
      renderMainPage={renderDrawer}
      motionReduced={motionReduced}
      gesturesEnabled={
        !selection.active &&
        (!drawerOpen || route.name === 'sheet' || isSettingsRoute(route))
      }
      onDismissSheet={dismissSheet}
    />
  );

  return (
    <View
      style={[
        styles.root,
        { backgroundColor: theme.color.bg, paddingBottom: keyboardPad },
      ]}
    >
      <StatusBar {...systemStatusBarProps(darkStatusBar, theme.color.bg)} />

      {separatePageStack ? navigator : renderDrawer(navigator)}

      {/* 绝对定位以父级的内容盒为基准，根容器已经让出底部空间，这里贴 0 即可 */}

      {/*
        任务完成提示（T22）：层叠气泡，点击主体进入会话，支持三向划出关闭。
        只在有登录态、有设备时挂载——没有会话可提示时不必订阅列表。
      */}
      {session && currentMachineId ? (
        <ReplyBanner
          machineId={currentMachineId}
          activeSessionId={route.name === 'chat' ? route.sessionId : undefined}
          onOpen={(sessionId, cwd, title) =>
            setRoute({ name: 'chat', sessionId, cwd, title })
          }
        />
      ) : null}

      <InAppToast />

      {splash !== 'off' ? (
        <View style={styles.overlay} pointerEvents="none">
          <SplashScreen visible={splash === 'on'} version={appVersion} />
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  // 偏好还没读出来时的最小启动壳；用深色兜底，与 SplashScreen 同色
  boot: { flex: 1, backgroundColor: '#0a0a0a' },
  root: { flex: 1 },
  fill: { flex: 1 },
  overlay: { ...StyleSheet.absoluteFillObject },
});

export default App;
