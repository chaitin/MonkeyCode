/**
 * [INPUT]: 依赖 beginServerLogin、mock 的品牌探针与弹层 store。
 * [OUTPUT]: 覆盖登录编排的四件事：顺序、失败文案、弹层参数、用户取消后立刻落地。
 * [POS]: src/auth/login-flow 的单元回归。登录页与欢迎页共用这一份编排，
 *        任何一处顺序写反，两个入口会一起错。
 * [PROTOCOL]:
 *   1. 顺序断言用 mock.invocationCallOrder，不靠"看起来先跑"。
 *   2. 取消那条必须验证 signIn 的 Promise 真的落地：不落地的话按钮要禁用
 *      三分钟，用户以为卡死。
 *   3. 弹层请求从 mock 的 openSheet 里取，这就是 App 实际渲染的那一份。
 */

jest.mock('../src/api/branding', () => ({
  ...jest.requireActual('../src/api/branding'),
  readBranding: jest.fn(),
}));

const mockWebAuthSupported = { value: true };
jest.mock('../src/components/WebAuthSheet', () => ({
  ...jest.requireActual('../src/components/WebAuthSheet'),
  webAuthSupported: () => mockWebAuthSupported.value,
}));

const mockOpenSheet = jest.fn();
const mockCloseSheet = jest.fn();
jest.mock('../src/store/sheets', () => ({
  ...jest.requireActual('../src/store/sheets'),
  openSheet: (...args: unknown[]) => mockOpenSheet(...args),
  closeSheet: () => mockCloseSheet(),
}));

import { BrandingError, readBranding } from '../src/api/branding';
import { beginServerLogin } from '../src/auth/login-flow';
import type { AuthService } from '../src/services';
import type { AuthSession } from '../src/types';
import type { WebAuthSheetRequest } from '../src/store/sheets';

const mockReadBranding = readBranding as jest.MockedFunction<typeof readBranding>;

/**
 * 只用到 signIn / handleCallback / cancelSignIn 三个成员的服务替身。
 *
 * 声明成具体形状而不是 AuthService：测试要直接读 mock 的调用记录，
 * 转成 AuthService 之后 jest.Mock 的方法签名就丢了。
 */
interface FakeService {
  signIn: jest.Mock;
  handleCallback: jest.Mock;
  cancelSignIn: jest.Mock;
}

function fakeService(overrides: Partial<FakeService> = {}): FakeService & AuthService {
  return {
    signIn: jest.fn(),
    handleCallback: jest.fn(async () => true),
    cancelSignIn: jest.fn(),
    ...overrides,
  } as unknown as FakeService & AuthService;
}

function handlers() {
  return {
    onProbing: jest.fn(),
    onWaiting: jest.fn(),
    onError: jest.fn(),
  };
}

/** 取最近一次打开授权弹层的请求（类型放宽到我们关心的字段）。 */
function lastWebAuth(): WebAuthSheetRequest {
  const request = mockOpenSheet.mock.calls.at(-1)?.[0] as WebAuthSheetRequest;
  expect(request.kind).toBe('webauth');
  return request;
}

const SESSION: AuthSession = {
  serverUrl: 'https://a.example.com',
  userId: 'u1',
  userName: 'fn ln',
  accessToken: 'a',
  refreshToken: 'r',
  expiresAt: 0,
  grantId: 'g',
  scopes: [],
};

beforeEach(() => {
  jest.clearAllMocks();
  mockWebAuthSupported.value = true;
  mockReadBranding.mockResolvedValue({
    workspaceName: '研发部',
    productName: '百智办公',
  });
});

describe('beginServerLogin 顺序', () => {
  it('地址不合法时既不探针也不登录', async () => {
    const service = fakeService();
    const h = handlers();

    const result = await beginServerLogin(service, 'ftp://x', h);

    expect(result).toBeNull();
    expect(mockReadBranding).not.toHaveBeenCalled();
    expect(service.signIn).not.toHaveBeenCalled();
    expect(h.onError).toHaveBeenCalledWith(expect.stringContaining('格式不合法'));
  });

  it('探针在 signIn 之前完成，并先报 probing 再报 waiting', async () => {
    const signIn = jest.fn(async () => SESSION);
    const h = handlers();

    const result = await beginServerLogin(fakeService({ signIn }), 'a.example.com', h);

    expect(result).toEqual(SESSION);
    expect(mockReadBranding).toHaveBeenCalledWith('https://a.example.com', {
      trust: true,
    });
    expect(signIn).toHaveBeenCalledTimes(1);
    expect(mockReadBranding.mock.invocationCallOrder[0]).toBeLessThan(
      signIn.mock.invocationCallOrder[0],
    );
    expect(h.onProbing.mock.invocationCallOrder[0]).toBeLessThan(
      h.onWaiting.mock.invocationCallOrder[0],
    );
    expect(h.onError).not.toHaveBeenCalled();
  });

  it('探针失败时不发起登录，并给出对应文案', async () => {
    mockReadBranding.mockRejectedValue(new BrandingError('unreachable'));
    const service = fakeService();
    const h = handlers();

    const result = await beginServerLogin(service, '10.0.0.1', h);

    expect(result).toBeNull();
    expect(service.signIn).not.toHaveBeenCalled();
    expect(h.onError).toHaveBeenCalledWith(expect.stringContaining('连不上'));
  });
});

describe('beginServerLogin 授权弹层', () => {
  it('把团队名与服务器地址交给弹层，标题才能写「登录到 团队名」', async () => {
    const signIn = jest.fn(
      async (_url: string, open?: (url: string) => void): Promise<AuthSession> => {
        open?.('https://a.example.com/oauth/authorize?x=1');
        // 打开弹层后流程还没结束，这里直接抛超时收尾
        throw Object.assign(new Error('timeout'), { code: 'login_timeout' });
      },
    );
    const h = handlers();

    await beginServerLogin(fakeService({ signIn }), 'a.example.com', h);

    const request = lastWebAuth();
    expect(request.url).toBe('https://a.example.com/oauth/authorize?x=1');
    expect(request.serverUrl).toBe('https://a.example.com');
    expect(request.teamName).toBe('研发部');
    // 失败也要收掉弹层，否则界面停在一个空弹层上
    expect(mockCloseSheet).toHaveBeenCalled();
  });

  it('用户关闭授权页时立刻放弃本次登录，文案说的是「取消」而不是「被取代」', async () => {
    const cancelSignIn = jest.fn();
    let rejectSignIn: (error: Error) => void = () => undefined;
    const signIn = jest.fn(
      (_url: string, open?: (url: string) => void): Promise<AuthSession> => {
        open?.('https://a.example.com/oauth/authorize?x=1');
        /*
          真实实现里 cancelSignIn 会 reject waiter。这里用一对象模拟：
          只在被调用时落地，验证编排确实调了它，而不是干等超时。
        */
        return new Promise<AuthSession>((_resolve, reject) => {
          rejectSignIn = reject;
        });
      },
    );
    cancelSignIn.mockImplementation(() => {
      rejectSignIn(Object.assign(new Error('cancelled'), { code: 'login_cancelled' }));
    });
    const h = handlers();

    const pending = beginServerLogin(fakeService({ signIn, cancelSignIn }), 'a.example.com', h);
    // 等 signIn 走到「打开弹层」那一步
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();

    expect(mockOpenSheet).toHaveBeenCalled();
    lastWebAuth().onCancel();

    await expect(pending).resolves.toBeNull();
    expect(cancelSignIn).toHaveBeenCalledTimes(1);
    expect(h.onError).toHaveBeenCalledWith(expect.stringContaining('取消'));
    expect(h.onError).not.toHaveBeenCalledWith(expect.stringContaining('取代'));
    expect(mockCloseSheet).toHaveBeenCalled();
  });

  it('不支持内嵌时退化成系统浏览器（signIn 只收到地址）', async () => {
    mockWebAuthSupported.value = false;
    const signIn = jest.fn(async () => SESSION);

    const result = await beginServerLogin(fakeService({ signIn }), 'a.example.com', handlers());

    expect(result).toEqual(SESSION);
    expect(signIn.mock.calls[0]).toHaveLength(1);
    expect(mockOpenSheet).not.toHaveBeenCalled();
  });
});
