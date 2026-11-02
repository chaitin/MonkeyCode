/**
 * [INPUT]: 依赖 src/api/branding 的 URL 拼接、响应解析与错误分档。
 * [OUTPUT]: 覆盖端口路径、四类失败、字段严格性与超时。
 * [POS]: T19 的协议层回归；探针是登录前唯一一道「地址对不对」的关卡。
 */

import {
  BrandingError,
  brandingUrl,
  parseBranding,
  readBranding,
} from '../src/api/branding';

const SERVER = 'https://work.chaitin.net';

/** fetch 的入参是 URL | RequestInfo，比 string 宽；保存断言用的 mock 类型放宽。 */
type FetchMock = jest.Mock<Promise<Response>, [unknown, RequestInit?]>;

function reply(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: () => Promise.resolve(typeof body === 'string' ? body : JSON.stringify(body)),
  } as unknown as Response;
}

function mockFetch(response: Response | Error): FetchMock {
  return jest.fn(async () => {
    if (response instanceof Error) throw response;
    return response;
  }) as unknown as FetchMock;
}

describe('brandingUrl', () => {
  it('拼到 /api/auth/v1/branding，尾斜杠不产生双斜杠', () => {
    expect(brandingUrl(SERVER)).toBe('https://work.chaitin.net/api/auth/v1/branding');
    expect(brandingUrl(`${SERVER}/`)).toBe(
      'https://work.chaitin.net/api/auth/v1/branding',
    );
    expect(brandingUrl(`${SERVER}//`)).toBe(
      'https://work.chaitin.net/api/auth/v1/branding',
    );
  });
});

describe('parseBranding', () => {
  it('两个字段都是字符串时取出来并去空白', () => {
    expect(
      parseBranding({ workspace_name: '  研发部 ', product_name: ' 百智办公 ' }),
    ).toEqual({ workspaceName: '研发部', productName: '百智办公' });
  });

  /*
    与桌面端 readServerBranding 同样严格：缺一个就当作「不是这台服务器」。
    放宽会让半成品网关蒙混过关，用户进去之后才发现登录接口也不存在。
  */
  it('缺字段或类型不对时返回 null', () => {
    expect(parseBranding({ workspace_name: '研发部' })).toBeNull();
    expect(parseBranding({ product_name: 'MonkeyAI' })).toBeNull();
    expect(parseBranding({ workspace_name: 1, product_name: 'MonkeyAI' })).toBeNull();
    expect(parseBranding([])).toBeNull();
    expect(parseBranding(null)).toBeNull();
  });
});

describe('readBranding', () => {
  it('成功时返回团队信息', async () => {
    const fetchImpl = mockFetch(
      reply({ workspace_name: '研发部', product_name: '百智办公' }),
    );
    await expect(readBranding(SERVER, { fetchImpl })).resolves.toEqual({
      workspaceName: '研发部',
      productName: '百智办公',
    });
  });

  it('不带凭据、不跟随重定向', async () => {
    const fetchImpl = mockFetch(reply({ workspace_name: 'a', product_name: 'b' }));
    await readBranding(SERVER, { fetchImpl });
    const init = fetchImpl.mock.calls[0][1]!;
    expect(init.method).toBe('GET');
    expect(init.credentials).toBe('omit');
    expect(init.redirect).toBe('error');
  });

  it('404 归 notBranded：连上了但不是这套系统', async () => {
    const fetchImpl = mockFetch(reply({}, 404));
    await expect(readBranding(SERVER, { fetchImpl })).rejects.toMatchObject({
      name: 'BrandingError',
      reason: 'notBranded',
    });
  });

  it('其它非 2xx 归 badResponse', async () => {
    const fetchImpl = mockFetch(reply({}, 500));
    await expect(readBranding(SERVER, { fetchImpl })).rejects.toMatchObject({
      reason: 'badResponse',
    });
  });

  it('返回 HTML（网关首页）归 badResponse，而不是抛解析异常', async () => {
    const fetchImpl = mockFetch(reply('<html>gateway</html>'));
    await expect(readBranding(SERVER, { fetchImpl })).rejects.toMatchObject({
      reason: 'badResponse',
    });
  });

  it('响应体缺字段归 badResponse', async () => {
    const fetchImpl = mockFetch(reply({ workspace_name: '只有这一个' }));
    await expect(readBranding(SERVER, { fetchImpl })).rejects.toMatchObject({
      reason: 'badResponse',
    });
  });

  it('网络错误 / 超时归 unreachable', async () => {
    const fetchImpl = mockFetch(new TypeError('Network request failed'));
    await expect(readBranding(SERVER, { fetchImpl })).rejects.toMatchObject({
      reason: 'unreachable',
    });
  });

  it('抛出的错误是 BrandingError，带 reason', async () => {
    const fetchImpl = mockFetch(reply({}, 404));
    const error = await readBranding(SERVER, { fetchImpl }).catch(e => e);
    expect(error).toBeInstanceOf(BrandingError);
  });
});
