/**
 * [INPUT]: 依赖 createAuthService 与注入的假 linking / 密钥库 / 待登录存储。
 * [OUTPUT]: 覆盖「浏览器打不开」「等回调超时」两条失败路径及其清理。
 * [POS]: 登录超时的回归；没有它用户会永久卡在「正在换取登录凭据」。
 * [PROTOCOL]: 超时时长见 src/auth/session.ts 的 LOGIN_TIMEOUT_MS。
 */

import {
  AuthError,
  AuthErrorCode,
  LOGIN_TIMEOUT_MS,
  createAuthService,
} from '../src/auth/session';
import type { PendingLoginRecord, PendingLoginStore } from '../src/lib/secure-store';
import type { CredentialStore } from '../src/services';

/** 内存版凭据库：只实现 signIn 路径会用到的五个方法。 */
function fakeStore(): CredentialStore {
  return {
    available: async () => true,
    save: async () => undefined,
    load: async () => null,
    clear: async () => undefined,
  };
}

function fakePendingStore(): PendingLoginStore & { cleared: number } {
  const state = { record: null as PendingLoginRecord | null, cleared: 0 };
  return {
    get cleared() {
      return state.cleared;
    },
    save: async (record: PendingLoginRecord) => {
      state.record = record;
    },
    load: async () => state.record,
    clear: async () => {
      state.cleared += 1;
      state.record = null;
    },
  } as unknown as PendingLoginStore & { cleared: number };
}

function service(options: {
  openURL?: (url: string) => Promise<unknown>;
  pending?: PendingLoginStore;
}) {
  return createAuthService({
    store: fakeStore(),
    pendingStore: options.pending ?? fakePendingStore(),
    linking: {
      openURL: options.openURL ?? (async () => undefined),
      addEventListener: () => ({ remove: () => undefined }),
      getInitialURL: async () => null,
    },
    oauth: {
      exchangeCode: async () => {
        throw new Error('本用例不该走到换票');
      },
      refreshToken: async () => {
        throw new Error('本用例不该刷新');
      },
      revokeToken: async () => undefined,
    },
  });
}

/** 取一个 Promise 的错误，避免未处理 rejection 打断测试。 */
async function errorOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
    return null;
  } catch (error) {
    return error;
  }
}

describe('signIn 失败路径', () => {
  it('浏览器打不开时立刻报错，不进入等待', async () => {
    const svc = service({
      openURL: async () => {
        throw new Error('no activity');
      },
    });

    const error = await errorOf(svc.signIn('https://example.com'));
    expect(error).toBeInstanceOf(AuthError);
    expect((error as AuthError).code).toBe(AuthErrorCode.browser);
  });

  it('等回调超时会报 timeout，并清掉在途参数', async () => {
    jest.useFakeTimers();
    try {
      const pending = fakePendingStore();
      const svc = service({ pending });

      // openURL 正常返回，但永远等不到回调（浏览器没起来）
      const promise = svc.signIn('https://example.com');
      const caught = errorOf(promise);

      // 让 openURL 的 await 走完，进入等待
      await flushMicrotasks();
      expect(pending.cleared).toBe(0);

      await jest.advanceTimersByTimeAsync(LOGIN_TIMEOUT_MS + 10);

      const error = await caught;
      expect(error).toBeInstanceOf(AuthError);
      expect((error as AuthError).code).toBe(AuthErrorCode.timeout);
      // 超时后必须把在途参数清掉，否则下一次登录会被上一轮的 state 干扰
      expect(pending.cleared).toBeGreaterThan(0);
    } finally {
      jest.useRealTimers();
    }
  }, 10_000);

  /*
    用户关掉授权页时要能立刻落地。没有这条，Promise 要挂满 3 分钟，
    界面上的按钮一直是禁用状态，用户以为卡死。
  */
  it('cancelSignIn 让等待中的 signIn 立刻以 cancelled 结束，并清掉在途参数', async () => {
    const pending = fakePendingStore();
    const svc = service({ pending });

    const promise = svc.signIn('https://example.com');
    const caught = errorOf(promise);
    await flushMicrotasks();

    svc.cancelSignIn?.();

    const error = await caught;
    expect(error).toBeInstanceOf(AuthError);
    expect((error as AuthError).code).toBe(AuthErrorCode.cancelled);
    expect(pending.cleared).toBeGreaterThan(0);
  });

  it('没有在途登录时 cancelSignIn 是空操作', () => {
    const svc = service({});
    expect(() => svc.cancelSignIn?.()).not.toThrow();
  });
});

/** 把微任务队列跑空：这里没有 React 树，只需要让 signIn 内部的 await 依次推进。 */
async function flushMicrotasks(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}
