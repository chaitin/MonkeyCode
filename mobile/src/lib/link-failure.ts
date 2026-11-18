/**
 * [INPUT]: 依赖连接阶段与错误码（来自 ChatSnapshot），文案取自 i18n 的 link 命名空间。
 * [OUTPUT]: 把「连不上」拆成两类：服务端/网络不可达，与设备不在线。
 * [POS]: 对话页与任务页顶部横幅的判定依据；两类故障的处置完全不同，
 *        混成一句「连接已断开」会让用户去修错的东西。
 * [PROTOCOL]: 错误码含义见 docs/REMOTE-DEVICE-CONNECT-RESEARCH.md §10。
 */

import { t } from '../i18n';

/**
 * 故障归属。
 *
 * `unknown` 是必要的一档：WebSocket 刚断开时只有 `socket_closed_1006` 这类
 * 传输层信息，可能出在任一方向。此时下结论（说「连不上服务器」或「设备离线」）
 * 有一半概率是错的，用户会去修错的地方。真正的原因通常一两秒后从取票请求里回来。
 */
export type LinkFailure = 'server' | 'device' | 'unknown';

/**
 * 只有这些码说明「设备那边的执行端不可达」。
 *
 * 这一类**不重连**：设备不在线时反复重连只是空转，
 * 服务端每次都会回同一个答案，还会让界面一直显示「正在重连」，
 * 让人以为再等一下就能好。
 *
 * 服务端是否可达由票据请求本身决定：拿不到票据时是 server，
 * 拿到票据但连不上设备时才是 device。
 */
export const DEVICE_FAULT_CODES = new Set([
  'device_offline',
  'device_unreachable',
  'device_revoked',
  'remote_access_unsupported',
  // 电脑上把「允许其他设备远程访问」关了：设备还活着，只是不认这台手机
  'remote_access_disabled',
  'upgrade_required',
  'connection_expired',
]);

/** 这些码说明本机到控制面/中继的网络本身不通。 */
const SERVER_CODES = new Set([
  'network_error',
  'request_timeout',
  'acp_timeout',
  'invalid_token',
  'authorization_state_unavailable',
  /*
    握手被拒属于服务端这一侧：请求已经到服务器了，是它拒绝的。
    归到 device 会把用户指向「去看那台电脑」，而真正要动的是服务器配置。
  */
  'handshake_rejected',
  'handshake_origin_port',
]);

/**
 * 判定故障归属。
 *
 * 判定顺序：
 * 1. 明确属于设备的码 → device
 * 2. 明确属于服务端/网络的码 → server
 * 3. 设备目录已知离线 / 关了远程访问 → device
 * 4. ACP 传输层的 reason：`invalid_http_base` / `connect_timeout` 归 server，
 *    `socket_closed_*` 这类方向未知的归 unknown。
 * 5. 其余无明确归因的失败 → **unknown**（不下结论）。
 *
 * 第 5 步不下结论而不是猜 server：
 * 说错方向比不说更糟——用户会去修错的地方。第 3 步不受这条限制，
 * 设备目录是服务端给的权威结论，与 ACP 的猜测不是一回事。
 *
 * 没有故障时返回 null。
 */
export function classifyLinkFailure(input: {
  phase: string;
  errorCode?: string | null;
  reason?: string | null;
  /**
   * 设备目录给出的在线结论。
   *
   * `undefined` = 目录还没拉到，**不能**当成离线：冷启动时目录比 socket 慢，
   * 把「不知道」当「离线」会让每次启动都先闪一次「设备不在线」。
   * 只有明确 `false` 才改判。
   */
  deviceOnline?: boolean | null;
  /** 设备目录已明确：这台设备关了远程访问 */
  deviceRemoteDisabled?: boolean | null;
}): LinkFailure | null {
  const { phase, errorCode, reason, deviceOnline, deviceRemoteDisabled } = input;
  if (errorCode && DEVICE_FAULT_CODES.has(errorCode)) return 'device';
  if (errorCode && SERVER_CODES.has(errorCode)) return 'server';

  if (phase !== 'failed' && phase !== 'reconnecting') return null;

  /*
    目录已经给出结论时优先于 transport 层的未知。

    设备掉线时服务端正是用 socket_closed_* 关掉连接的，只看 reason 永远只能
    得到 unknown；而设备目录（chip 的灰点就来自它）其实早就知道这台机器离线。
    这一档必须排在 reason 之前，否则文案永远纠不回来。
  */
  if (deviceRemoteDisabled === true) return 'device';
  if (deviceOnline === false) return 'device';

  if (reason) {
    // 明确的传输层故障：本机就建不起连接，归服务器侧（查网络是对的）
    if (reason === 'invalid_http_base' || reason === 'connect_timeout') {
      return 'server';
    }
    /*
      连接被对端关掉：方向未知。
      设备掉线时服务端会关 socket，本机断网时也一样，两者在这一刻无法区分——
      如实说「连接已断开，正在重连」，等取票请求回来再定归属。
    */
    if (reason.startsWith('socket_closed') || reason === 'unknown_error') {
      return 'unknown';
    }
  }
  // 有阶段但没有任何线索：同样不下结论
  return 'unknown';
}

/**
 * 是否应该自动重连。
 *
 * 只有「本机到服务端」这一段的问题才值得重试：网络抖动、超时、中继暂时不可用，
 * 再试一次很可能就通了。下面三类重试没有意义：
 * 1. 设备离线 / 已撤销 / 协议不兼容 —— 要人去电脑上处理
 * 2. 登录态问题 —— 要人重新登录
 * 3. 请求本身不合法 —— 重试会得到同样的错误
 *
 * 注意区分「服务端可达但设备不可达」与「服务端本身不可达」：
 * 前者是 device，后者是 server，本函数只对 device 与鉴权类返回 false。
 */
export function shouldRetryConnection(code: string | null | undefined): boolean {
  if (!code) return true;
  if (NO_RETRY_CODES.has(code)) return false;
  return true;
}

/**
 * 重试也不会改变结局的码。
 *
 * 与 DEVICE_FAULT_CODES 的区别：`connection_expired` 属于设备侧分类
 * （提示要写「设备」），但它只说明票据过期，重新取票就能建新连接，
 * 所以必须重试。把「归因」与「要不要重试」拆成两张表，避免
 * 为了改一个提示文案而误伤重连逻辑。
 */
const NO_RETRY_CODES = new Set([
  // 设备不在线 / 已撤销 / 不兼容 / 关了远程访问：要人去电脑上处理
  'device_offline',
  'device_unreachable',
  'device_revoked',
  'remote_access_unsupported',
  // 反复重连只会得到同一个拒绝，等用户去打开开关
  'remote_access_disabled',
  'upgrade_required',
  // 登录态问题：要人重新登录
  'invalid_token',
  'permission_denied',
  'account_signed_out',
  'credentials_unreadable',
  // 请求本身不合法：重试得到同样的结果
  'invalid_device_target',
  'invalid_device_ticket',
  'invalid_http_base',
  /*
    握手被服务端按普通 HTTP 拒掉：这一层根本进不到 ACP，重连只会重复被拒。
    要改的是服务器配置（来源白名单/端口），重连等不到它自己变好。
  */
  'handshake_rejected',
  'handshake_origin_port',
]);

/**
 * 离线时的统一说明。
 *
 * 一句话说清两件事：为什么只能看（设备离线）、能做什么（看历史）。
 * 任务页与对话页共用同一句，避免同一场离线在两个页面有两种说法。
 */
export function offlineReadOnlyText(): string {
  return t('link.offlineReadOnly');
}

/**
 * 关闭远程访问时的说明。
 *
 * 与离线的区别在于「该做什么」：离线要去看电脑开没开机，
 * 关闭远程访问要去那个开关上重新打开，或者换一台设备。
 */
export function remoteDisabledReadOnlyText(): string {
  return t('link.remoteDisabledReadOnly');
}

/**
 * 还不知道是哪一侧故障时的说明。
 *
 * 缓存加载比故障归因快：列表先从本机读出来了，取票请求还没返回。
 * 这一瞬间 `failure` 是 null，如果直接套用「设备已离线」，
 * 断网时也会说成设备的问题，把用户指向错误的排查方向。
 */
export function unknownReadOnlyText(): string {
  return t('link.unknownReadOnly');
}

/**
 * 故障提示文案。
 *
 * 两类必须说清「在哪一侧、该做什么」：
 * - server：本机到服务器/中继的问题，用户的动作是检查网络或稍后再试
 * - device：电脑那头的问题，用户的动作是去看那台电脑
 */
export function linkFailureText(
  failure: LinkFailure,
  options: {
    hasCache?: boolean;
    reconnecting?: boolean;
    /** 失败原因是不是「关了远程访问」；是则换一句更具体的文案 */
    remoteDisabled?: boolean;
  } = {},
): string {
  const { hasCache = false, reconnecting = false, remoteDisabled = false } = options;

  if (failure === 'unknown') {
    // 有缓存时补一句「能看什么」，否则用户不知道这些任务还能不能打开
    if (hasCache) return unknownReadOnlyText();
    return reconnecting ? t('link.unknownReconnecting') : t('link.unknown');
  }

  if (failure === 'server') {
    return reconnecting
      ? t('link.serverReconnecting')
      : t('link.serverUnreachable');
  }

  if (remoteDisabled) {
    return hasCache
      ? remoteDisabledReadOnlyText()
      : t('link.remoteDisabled');
  }

  if (hasCache) {
    return offlineReadOnlyText();
  }
  return reconnecting ? t('link.offlineReconnecting') : t('link.offline');
}
