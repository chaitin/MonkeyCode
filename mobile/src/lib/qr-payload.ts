/**
 * [INPUT]: 依赖无。纯字符串解析，不发起网络请求。
 * [OUTPUT]: 解析 monkeyai-mobile://pair/scan 与
 *           https://work.baizhi.cloud/app-link/scan/ 两种配对链接，失败返回 null。
 * [POS]: 二维码、系统相机深链、手工粘贴三种输入的统一入口。
 * [PROTOCOL]:
 *   1. 两种前缀都必须与 App/官网注册的路径完全一致：自定义 scheme 靠系统直接唤起，
 *      https 形式靠 Universal Link / App Link / App Linking 唤起。官网统一使用
 *      /app-link/scan/（带尾斜杠），同时兼容早期不带斜杠的链接。
 *   2. 不能用 RN 的 URL polyfill：它只把 http/https 当 host，自定义 scheme 的
 *      host 会解析成空串。这里按字符串拆分，规则与 src/lib/oauth-url.ts 一致。
 *   3. 只认四个参数；出现未知参数直接拒绝，避免把任意深链当成配对请求。
 */

export const PAIR_SCHEME = 'monkeyai-mobile://pair/scan';
/** 官网二维码使用 https 形式，系统浏览器/相机可按通用链接唤起 App。 */
export const APP_LINK_PAIR_URL = 'https://work.baizhi.cloud/app-link/scan/';
/** 兼容早期不带尾斜杠的链接；新生成的二维码统一带斜杠。 */
const LEGACY_APP_LINK_PAIR_URL = 'https://work.baizhi.cloud/app-link/scan';
const PAIR_PREFIXES = [PAIR_SCHEME, APP_LINK_PAIR_URL, LEGACY_APP_LINK_PAIR_URL];

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
/** base64url 32 字节是 43 字符；留出余量但不接受任意长度。 */
const SECRET = /^[A-Za-z0-9_-]{43,64}$/;
const ALLOWED = ['v', 'server', 'id', 'secret'];

/** 官网域名；手机 APP 下载入口就挂在它的 clients 片段上。 */
const APP_DOWNLOAD_HOSTS = ['work.baizhi.cloud'];

export interface PairPayload {
  /** 已去掉尾斜杠的服务端地址。 */
  serverUrl: string;
  pairingId: string;
  secret: string;
}

export function parsePairPayload(value: string): PairPayload | null {
  const raw = value.trim();
  const prefix = PAIR_PREFIXES.map(item => `${item}?`).find(item =>
    raw.startsWith(item),
  );
  if (!prefix) return null;

  const params = new Map<string, string>();
  for (const pair of raw.slice(prefix.length).split('&')) {
    if (!pair) continue;
    const eq = pair.indexOf('=');
    if (eq <= 0) return null;
    let key: string;
    let item: string;
    try {
      key = decodeURIComponent(pair.slice(0, eq));
      item = decodeURIComponent(pair.slice(eq + 1));
    } catch {
      return null;
    }
    // 重复参数也不接受：Map 会静默覆盖，等于允许后一个值盖掉前一个。
    if (!ALLOWED.includes(key) || params.has(key)) return null;
    params.set(key, item);
  }

  if (params.get('v') !== '1') return null;

  const server = params.get('server') ?? '';
  const id = params.get('id') ?? '';
  const secret = params.get('secret') ?? '';

  if (!isServerUrl(server)) return null;
  if (!UUID.test(id) || !SECRET.test(secret)) return null;

  return { serverUrl: server.replace(/\/+$/, ''), pairingId: id, secret };
}

/**
 * 服务端地址只接受 http(s) 且必须是纯 origin + 可选路径前缀。
 * 带用户信息、查询串或片段的地址一律拒绝：它们不可能是服务端的 public_url，
 * 却可能被用来伪造「看起来像我们服务器」的链接。
 */
function isServerUrl(value: string): boolean {
  if (!/^https?:\/\/[^\s]+$/.test(value)) return false;
  if (value.includes('@')) return false;
  if (value.includes('?') || value.includes('#')) return false;
  const afterScheme = value.replace(/^https?:\/\//, '');
  return afterScheme.length > 0 && !afterScheme.startsWith('/');
}

/**
 * 判断一条内容是不是官网「下载手机 APP」入口的二维码。
 *
 * 桌面端配对弹层第一步的二维码不是登录码，而是官网的下载入口
 * （`apps/web/src/shared/links.ts` 的 MOBILE_APP_DOWNLOAD_URL）。
 * 手机扫到它说明用户扫错了那一个，要给出「请在电脑上点『我已安装好 APP』」
 * 的专门提示，而不是笼统的「请扫描登录二维码」。
 *
 * 只认官网域名 + clients 片段：查询串（utm_*）与尾斜杠都忽略，
 * 因为跳转链接上会带来源参数。
 */
export function isAppDownloadQr(value: string): boolean {
  /*
    这里同样不用 URL：RN 的 polyfill 对 hash / 自定义 scheme 的处理不可靠，
    而判断只需要「scheme、host、路径片段」三件事，按字符串拆更稳。
  */
  const raw = value.trim();
  const match = /^https?:\/\/([^/?#\s]+)([^?#\s]*)(?:\?[^#\s]*)?(?:#([^\s]*))?/i.exec(
    raw,
  );
  if (!match) return false;
  const host = match[1].toLowerCase().replace(/^www\./, '').replace(/:\d+$/, '');
  if (!APP_DOWNLOAD_HOSTS.includes(host)) return false;
  const segments = `${match[2]} ${match[3] ?? ''}`
    .toLowerCase()
    .split(/[\s/#?&]+/)
    .filter(Boolean);
  return segments.includes('clients');
}

/** 判断一条深链是不是配对链接；只用于分流，解析失败仍按「不是配对」处理。 */
export function isPairLink(value: string): boolean {
  const raw = value.trim();
  return PAIR_PREFIXES.some(prefix => raw.startsWith(`${prefix}?`));
}
