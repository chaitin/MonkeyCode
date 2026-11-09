/**
 * [INPUT]: 依赖 LoginScreen 与多账号 AuthService 契约。
 * [OUTPUT]: 验证账号列表、切换、移除、服务地址编辑与新登录五条路径。
 * [POS]: 登录页多账号回归；这些交互错了用户会以为账号丢了。
 * [PROTOCOL]: 布局对齐桌面端 LoginPage + AccountPicker。
 */

// 登录页用 useSafeAreaInsets 自己排版；测试里没有 SafeAreaProvider，
// 用官方 mock 提供 0 inset 的默认值。
jest.mock(
  'react-native-safe-area-context',
  () => require('react-native-safe-area-context/jest/mock').default,
);

import React from 'react';
import { Alert } from 'react-native';
import ReactTestRenderer from 'react-test-renderer';

/*
  登录前会先探一次团队信息（GET /api/auth/v1/branding）。
  这一组用例关注的是账号与登录编排，探针默认放行；
  探针本身的行为见 tests/branding.test.ts 与 tests/login-probe.test.tsx。
*/
jest.mock('../src/api/branding', () => ({
  ...jest.requireActual('../src/api/branding'),
  readBranding: jest.fn(async () => ({
    workspaceName: '测试团队',
    productName: 'MonkeyAI',
  })),
}));

import { LoginScreen, normalizeServerInput } from '../src/screens/LoginScreen';
import { ServerSheet } from '../src/components/ServerSheet';
import {
  closeSheet,
  resetSheetsForTests,
  sheetRequest,
  useSheetRequest,
} from '../src/store/sheets';
beforeEach(resetSheetsForTests);
test.each([
  { managing: true, loggedIn: true },
  { managing: false, loggedIn: false },
])(
  '账号列表 managing=$managing / loggedIn=$loggedIn 统一长按服务器输入',
  async ({ managing, loggedIn }) => {
    const tree = await settle(
      await render(
        <LoginScreen
          managing={managing}
          onBack={() => {}}
          service={fakeService({
            accounts: [account({ isCurrent: true, loggedIn })],
          })}
        />,
      ),
    );
    expect(tree.root.findAllByProps({ testID: 'accounts-back' })).toHaveLength(
      0,
    );
    const button = tappable(tree, 'login-server-display');
    expect(button.props.delayLongPress).toBe(10_000);
    await ReactTestRenderer.act(async () => button.props.onLongPress());
    const request = sheetRequest();
    expect(request?.kind).toBe('server');
    if (request?.kind === 'server')
      expect(typeof request.onSubmit).toBe('function');
    expect(
      tree.root.findAllByProps({ testID: 'add-server-close' }).length,
    ).toBeGreaterThan(0);
    await ReactTestRenderer.act(async () => tree.unmount());
  },
);
function LoginTestHost({ children }: { children: React.ReactNode }) {
  const request = useSheetRequest();
  return (
    <>
      {children}
      {request?.kind === 'server' ? (
        <ServerSheet
          serverUrl={request.serverUrl}
          onClose={closeSheet}
          onSubmit={value => {
            closeSheet();
            request.onSubmit(value);
          }}
        />
      ) : null}
    </>
  );
}

import type { AccountSummary, AuthService } from '../src/services';
import type { AuthSession } from '../src/types';

const SESSION: AuthSession = {
  serverUrl: 'http://115.159.57.250',
  userId: 'u1',
  userName: 'fn ln',
  accessToken: 'a',
  refreshToken: 'r',
  expiresAt: Date.now() + 3_600_000,
  grantId: 'g',
  scopes: ['session:read'],
};

function account(patch: Partial<AccountSummary> = {}): AccountSummary {
  return {
    accountKey: 'http://115.159.57.250#u1',
    serverUrl: 'http://115.159.57.250',
    userId: 'u1',
    userName: 'fn ln',
    lastUsedAt: Date.now(),
    loggedIn: true,
    isCurrent: false,
    ...patch,
  };
}

interface Overrides {
  accounts?: AccountSummary[];
  switchTo?: (key: string) => Promise<AuthSession | null>;
  removeAccount?: (key: string) => Promise<void>;
  lastServerUrl?: () => Promise<string | null>;
  signIn?: (url: string) => Promise<AuthSession>;
  probeAccount?: (key: string) => Promise<'ok' | 'expired' | 'unreachable'>;
}

function fakeService(overrides: Overrides = {}): AuthService {
  return {
    signIn: overrides.signIn ?? (async () => SESSION),
    handleCallback: async () => false,
    accessToken: async () => 'a',
    current: () => null,
    signOut: async () => undefined,
    restore: async () => null,
    onChange: () => () => undefined,
    probeAccount: overrides.probeAccount ?? (async () => 'ok'),
    listAccounts: async () => overrides.accounts ?? [],
    switchTo: overrides.switchTo ?? (async () => null),
    removeAccount: overrides.removeAccount ?? (async () => undefined),
    lastServerUrl: overrides.lastServerUrl ?? (async () => null),
  };
}

function texts(tree: ReactTestRenderer.ReactTestRenderer): string[] {
  const out: string[] = [];
  const walk = (value: unknown): void => {
    if (typeof value === 'string' || typeof value === 'number') {
      out.push(String(value));
      return;
    }
    if (Array.isArray(value)) value.forEach(walk);
  };
  for (const node of tree.root.findAllByType(require('react-native').Text)) {
    walk(node.props.children);
  }
  return out;
}

/** 服务器输入框。TextInput 的 value 在 props 上，不在文本节点里。 */
function serverInput(
  tree: ReactTestRenderer.ReactTestRenderer,
): ReactTestRenderer.ReactTestInstance {
  return tree.root.find(
    node =>
      node.props.testID === 'login-server-input' &&
      typeof node.props.onChangeText === 'function',
  );
}

function serverValue(tree: ReactTestRenderer.ReactTestRenderer): string {
  return String(serverInput(tree).props.value ?? '');
}

function tappable(
  tree: ReactTestRenderer.ReactTestRenderer,
  testID: string,
): ReactTestRenderer.ReactTestInstance {
  return tree.root.find(
    node =>
      node.props.testID === testID && typeof node.props.onPress === 'function',
  );
}

async function render(element: React.ReactElement, manualLogin = true) {
  let tree!: ReactTestRenderer.ReactTestRenderer;
  await ReactTestRenderer.act(async () => {
    tree = ReactTestRenderer.create(<LoginTestHost>{element}</LoginTestHost>);
  });
  const entry = tree.root.findAll(
    node =>
      ['login-scan-login', 'intro-scan-login'].includes(node.props.testID) &&
      typeof node.props.onLongPress === 'function',
  )[0];
  if (entry && manualLogin)
    await ReactTestRenderer.act(async () => {
      entry.props.onLongPress();
    });
  return tree;
}

/** 等首次 effect 里的账号拉取完成。 */
async function settle(tree: ReactTestRenderer.ReactTestRenderer) {
  await ReactTestRenderer.act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
  return tree;
}

describe('normalizeServerInput', () => {
  it('补 https 协议', () => {
    expect(normalizeServerInput('example.com')).toBe('https://example.com');
  });

  it('保留显式 http', () => {
    expect(normalizeServerInput('http://115.159.57.250')).toBe(
      'http://115.159.57.250',
    );
  });

  it('去掉末尾斜杠', () => {
    expect(normalizeServerInput('https://example.com/')).toBe(
      'https://example.com',
    );
  });

  it('拒绝空串与含空格的输入', () => {
    expect(normalizeServerInput('')).toBeNull();
    expect(normalizeServerInput('  ')).toBeNull();
    expect(normalizeServerInput('exa mple.com')).toBeNull();
  });

  it('拒绝非 http(s) 协议', () => {
    expect(normalizeServerInput('ftp://example.com')).toBeNull();
    expect(normalizeServerInput('file:///tmp')).toBeNull();
  });
});

describe('未登录扫码入口', () => {
  it('没有本地账号时复用首启欢迎页，并保留配对回调', async () => {
    const onPairing = jest.fn();
    const tree = await render(
      <LoginScreen service={fakeService()} onPairing={onPairing} />,
      false,
    );
    const intro = tree.root.findByType(
      require('../src/screens/IntroScreen').IntroScreen,
    );
    expect(intro.props.onPairing).toBe(onPairing);
    expect(texts(tree).join('')).toContain('危险操作，先问你一句');
    expect(
      tree.root.findAllByProps({ testID: 'intro-scan-login' }).length,
    ).toBeGreaterThan(0);
    expect(
      tree.root.findAllByProps({ testID: 'login-scan-login' }),
    ).toHaveLength(0);
  });

  it('读取账号期间不闪出无账号扫码页，读到已有账号后直接展示列表', async () => {
    let resolveAccounts!: (accounts: AccountSummary[]) => void;
    const service = fakeService();
    service.listAccounts = () =>
      new Promise(resolve => {
        resolveAccounts = resolve;
      });
    const tree = await render(<LoginScreen service={service} />, false);
    expect(
      tree.root.findAllByProps({ testID: 'intro-scan-login' }),
    ).toHaveLength(0);
    expect(
      tree.root.findAllByProps({ testID: 'login-scan-login' }),
    ).toHaveLength(0);
    await ReactTestRenderer.act(async () => resolveAccounts([account()]));
    expect(texts(tree).join('')).toContain('选择账号');
    expect(
      tree.root.findAllByProps({ testID: 'intro-scan-login' }),
    ).toHaveLength(0);
    expect(tappable(tree, 'account-row-' + account().accountKey)).toBeTruthy();
  });
});

describe('账号列表', () => {
  it('展示已登录账号与服务地址', async () => {
    const tree = await settle(
      await render(
        <LoginScreen service={fakeService({ accounts: [account()] })} />,
      ),
    );
    const all = texts(tree).join('');
    expect(all).toContain('fn ln');
    // 组头直接显示 host，没有「本机账号」这样的中间标题
    expect(all).toContain('115.159.57.250');
    expect(all).toContain('选择账号');
  });

  it('当前账号标「当前」', async () => {
    const tree = await settle(
      await render(
        <LoginScreen
          service={fakeService({ accounts: [account({ isCurrent: true })] })}
        />,
      ),
    );
    expect(texts(tree).join('')).toContain('当前');
  });

  it('已退出的账号标「已退出」', async () => {
    const tree = await settle(
      await render(
        <LoginScreen
          service={fakeService({ accounts: [account({ loggedIn: false })] })}
        />,
      ),
    );
    expect(texts(tree).join('')).toContain('已退出');
  });

  it('没有账号时直接给服务器输入框，不显示账号行', async () => {
    const tree = await settle(
      await render(<LoginScreen service={fakeService()} />),
    );
    expect(
      tree.root.findAllByProps({ testID: 'login-server-input' }).length,
    ).toBeGreaterThan(0);
    expect(texts(tree).join('')).not.toContain('选择账号');
  });

  it('点已登录账号触发 switchTo 并回调', async () => {
    const switchTo = jest.fn(async () => SESSION);
    const onSignedIn = jest.fn();
    const target = account();
    const tree = await settle(
      await render(
        <LoginScreen
          service={fakeService({ accounts: [target], switchTo })}
          onSignedIn={onSignedIn}
        />,
      ),
    );

    await ReactTestRenderer.act(async () => {
      await tappable(tree, `account-row-${target.accountKey}`).props.onPress();
    });

    expect(switchTo).toHaveBeenCalledWith(target.accountKey);
    expect(onSignedIn).toHaveBeenCalledWith(SESSION);
  });
  it('已保存账号切换使用独立回调，不重复触发登录成功提示', async () => {
    const onSignedIn = jest.fn();
    const onSwitched = jest.fn();
    const target = account();
    const tree = await settle(
      await render(
        <LoginScreen
          service={fakeService({
            accounts: [target],
            switchTo: async () => SESSION,
          })}
          onSignedIn={onSignedIn}
          onSwitched={onSwitched}
        />,
      ),
    );
    await ReactTestRenderer.act(async () =>
      tappable(tree, `account-row-${target.accountKey}`).props.onPress(),
    );
    expect(onSwitched).toHaveBeenCalledWith(SESSION);
    expect(onSignedIn).not.toHaveBeenCalled();
  });

  it('switchTo 返回 null 时提示需要重新登录，不回调', async () => {
    const onSignedIn = jest.fn();
    const target = account();
    const tree = await settle(
      await render(
        <LoginScreen
          service={fakeService({
            accounts: [target],
            switchTo: async () => null,
          })}
          onSignedIn={onSignedIn}
        />,
      ),
    );

    await ReactTestRenderer.act(async () => {
      await tappable(tree, `account-row-${target.accountKey}`).props.onPress();
    });

    expect(onSignedIn).not.toHaveBeenCalled();
    expect(texts(tree).join('')).toContain('登录已失效');
  });

  it('已退出的当前账号仍能重新登录，并用它原来的地址', async () => {
    const signIn = jest.fn(async () => SESSION);
    const target = account({
      isCurrent: true,
      loggedIn: false,
      serverUrl: 'https://other.example.com',
    });
    const tree = await settle(
      await render(
        <LoginScreen service={fakeService({ accounts: [target], signIn })} />,
      ),
    );

    await ReactTestRenderer.act(async () => {
      await tappable(tree, `account-row-${target.accountKey}`).props.onPress();
    });

    expect(signIn).toHaveBeenCalledWith('https://other.example.com');
  });

  it('移除账号走二次确认', async () => {
    const removeAccount = jest.fn(async () => undefined);
    const spy = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    const target = account();
    const tree = await settle(
      await render(
        <LoginScreen
          service={fakeService({ accounts: [target], removeAccount })}
        />,
      ),
    );

    await ReactTestRenderer.act(async () => {
      tappable(tree, `account-remove-${target.accountKey}`).props.onPress();
    });

    // 只弹确认框，还没删
    expect(spy).toHaveBeenCalled();
    expect(removeAccount).not.toHaveBeenCalled();

    // 模拟用户点「移除」
    const buttons = spy.mock.calls[0][2] as {
      text: string;
      onPress?: () => void;
    }[];
    const confirm = buttons.find(item => item.text === '移除');
    await ReactTestRenderer.act(async () => {
      confirm?.onPress?.();
      await Promise.resolve();
    });
    expect(removeAccount).toHaveBeenCalledWith(target.accountKey);
    spy.mockRestore();
  });
});

describe('服务地址编辑', () => {
  it('无账号时长按打开共用服务器 sheet，底层保留欢迎页', async () => {
    const tree = await settle(
      await render(<LoginScreen service={fakeService()} />),
    );

    expect(
      tree.root.findAllByProps({ testID: 'login-server-input' }).length,
    ).toBeGreaterThan(0);
    expect(() => tappable(tree, 'login-submit')).not.toThrow();
    // 无账号时不该出现折叠入口，它没有任何可折叠的东西
    expect(() => tappable(tree, 'login-server-display')).toThrow();
    expect(texts(tree).join('')).toContain('继续登录');
  });

  it('有账号时服务器输入框默认折叠', async () => {
    const tree = await settle(
      await render(
        <LoginScreen service={fakeService({ accounts: [account()] })} />,
      ),
    );

    // 默认折叠：只有一行入口，没有输入框
    expect(() => tappable(tree, 'login-server-display')).not.toThrow();
    expect(
      tree.root.findAllByProps({ testID: 'login-server-input' }),
    ).toHaveLength(0);
  });

  it('有账号时长按入口打开共用原生 sheet，关闭后保留列表', async () => {
    const tree = await settle(
      await render(
        <LoginScreen service={fakeService({ accounts: [account()] })} />,
      ),
    );

    // 初始是账号列表：没有输入框，底部有「添加服务器」
    expect(
      tree.root.findAllByProps({ testID: 'login-server-input' }),
    ).toHaveLength(0);
    expect(() => tappable(tree, 'login-server-display')).not.toThrow();

    await ReactTestRenderer.act(async () => {
      tappable(tree, 'login-server-display').props.onLongPress();
    });

    expect(sheetRequest()?.kind).toBe('server');
    // 已有账号：共用 sheet，账号列表仍在下面
    expect(
      tree.root.findAllByProps({ testID: 'login-server-input' }).length,
    ).toBeGreaterThan(0);
    expect(tappable(tree, 'login-submit')).toBeTruthy();

    await ReactTestRenderer.act(async () => {
      tappable(tree, 'add-server-close').props.onPress();
    });

    expect(
      tree.root.findAllByProps({ testID: 'login-server-input' }),
    ).toHaveLength(0);
    expect(() => tappable(tree, 'login-server-display')).not.toThrow();
  });

  it('切到登录场景后改地址并点登录，会用新地址发请求', async () => {
    jest.useFakeTimers();
    try {
      const signIn = jest.fn(async () => SESSION);
      const tree = await settle(
        await render(
          <LoginScreen
            service={fakeService({ accounts: [account()], signIn })}
          />,
        ),
      );

      await ReactTestRenderer.act(async () => {
        tappable(tree, 'login-server-display').props.onLongPress();
        jest.advanceTimersByTime(1000);
      });
      const input = tree.root.find(
        node =>
          node.props.testID === 'login-server-input' &&
          typeof node.props.onChangeText === 'function',
      );
      await ReactTestRenderer.act(async () => {
        input.props.onChangeText('example.com');
      });
      await ReactTestRenderer.act(async () => {
        await tappable(tree, 'login-submit').props.onPress();
      });

      // 无协议输入会被补成 https
      expect(signIn).toHaveBeenCalledWith('https://example.com');
    } finally {
      jest.useRealTimers();
    }
  });

  it('非法地址时主按钮禁用，不会发请求', async () => {
    const signIn = jest.fn(async () => SESSION);
    const tree = await settle(
      await render(<LoginScreen service={fakeService({ signIn })} />),
    );

    const input = tree.root.find(
      node =>
        node.props.testID === 'login-server-input' &&
        typeof node.props.onChangeText === 'function',
    );
    await ReactTestRenderer.act(async () => {
      input.props.onChangeText('ftp://nope');
    });

    // 按钮被禁用：拿不到可点的节点，或者 onPress 不存在
    const submit = tree.root.findAll(
      node =>
        node.props.testID === 'login-submit' &&
        typeof node.props.onPress === 'function',
    );
    expect(submit.length === 0 || submit[0].props.disabled === true).toBe(true);
    expect(signIn).not.toHaveBeenCalled();
  });

  it('启动时回填上次的服务地址', async () => {
    const tree = await settle(
      await render(
        <LoginScreen
          service={fakeService({
            lastServerUrl: async () => 'https://saved.example.com',
          })}
        />,
      ),
    );
    expect(serverValue(tree)).toBe('https://saved.example.com');
  });
});

describe('新账号登录', () => {
  it('没有账号时填完地址即可登录，空地址不发请求（T30）', async () => {
    const signIn = jest.fn(async () => SESSION);
    const onSignedIn = jest.fn();
    const tree = await settle(
      await render(
        <LoginScreen
          service={fakeService({ signIn })}
          onSignedIn={onSignedIn}
        />,
      ),
    );

    // 地址框不再预填默认服务器：空地址时按钮禁用，点不动
    expect(serverValue(tree)).toBe('');
    const empty = tree.root.findAll(
      node =>
        node.props.testID === 'login-submit' &&
        typeof node.props.onPress === 'function',
    );
    expect(empty.length === 0 || empty[0].props.disabled === true).toBe(true);
    expect(signIn).not.toHaveBeenCalled();

    await ReactTestRenderer.act(async () => {
      tree.root
        .find(
          node =>
            node.props.testID === 'login-server-input' &&
            typeof node.props.onChangeText === 'function',
        )
        .props.onChangeText('115.159.57.250');
    });
    await ReactTestRenderer.act(async () => {
      await tappable(tree, 'login-submit').props.onPress();
    });

    expect(signIn).toHaveBeenCalledTimes(1);
    expect(onSignedIn).toHaveBeenCalledWith(SESSION);
  });

  it('managing 模式先显示账号列表，与冷启动看到的登录页一致', async () => {
    const tree = await settle(
      await render(
        <LoginScreen
          service={fakeService({ accounts: [account()] })}
          managing
          onBack={() => undefined}
        />,
      ),
    );

    // 账号管理要的就是「本机有哪些账号」，所以先给列表而不是服务器表单
    expect(tappable(tree, 'account-row-' + account().accountKey)).toBeTruthy();
    expect(
      tree.root.findAllByProps({ testID: 'login-server-input' }),
    ).toHaveLength(0);
    expect(texts(tree).join('')).toContain('选择账号');
    expect(texts(tree).join('')).toContain(
      '同一台手机可以登录多台服务器，任务会跟着所选账号走。',
    );
    expect(texts(tree).join('')).not.toContain('管理已登录的账号');
  });

  it('managing 模式下可以切到登录表单再取消回列表', async () => {
    jest.useFakeTimers();
    try {
      const tree = await settle(
        await render(
          <LoginScreen
            service={fakeService({ accounts: [account()] })}
            managing
            onBack={() => undefined}
          />,
        ),
      );

      await ReactTestRenderer.act(async () => {
        tappable(tree, 'login-server-display').props.onLongPress();
        jest.advanceTimersByTime(1000);
      });
      expect(
        tree.root.findAllByProps({ testID: 'login-server-input' }).length,
      ).toBeGreaterThan(0);

      await ReactTestRenderer.act(async () => {
        tappable(tree, 'add-server-close').props.onPress();
        jest.advanceTimersByTime(1000);
      });
      expect(
        tree.root.findAllByProps({ testID: 'login-server-input' }),
      ).toHaveLength(0);
    } finally {
      jest.useRealTimers();
    }
  });

  it('managing 模式沿用选择账号标题，不显示返回按钮', async () => {
    const onBack = jest.fn();
    const tree = await settle(
      await render(
        <LoginScreen
          service={fakeService({ accounts: [account()] })}
          managing
          onBack={onBack}
        />,
      ),
    );
    expect(texts(tree).join('')).toContain('选择账号');
    expect(texts(tree).join('')).toContain(
      '同一台手机可以登录多台服务器，任务会跟着所选账号走。',
    );
    expect(texts(tree).join('')).not.toContain('管理已登录的账号');
    expect(tree.root.findAllByProps({ testID: 'accounts-back' })).toHaveLength(
      0,
    );
    expect(onBack).not.toHaveBeenCalled();
  });

  it('managing 模式点当前账号即离开账号管理', async () => {
    const onBack = jest.fn();
    const target = account({ isCurrent: true });
    const tree = await settle(
      await render(
        <LoginScreen
          service={fakeService({ accounts: [target] })}
          managing
          onBack={onBack}
        />,
      ),
    );

    await ReactTestRenderer.act(async () => {
      tappable(tree, `account-row-${target.accountKey}`).props.onPress();
    });
    expect(onBack).toHaveBeenCalled();
  });

  it('非 managing 时当前账号不可点', async () => {
    const target = account({ isCurrent: true });
    const tree = await settle(
      await render(
        <LoginScreen service={fakeService({ accounts: [target] })} />,
      ),
    );
    // 没有可离开的页面：节点仍在，但被 disabled，拿不到可点的处理器
    const row = tree.root.find(
      node => node.props.testID === `account-row-${target.accountKey}`,
    );
    expect(row.props.disabled).toBe(true);
  });
});

describe('账号分组', () => {
  it('组头显示团队名、host 与账号数，行内保留删除入口', async () => {
    const first = account({ accountKey: 'a', userName: '林哲' });
    const second = account({
      accountKey: 'b',
      userName: 'yuki',
      userEmail: 'yuki@chaitin.com',
    });
    const tree = await settle(
      await render(
        <LoginScreen service={fakeService({ accounts: [first, second] })} />,
      ),
    );

    const all = texts(tree).join('');
    expect(all).toContain('115.159.57.250');
    expect(all).toContain('测试团队 (115.159.57.250)');
    expect(all).toContain('2 个账号');
    expect(all).toContain('删除');
    expect(tappable(tree, `account-remove-${first.accountKey}`)).toBeTruthy();
  });

  it('不同服务器分成两组，各自显示账号数', async () => {
    const tree = await settle(
      await render(
        <LoginScreen
          service={fakeService({
            accounts: [
              account({ accountKey: 'a', serverUrl: 'https://a.example.com' }),
              account({ accountKey: 'b', serverUrl: 'https://b.example.com' }),
            ],
          })}
        />,
      ),
    );

    const all = texts(tree).join('');
    expect(all).toContain('a.example.com');
    expect(all).toContain('b.example.com');
    expect(all.match(/1 个账号/g)).toHaveLength(2);
  });
});

describe('登录失效探测', () => {
  /** 等探测的 Promise 链跑完：probeAccount → setHealth → 重渲染。 */
  async function flushHealth(
    tree: ReactTestRenderer.ReactTestRenderer,
  ): Promise<void> {
    for (let i = 0; i < 6; i++) {
      await ReactTestRenderer.act(async () => {
        await Promise.resolve();
      });
    }
    expect(tree).toBeTruthy();
  }

  it('探测到失效时在行内标出来', async () => {
    const target = account();
    const tree = await settle(
      await render(
        <LoginScreen
          service={fakeService({
            accounts: [target],
            probeAccount: async () => 'expired',
          })}
        />,
      ),
    );
    await flushHealth(tree);

    expect(
      tree.root.findAllByProps({
        testID: `account-expired-${target.accountKey}`,
      }).length,
    ).toBeGreaterThan(0);
    expect(texts(tree).join('')).toContain('登录已失效');
  });

  it('探测有效时不加任何标注', async () => {
    const target = account();
    const tree = await settle(
      await render(
        <LoginScreen service={fakeService({ accounts: [target] })} />,
      ),
    );
    await flushHealth(tree);

    expect(
      tree.root.findAllByProps({
        testID: `account-expired-${target.accountKey}`,
      }),
    ).toHaveLength(0);
    expect(texts(tree).join('')).not.toContain('登录已失效');
  });

  it('网络不可达不误标成失效', async () => {
    const target = account();
    const tree = await settle(
      await render(
        <LoginScreen
          service={fakeService({
            accounts: [target],
            probeAccount: async () => 'unreachable',
          })}
        />,
      ),
    );
    await flushHealth(tree);

    // 探不到既不能证明有效也不能证明失效，标注会把用户吓去重新登录
    expect(
      tree.root.findAllByProps({
        testID: `account-expired-${target.accountKey}`,
      }),
    ).toHaveLength(0);
  });

  it('已退出的账号优先显示「已退出」，不重复显示失效', async () => {
    const target = account({ loggedIn: false });
    const tree = await settle(
      await render(
        <LoginScreen
          service={fakeService({
            accounts: [target],
            probeAccount: async () => 'expired',
          })}
        />,
      ),
    );
    await flushHealth(tree);

    const all = texts(tree).join('');
    expect(all).toContain('已退出');
    expect(all).not.toContain('登录已失效');
  });

  it('每个账号各探一次', async () => {
    const probe = jest.fn(async () => 'ok' as const);
    await settle(
      await render(
        <LoginScreen
          service={fakeService({
            accounts: [
              account({ accountKey: 'a' }),
              account({ accountKey: 'b', serverUrl: 'https://b.com' }),
            ],
            probeAccount: probe,
          })}
        />,
      ),
    );
    await flushHealth({} as ReactTestRenderer.ReactTestRenderer);

    expect(probe).toHaveBeenCalledTimes(2);
    expect(probe).toHaveBeenCalledWith('a');
    expect(probe).toHaveBeenCalledWith('b');
  });
});
