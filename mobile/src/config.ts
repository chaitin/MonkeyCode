/**
 * [INPUT]: 依赖 React Native Linking、最小依赖集合与 src/build 的构建信息。
 * [OUTPUT]: 提供 OAuth 客户端标识与协议常量（服务端地址已无内置默认值，见 T30）。
 * [POS]: 全应用唯一的配置来源；不读取环境变量，也不从界面写入。
 * [PROTOCOL]: 常量取值依据 docs/REMOTE-DEVICE-CONNECT-RESEARCH.md；
 *             版本号由构建脚本注入，见 scripts/build.mjs 与 src/build.ts。
 */

import { APP_VERSION } from './build';
import { OEM } from './oem';

/*
  控制面地址不再有内置默认值（T30）。

  以前这里写着测试环境地址，登录页 / 欢迎页把它填进输入框：用户看到
  「已经填好了」就直接点继续，装到别的团队机器上会连到一台不认识的服务器；
  地址框本来是用来声明「我要连哪台」的，预填等于替用户做了这个决定。
  现在首启留空，地址只来自用户输入或上次登录成功的记录（secure-store）。
*/

/**
 * 客户端版本号。设备上报与轮次上报里的 client_version / runtime_version
 * 都用它。取值来自构建注入（package.json 的 version 或 `pnpm build --version`），
 * 与三端原生清单由同一次构建写入。
 */
export const CLIENT_VERSION = APP_VERSION;

/** 客户端名与渠道：后台按这两项区分安装来源。 */
// 上报名带 OEM 品牌后缀，后台据此区分定制包；默认 profile 仍是「MonkeyAI Mobile」。
export const CLIENT_NAME = OEM ? `${OEM.names['en-US']} Mobile` : 'MonkeyAI Mobile';

/**
 * OAuth 公开客户端。服务端只登记了这一个移动端 client，
 * 且只允许自定义 scheme 回调 —— 手机上没有回环 HTTP 服务器。
 */
export const OAUTH_CLIENT_ID = 'monkeyai-mobile';
export const OAUTH_REDIRECT_URI = 'monkeyai-mobile://oauth/callback';

/** Desktop 同时承担执行端与控制端时申请的完整权限；移动端只要控制端那部分。 */
export const OAUTH_SCOPES = [
  'device:connect',
  'environment:read',
  'session:read',
  'session:control',
  'files:read',
  'files:write',
  // 读模型目录（_monkeyai/config/get 归在这个 scope 下）：
  // 会话里换模型必须先知道有哪些模型可选。
  'resources:manage',
] as const;

/** ACP 走 WebSocket：路径、业务子协议、token 子协议前缀。 */
export const RUNTIME_ACP_PATH = '/acp';
export const RUNTIME_ACP_SUBPROTOCOL = 'monkeyai.v1';
export const RUNTIME_TOKEN_SUBPROTOCOL_PREFIX = 'monkeyai.token.';

/** 与 Go tunnel.FrameLimit 一致；控制端主动检查，避免把服务端撑爆。 */
export const REMOTE_ACP_FRAME_BYTES = 1024 * 1024;

/** 票据有效期上限，用于拒绝不合理响应。 */
export const MAX_TICKET_MS = 900_000;

/** 提前续期窗口：min(90s, remaining/5)。 */
export function ticketRenewDelay(remainingMs: number): number {
  return Math.max(1_000, Math.min(90_000, Math.floor(remainingMs / 5)));
}

/** 业务权限全集，用于校验服务端返回的 ticketscope。 */
export const BUSINESS_SCOPES = [
  'files:read',
  'files:write',
  'resources:manage',
  'session:control',
  'session:read',
] as const;
