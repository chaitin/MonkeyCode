/**
 * [INPUT]: 依赖 src/api/branding 的探针、src/auth/session 的 signIn 与 store/sheets 的弹层。
 * [OUTPUT]: `beginServerLogin`：一次完整登录的编排（地址归一 → 探针 → 授权 → 换票）。
 * [POS]: 登录动作的唯一实现；登录页与首启欢迎页共用，避免两处各写一遍顺序。
 * [PROTOCOL]:
 *   1. **顺序不能换**：地址归一 → 品牌探针 → 授权。探针是唯一一条无需鉴权的请求，
 *      能在用户被送去浏览器之前就告出「地址不对 / 连不上 / 不是这个系统」。
 *      放反了用户要白走一趟授权才发现填错。
 *   2. 授权页走 `sheet` 弹层（与模型/设备同一套原生动画），不整屏切换——
 *      用户填地址的那一屏还在底下，关掉弹层就能改地址重试。
 *   3. 授权完成/失败/放弃时都要 `closeSheet()` 收掉弹层：
 *      App 发现「请求空了但路由还在 sheet」会自动 pop 回去。
 *   4. 返回 null 表示「这次没登成」，原因是给用户看的文案，由 onError 交出。
 */

import { Linking } from 'react-native';

import { BrandingError, readBranding } from '../api/branding';
import { normalizeServerUrl } from '../api/http';
import { createLogger, describeError } from '../lib/log';
import { logEvent } from '../log';
import { closeSheet, openSheet } from '../store/sheets';
import { rememberTeamName } from '../store/account-groups';
import { displayTeamName } from '../oem';
import type { AuthService } from '../services';
import type { AuthSession } from '../types';
import { webAuthSupported } from '../components/WebAuthSheet';
import { currentLocale, t } from '../i18n';

const log = createLogger('login-flow');

/**
 * 规范化用户填的地址。
 *
 * 允许不带协议：补 https://。返回 null 表示不合法。
 * 与桌面端 resolveServer 同一套规则，只是这边不用 kind 概念。
 *
 * 放在这里而不是登录页：欢迎页也要用同一条规则，
 * 两个入口各写一遍必然出现一处严一处松。
 */
export function normalizeServerInput(input: string): string | null {
  const raw = input.trim();
  if (!raw || /\s/.test(raw)) return null;

  /*
    已经写了协议但不是 http(s) 的，直接拒绝。
    否则 "ftp://a.com" 会被当成无协议输入补成 "https://ftp//a.com"。
  */
  const hasScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw);
  if (hasScheme && !/^https?:\/\//i.test(raw)) return null;

  const withScheme = hasScheme ? raw : `https://${raw}`;
  try {
    return normalizeServerUrl(withScheme);
  } catch {
    return null;
  }
}

/**
 * 探针失败 → 用户能照做的一句话。
 *
 * 四档分开写，因为动作完全不同：改地址、查网络、确认是不是这套系统、等管理员升级。
 * 合并成「连接失败」会让人只能瞎试。
 */
export function brandingMessage(error: unknown): string {
  const reason = error instanceof BrandingError ? error.reason : 'unreachable';
  switch (reason) {
    case 'invalid':
      return t('authf.badUrl');
    case 'unreachable':
      return t('authf.unreachable');
    case 'notBranded':
      return t('authf.notMonkeyAI');
    default:
      return t('authf.incomplete');
  }
}

export interface LoginFlowHandlers {
  /** 正在确认服务器（探针在跑） */
  onProbing?(): void;
  /** 已确认服务器，正在等授权 */
  onWaiting?(): void;
  /** 失败；message 可直接展示 */
  onError(message: string): void;
}

/**
 * 走完一次登录。
 *
 * @returns 成功时的会话；失败或用户取消返回 null（原因经 onError 给出）
 */
export async function beginServerLogin(
  service: AuthService,
  rawUrl: string,
  handlers: LoginFlowHandlers,
): Promise<AuthSession | null> {
  const target = normalizeServerInput(rawUrl);
  if (!target) {
    handlers.onError(t('authf.badUrl'));
    return null;
  }

  log.info('开始登录', { serverUrl: target });
  const startedAt = Date.now();
  // 内嵌授权能力要到后面才判定，这里只标「从服务器登录」这一事实
  logEvent('auth.start', 'info', {
    scope: 'login-flow',
    server: target,
    mode: 'server',
  });
  handlers.onProbing?.();

  let teamName = '';
  const probeStartedAt = Date.now();
  try {
    const info = await readBranding(target, { trust: true });
    teamName = displayTeamName(info.workspaceName, currentLocale());
    rememberTeamName(target, info.workspaceName);
    logEvent('auth.stage', 'info', {
      scope: 'login-flow',
      stage: 'brand_probe',
      ms: Date.now() - probeStartedAt,
      ok: true,
    });
  } catch (error) {
    log.warn('品牌探针未通过', describeError(error));
    logEvent('auth.fail', 'error', {
      scope: 'login-flow',
      stage: 'brand_probe',
      ms: Date.now() - startedAt,
      error,
    });
    handlers.onError(brandingMessage(error));
    return null;
  }

  handlers.onWaiting?.();

  /**
   * 用户是否在弹层里主动放弃了本次登录。
   *
   * cancelSignIn 会用 login_cancelled 结束 signIn 的 Promise，那条错误
   * 的默认文案是「被新的请求取代」——在这里是错的，用户知道自己是点了关闭。
   */
  let abandoned = false;
  /** WebView 已经拦到回调：此后关掉弹层不算放弃 */
  let authorized = false;
  /** 已经转去系统浏览器：登录仍在同一个 state / PKCE 上继续 */
  let handedOffToBrowser = false;

  /**
   * 这次的弹层被关掉了，要不要算「用户放弃」。
   *
   * 三种情况都不是放弃：
   *   1. WebView 已经拦到回调 — 换票在途，关掉弹层只是看结果；
   *   2. 已经转去系统浏览器 — 登录还在同一个 state / PKCE 上继续；
   *   3. 已经取消过 — 幂等，别把原因覆盖成两次。
   */
  const abandonIfPending = (): void => {
    if (authorized || handedOffToBrowser || abandoned) return;
    log.info('用户关闭授权页');
    abandoned = true;
    /*
      必须让 signIn 立刻落地：不调的话 Promise 要挂到 3 分钟超时，
      这期间按钮一直是禁用状态，用户以为卡住了。
    */
    service.cancelSignIn?.();
  };

  /*
    能嵌就把授权页放进 App：填地址那一屏还在底下，关掉弹层就能改地址重试。
    嵌不了（鸿蒙没有 WebView）才退回系统浏览器，行为与改造前一致。
  */
  const openAuthorization = webAuthSupported()
    ? (url: string): void => {
        openSheet({
          kind: 'webauth',
          url,
          serverUrl: target,
          teamName,
          onCallback: callbackUrl => {
            log.info('内嵌授权完成，处理回调');
            authorized = true;
            // 换票的 resolve 会结束 signIn 的 Promise，这里只需吞掉失败
            service.handleCallback(callbackUrl).catch(error => {
              log.error('处理回调失败', describeError(error));
            });
          },
          onSystemBrowser: () => {
            log.info('改用系统浏览器');
            /*
              不重新发起：state 与 PKCE 已经在在途参数里，重开会把上一轮作废，
              用户刚在 WebView 里输的账号也会白输。这里只是换个地方加载同一个地址。
            */
            handedOffToBrowser = true;
            Linking.openURL(url).catch(error => {
              log.error('打开系统浏览器失败', describeError(error));
              handlers.onError(t('authf.noBrowser'));
            });
          },
          onCancel: abandonIfPending,
          // 手势下拉关闭没有按钮回调，走同一条判断
          onDismiss: abandonIfPending,
        });
      }
    : undefined;

  try {
    const session = openAuthorization
      ? await service.signIn(target, openAuthorization)
      : await service.signIn(target);
    log.info('登录成功', { userId: session.userId });
    logEvent('auth.ok', 'info', {
      scope: 'login-flow',
      mode: 'server',
      ms: Date.now() - startedAt,
      user_id: session.userId,
    });
    return session;
  } catch (error) {
    if (abandoned) {
      log.info('本次登录由用户主动放弃');
      logEvent('auth.abandon', 'info', {
        scope: 'login-flow',
        stage: authorized ? 'callback' : 'authorize',
        elapsed_ms: Date.now() - startedAt,
      });
      handlers.onError(t('authf.cancelled'));
      return null;
    }
    log.error('登录失败', describeError(error));
    logEvent('auth.fail', 'error', {
      scope: 'login-flow',
      stage: 'exchange',
      ms: Date.now() - startedAt,
      error,
    });
    handlers.onError(loginErrorMessage(error));
    return null;
  } finally {
    // 成功、失败、超时都要收掉弹层；App 发现请求空了会 pop 回原页面
    closeSheet();
  }
}

/**
 * 登录阶段的错误 → 文案。
 *
 * 与探针那四档分开：这里已经是「地址确认过、但授权没走通」，
 * 原因只可能是被拒、回调校验失败、密钥库不可用、超时这几类。
 */
export function loginErrorMessage(error: unknown): string {
  const code = (error as { code?: string })?.code;
  switch (code) {
    case 'authorization_denied':
      return t('authf.denied');
    case 'state_mismatch':
      return t('authf.stateMismatch');
    case 'browser_unavailable':
      return t('authf.noBrowser');
    case 'secure_store_unavailable':
      return t('authf.noSecureStore');
    case 'login_timeout':
      return t('authf.timeout');
    case 'login_cancelled':
      return t('authf.superseded');
    /*
      网络类：授权页已经打开了，但换票那一步连不上。
      与探针的 unreachable 分开措辞——那时地址还没确认过，这时地址是对的。
    */
    case 'network_error':
      return t('authf.network');
    case 'request_timeout':
    case 'acp_timeout':
      return t('authf.requestTimeout');
    default:
      return t('authf.failed');
  }
}
