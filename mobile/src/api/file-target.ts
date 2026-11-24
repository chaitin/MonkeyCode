/**
 * [INPUT]: 依赖 @monkeyai/protocol 的设备文件引用校验与本地 base64url 解码。
 * [OUTPUT]: 把设备签发的文件链接归一成「可信 httpBase + files/{grant}/{path}」，
 *           并给出该请求所需的 Authorization。
 * [POS]: 手机端文件数据面的唯一边界；与桌面端 checkedDeviceFileLink 同一套契约，
 *        差别只在手机端票据里没有 files_origin，因此不做原始 origin 白名单。
 * [PROTOCOL]:
 *   1. 远程模式的链接形如 {files_origin}/endpoints/{machineId}/files/{grant}/{path}，
 *      只用于提取凭据；实际请求一律打到 {httpBase}files/{grant}/{path}
 *      （见 docs/REMOTE-RUNTIME-PLAN.md 第 371 行）。这样不受网关对 files_origin
 *      的策略影响，也和桌面端走同一条路径。
 *   2. grant 形如 fg1.<base64url claims>.<86 字符签名>。claims 必须与本次请求的
 *      设备、会话、路径、用途逐项一致，否则拒绝 —— 设备返回别的机器或别的
 *      文件的链接时不能照单全收。
 *   3. 本地 runtime 的链接形如 {base}/files/{sessionID}.{expires}.{sign}/{path}，
 *      没有 fileRef，签名本身就是授权，不带 Authorization。
 *   4. 手机端不跟随重定向：拿到 3xx 说明请求被网关拦了，报错而不是把登录页
 *      当文件存下来。
 */

import { parseDeviceFileRef, type DeviceFileRef } from '@monkeyai/protocol';

import { base64UrlDecode } from '../lib/encoding';
import { t } from '../i18n';

/** 一次文件读取/下载需要的全部信息。 */
export interface FileTarget {
  /** 请求地址，已归一到可信 httpBase（或本地 runtime 的 /files/ 前缀） */
  url: string;
  /** 远程模式需要设备票据；本地 runtime 不带 */
  authorization?: string;
  /**
   * 文件大小与修改时间，用于本地缓存键。
   *
   * 执行端签发链接时顺手 stat；服务端没给就不缓存（见 lib/file-cache）。
   */
  size?: number;
  mtimeMs?: number;
}

/** 远程 grant 的 TTL 上限（秒），与执行端签发窗口一致 */
const MAX_TTL_SECONDS = 300;
/** grant 三段中 claims 的 base64url 长度上限，防止拿超大载荷撑内存 */
const MAX_CLAIMS_CHARS = 12 * 1024;

/**
 * 校验失败的统一出口。
 *
 * reason 只进日志与开发排查，界面仍显示一句人话——但排查时「到底是哪一步
 * 没过」值千金，不写就只能靠猜。
 */
function invalid(reason: string): Error {
  const error = new Error(t('vx.invalidFileLink'));
  (error as Error & { reason?: string }).reason = reason;
  return error;
}

/** httpBase 必须指向本设备的代理前缀，否则不可能是我们的地址。 */
function checkedBase(httpBase: string, machineId: string): URL {
  let base: URL;
  try {
    base = new URL(httpBase);
  } catch {
    throw invalid('httpBase: 不是合法 URL');
  }
  const proxyPath = `/api/v1/endpoints/${machineId}/proxy/`;
  if (
    !['http:', 'https:'].includes(base.protocol) ||
    base.username ||
    base.password ||
    base.search ||
    base.hash ||
    !base.pathname.endsWith(proxyPath)
  ) {
    throw invalid(`httpBase: 不是本设备代理前缀 ${base.pathname}`);
  }
  return base;
}

/** base64url → UTF-8 字符串；只要有一个字节解不出合法 UTF-8 就拒绝。 */
function decodeClaims(segment: string): string {
  const bytes = base64UrlDecode(segment);
  // 手工拼，避免依赖 TextDecoder（鸿蒙 RNOH 不一定实现）
  let text = '';
  for (let index = 0; index < bytes.length; ) {
    const first = bytes[index];
    let codePoint: number;
    let width: number;
    if (first < 0x80) {
      codePoint = first;
      width = 1;
    } else if (first >= 0xc2 && first <= 0xdf) {
      codePoint = first & 0x1f;
      width = 2;
    } else if (first >= 0xe0 && first <= 0xef) {
      codePoint = first & 0x0f;
      width = 3;
    } else if (first >= 0xf0 && first <= 0xf4) {
      codePoint = first & 0x07;
      width = 4;
    } else {
      throw invalid('claims: 非法 UTF-8');
    }
    if (index + width > bytes.length) throw invalid('claims: 截断');
    for (let offset = 1; offset < width; offset += 1) {
      const next = bytes[index + offset];
      if ((next & 0xc0) !== 0x80) throw invalid('claims: 续字节非法');
      codePoint = (codePoint << 6) | (next & 0x3f);
    }
    text += String.fromCodePoint(codePoint);
    index += width;
  }
  return text;
}

/**
 * 校验远程 grant，返回归一后的地址。
 *
 * 与桌面端 checkedDeviceFileLink 的差异：不比对 files_origin（手机端票据没有这个
 * 字段），但仍逐项核对 claims，并把最终地址固定在 httpBase 下。
 */
function checkedRemoteTarget(
  raw: Record<string, unknown>,
  base: URL,
  ref: DeviceFileRef,
  purpose: 'resource' | 'download',
  ticket: string,
): FileTarget {
  const expiresIn = raw.expires_in;
  if (
    typeof expiresIn !== 'number' ||
    !Number.isSafeInteger(expiresIn) ||
    expiresIn < 1 ||
    expiresIn > MAX_TTL_SECONDS ||
    typeof raw.expires_at !== 'string' ||
    !Number.isFinite(Date.parse(raw.expires_at)) ||
    typeof raw.url !== 'string' ||
    raw.url.length > 32 * 1024
  ) {
    throw invalid('grant: 字段类型或 TTL 越界');
  }
  let address: URL;
  try {
    address = new URL(raw.url);
  } catch {
    throw invalid('grant: url 不是合法 URL');
  }
  if (
    address.username ||
    address.password ||
    address.search ||
    address.hash
  ) {
    throw invalid('grant: url 带凭据/查询/片段');
  }
  /*
    签发链接的前缀固定是 /endpoints/{machineId}/files/。这里不比对 origin：
    手机端只有 httpBase，没有发现文档里的 files_origin，无法确认「签发域名是否
    可信」——但下面会从路径里取出 grant 并逐项校验 claims，最终地址也只在这个
    校验过的 httpBase 下，所以 origin 只影响凭据提取，不影响请求去向。
  */
  const prefix = `/endpoints/${ref.machineId}/files/`;
  if (!address.pathname.startsWith(prefix)) {
    throw invalid(`grant: 路径不在 ${prefix} 下，实际 ${address.pathname.slice(0, 80)}`);
  }
  const [grant, ...parts] = address.pathname.slice(prefix.length).split('/');
  const segments = grant?.split('.') ?? [];
  if (
    segments.length !== 3 ||
    segments[0] !== 'fg1' ||
    !segments[1] ||
    segments[1].length > MAX_CLAIMS_CHARS ||
    !/^[A-Za-z0-9_-]{86}$/.test(segments[2])
  ) {
    throw invalid('grant: 段数/前缀/签名长度不符');
  }
  let path: string;
  let claims: Record<string, unknown>;
  try {
    const decoded = parts.map(part => decodeURIComponent(part));
    if (
      decoded.some(
        part =>
          !part ||
          part === '.' ||
          part === '..' ||
          // 文件名分段里出现控制字符一律拒绝，避免伪造日志或终端转义
          // eslint-disable-next-line no-control-regex
          /[/\\\u0000-\u001f\u007f]/.test(part),
      )
    ) {
      throw invalid('grant: 路径分段非法');
    }
    path = decoded.join('/');
    const parsed: unknown = JSON.parse(decodeClaims(segments[1]));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw invalid('grant: claims 不是对象');
    }
    claims = parsed as Record<string, unknown>;
  } catch {
    throw invalid('grant: claims 解析失败');
  }
  const auth = claims.authorization;
  if (!auth || typeof auth !== 'object' || Array.isArray(auth)) {
    throw invalid('grant: 缺少 authorization');
  }
  const authority = auth as Record<string, unknown>;
  /*
    claims 必须与本次请求逐项一致：设备可能返回另一个会话、另一份文件的链接，
    也可能签的是 resource 用途却拿来做下载。任一项对不上都拒绝。
  */
  if (
    claims.type !== 'monkeyai.file-grant.v1' ||
    claims.version !== 1 ||
    claims.purpose !== purpose ||
    claims.session_id !== ref.sessionId ||
    claims.path !== ref.path ||
    path !== ref.path ||
    authority.server_id !== ref.serverId ||
    authority.owner_user_id !== ref.userId ||
    authority.machine_id !== ref.machineId
  ) {
    throw invalid('claims: 与本次请求的设备/会话/路径/用途不一致');
  }
  const encodedPath = path.split('/').map(encodeURIComponent).join('/');
  return {
    url: new URL(`files/${grant}/${encodedPath}`, base).href,
    authorization: `Bearer ${ticket}`,
    ...sizing(raw),
  };
}

/**
 * 把设备返回的链接整理成一次真实请求。
 *
 * 有 fileRef 说明是远程执行设备签的 grant，需要带票据并改打到代理地址；
 * 没有则是本机 runtime 的签名链接（签名在路径里），原样使用、不带认证头。
 */
export function fileTarget(
  value: unknown,
  options: {
    /** 该设备的票据；远程模式必填 */
    httpBase: string;
    ticket: string;
    /** 期望的用途：预览用 resource，下载/打开用 download */
    purpose: 'resource' | 'download';
    /** 远程模式下的期望引用；本地模式可不传 */
    expected?: DeviceFileRef;
  },
): FileTarget {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw invalid('响应不是对象');
  }
  const raw = value as Record<string, unknown>;
  const url = raw.url;
  if (typeof url !== 'string' || !/^https?:\/\//i.test(url)) {
    throw invalid('响应缺少 http(s) url');
  }
  // 本地 runtime：签名在路径里，不需要票据
  if (raw.fileRef === undefined) {
    /*
      没有 fileRef 说明执行端回的是本机 runtime 风格的签名链接（或旧版本
      服务端）。此时无从核对「是不是这台设备、这份文件」，只能依赖路径里的
      HMAC 由服务端验签；调用方的 expected 在这里不适用，不要因此拒绝。
    */
    return { url, ...sizing(raw) };
  }
  const ref = parseDeviceFileRef(raw.fileRef);
  if (options.expected && deviceFileKeyOf(ref) !== deviceFileKeyOf(options.expected)) {
    throw invalid('响应与期望的 fileRef 不一致');
  }
  return checkedRemoteTarget(
    raw,
    checkedBase(options.httpBase, ref.machineId),
    ref,
    options.purpose,
    options.ticket,
  );
}

/**
 * 取服务端给的大小与修改时间。
 *
 * 只作缓存提示：类型不对就当没给，不让一个辅助字段弄坏整条链接。
 */
function sizing(raw: Record<string, unknown>): { size?: number; mtimeMs?: number } {
  const size =
    typeof raw.size === 'number' && Number.isSafeInteger(raw.size) && raw.size >= 0
      ? raw.size
      : undefined;
  const mtimeMs =
    typeof raw.mtimeMs === 'number' && Number.isFinite(raw.mtimeMs)
      ? raw.mtimeMs
      : undefined;
  return {
    ...(size === undefined ? {} : { size }),
    ...(mtimeMs === undefined ? {} : { mtimeMs }),
  };
}

function deviceFileKeyOf(ref: DeviceFileRef): string {
  return JSON.stringify([ref.serverId, ref.userId, ref.machineId, ref.sessionId, ref.path]);
}
