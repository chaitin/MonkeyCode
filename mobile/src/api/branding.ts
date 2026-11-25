/**
 * [INPUT]: 依赖全局 fetch 与 src/api/http 的地址归一。
 * [OUTPUT]: 读服务端的公开品牌信息（团队名称 + 产品名称），用于登录前确认地址是否正确。
 * [POS]: 登录前的唯一匿名探针；地址填完先过这一关，能读到合法响应体才继续授权。
 * [PROTOCOL]:
 *   1. `GET {server}/api/auth/v1/branding`，**无需鉴权**（服务端 AuthRouter 上的匿名端点，
 *      见 backend/internal/identity/oauth.go 的 `router.Get("/branding", s.branding)`）。
 *   2. 响应体：`{ workspace_name, product_name, machine_code?, has_commercial_license? }`。
 *      `workspace_name` 就是团队名称，界面用它确认「连到了对的服务器」。
 *   3. 与桌面端 packages/host-bridge/src/branding.ts 的 readServerBranding 同一套判定：
 *      **两个字段都必须是字符串**才算合法；任一缺失或类型不对，一律当作「不是这台服务器」，
 *      而不是硬猜。这样旧服务端（没有这个端点）会被明确拒绝，而不是等到授权页才失败。
 *   4. 失败要能区分三件事：地址格式不对 / 连不上 / 连上了但不是 MonkeyAI 服务器。
 *      三者给用户的动作完全不同，合并成一句「登录失败」等于让用户去试。
 */

import { customBrandName } from '@monkeyai/protocol/branding';
import { currentLocale } from '../i18n';
import { OEM, oemName, oemTeam } from '../oem';
import { createLogger } from '../lib/log';
import { setTrustedServerOrigin } from '../lib/tls-trust';

const log = createLogger('branding');

/** 探针的独立超时：比通用请求短，用户正等着「地址对不对」这一个结论。 */
export const BRANDING_TIMEOUT_MS = 8_000;

/** 响应体上限：品牌信息只有几个字段，超出说明对面不是这个服务。 */
const MAX_BYTES = 64 * 1024;

/** 公开品牌信息。 */
export interface Branding {
  /** 团队名称；服务端没配置时是默认值 "Monkey AI"，不会是空串 */
  workspaceName: string;
  /** 产品名称；界面按语言兜底用 */
  productName: string;
}

/**
 * 探针失败的原因。
 *
 * 分成四档而不是一档，因为用户要做的事完全不同：
 * - invalid：地址本身不对，改输入
 * - unreachable：连不上，查网络 / 地址是否可达
 * - notBranded：连上了但没有这个端点，多半是地址指向了别的系统
 * - badResponse：有响应但形状不对，服务端版本太旧或中间有代理
 */
export type BrandingFailure = 'invalid' | 'unreachable' | 'notBranded' | 'badResponse';

export class BrandingError extends Error {
  constructor(readonly reason: BrandingFailure, message?: string) {
    super(message ?? reason);
    this.name = 'BrandingError';
  }
}

/** 拼接品牌端点；已带尾斜杠的地址不会拼出双斜杠。 */
export function brandingUrl(serverUrl: string): string {
  const base = serverUrl.replace(/\/+$/, '');
  return `${base}/api/auth/v1/branding`;
}

/** 从响应体里取团队信息；形状不对返回 null。 */
export function parseBranding(value: unknown): Branding | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  /*
    两个字段都必须是字符串。桌面端同样严格：缺一个就当作「不是这台服务器」。
    放宽成「有 workspace_name 就认」会让半成品网关蒙混过关，
    用户进去之后才发现登录接口也不存在。
  */
  if (
    typeof record.workspace_name !== 'string' ||
    typeof record.product_name !== 'string'
  ) {
    return null;
  }
  return {
    workspaceName: record.workspace_name.trim(),
    productName: record.product_name.trim(),
  };
}

/**
 * 探测一台服务器，成功时返回团队信息。
 *
 * 失败一律抛 BrandingError，调用方按 reason 给文案。
 * 不传 token、不带 cookie：这是登录前的匿名请求。
 */
export async function readBranding(
  serverUrl: string,
  options: {
    timeoutMs?: number;
    fetchImpl?: typeof fetch;
    /**
     * 是否把这台服务器登记为受信来源（用产品 CA 校验它的证书）。
     *
     * 默认 false。只有「用户主动指定要连这台服务器」的入口才传 true：
     * 登录、扫码配对。预热已保存账号的团队名不能传——那是后台批量探测，
     * 里面可能有公网证书的服务器（如 work.chaitin.net），
     * 一旦登记就会被产品 CA 校验，直接 CERTIFICATE_VERIFY_FAILED。
     */
    trust?: boolean;
  } = {},
): Promise<Branding> {
  /*
    先登记受信来源，**并且等它完成**，再发请求。

    这个函数是**登录流程的第一跳**（login-flow 在拿授权码之前先探品牌），
    而 setTrustedServerOrigin 原本只在登录成功后的 wireSources 里调用——
    于是探品牌这一步永远走系统根，自签服务器直接 -1202。
    放在这里等于「用户一旦指定了某台服务器，它就用产品 CA 校验」。

    必须 await：原生方法派发到模块队列异步执行，不等它就发请求等于没登记。
  */
  if (options.trust) await setTrustedServerOrigin(serverUrl);

  const doFetch = options.fetchImpl ?? fetch;
  const controller = new AbortController();
  const timer = setTimeout(
    () => controller.abort(),
    options.timeoutMs ?? BRANDING_TIMEOUT_MS,
  );

  let response: Response;
  try {
    response = await doFetch(brandingUrl(serverUrl), {
      method: 'GET',
      // 不带凭据、不跟随重定向：重定向到别的系统上读到的品牌不算数
      credentials: 'omit',
      redirect: 'error',
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    });
  } catch (error) {
    // 超时与 DNS/连接失败在这里都是 abort 或 TypeError，对用户是同一件事
    const aborted = (error as { name?: string })?.name === 'AbortError';
    log.warn('品牌探针失败', { serverUrl, aborted });
    throw new BrandingError('unreachable', aborted ? 'timeout' : 'network');
  } finally {
    clearTimeout(timer);
  }

  if (response.status === 404) {
    // 连上了但没有这个端点：大概率地址指向了别的系统
    throw new BrandingError('notBranded', 'endpoint_missing');
  }
  if (!response.ok) {
    throw new BrandingError('badResponse', `http_${response.status}`);
  }

  let text: string;
  try {
    text = await response.text();
  } catch {
    throw new BrandingError('badResponse', 'body_unreadable');
  }
  if (text.length > MAX_BYTES) {
    throw new BrandingError('badResponse', 'body_too_large');
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    // 返回 HTML（网关首页、登录页）时走这里
    throw new BrandingError('badResponse', 'not_json');
  }

  const branding = parseBranding(parsed);
  if (!branding) {
    throw new BrandingError('badResponse', 'unexpected_shape');
  }
  log.info('品牌探针成功', { serverUrl });
  if (!OEM) return branding;
  const locale = currentLocale();
  if (OEM.acceptBrandOverride) return {
    productName: customBrandName('productName', branding.productName) || oemName(locale),
    // 团队名参与跨语言的持久缓存，此处只去掉默认值，不把本地翻译写入缓存。
    workspaceName: customBrandName('workspaceName', branding.workspaceName),
  };
  return { productName: oemName(locale), workspaceName: oemTeam(locale) };
}
