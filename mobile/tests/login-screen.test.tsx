/**
 * [INPUT]: 依赖 react-test-renderer 与 src/screens/LoginScreen。
 * [OUTPUT]: 验证登录页在四种状态下的渲染与错误文案映射。
 * [POS]: 登录页回归；重点是「失败时能看到原因」而不是白屏。
 * [PROTOCOL]: 页面规格见 docs/IMPLEMENTATION-PLAN.md 第 13.3 节。
 */

// 登录页用 useSafeAreaInsets 自己排版；测试里没有 SafeAreaProvider，
// 用官方 mock 提供 0 inset 的默认值。
jest.mock(
  'react-native-safe-area-context',
  () => require('react-native-safe-area-context/jest/mock').default,
);

import { ServerSheetHost } from './helpers/ServerSheetHost';
import { resetSheetsForTests } from '../src/store/sheets';
beforeEach(resetSheetsForTests);
import React from 'react';
import ReactTestRenderer from 'react-test-renderer';

/*
  登录前会先探一次团队信息（GET /api/auth/v1/branding）。
  这一组关注页面渲染与错误文案，探针默认放行。
*/
jest.mock('../src/api/branding', () => ({
  ...jest.requireActual('../src/api/branding'),
  readBranding: jest.fn(async () => ({
    workspaceName: '测试团队',
    productName: 'MonkeyAI',
  })),
}));

import { AuthError, AuthErrorCode } from '../src/auth/session';
import { LoginScreen } from '../src/screens/LoginScreen';
import type { AccountSummary, AuthService } from '../src/services';
import type { AuthSession } from '../src/types';

jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest'),
);

const SESSION: AuthSession = {
  serverUrl: 'http://115.159.57.250',
  userId: 'u1',
  userName: 'fn ln',
  accessToken: 'a',
  refreshToken: 'r',
  expiresAt: 0,
  grantId: 'g',
  scopes: [],
};

interface FakeOverrides {
  accounts?: AccountSummary[];
  switchTo?: (key: string) => Promise<AuthSession | null>;
  removeAccount?: (key: string) => Promise<void>;
  lastServerUrl?: () => Promise<string | null>;
  probeAccount?: (key: string) => Promise<'ok' | 'expired' | 'unreachable'>;
}

function fakeService(
  signIn: () => Promise<AuthSession>,
  overrides: FakeOverrides = {},
): AuthService {
  return {
    signIn,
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

async function render(
  service: AuthService,
  onSignedIn?: (session: AuthSession) => void,
): Promise<ReactTestRenderer.ReactTestRenderer> {
  let tree: ReactTestRenderer.ReactTestRenderer | null = null;
  await ReactTestRenderer.act(async () => {
    tree = ReactTestRenderer.create(
      <ServerSheetHost>
        <LoginScreen service={service} onSignedIn={onSignedIn} />
      </ServerSheetHost>,
    );
  });
  const result = tree as unknown as ReactTestRenderer.ReactTestRenderer;
  const entry = result.root.findAll(
    node =>
      ['login-scan-login', 'intro-scan-login'].includes(node.props.testID) &&
      typeof node.props.onLongPress === 'function',
  )[0];
  if (entry)
    await ReactTestRenderer.act(async () => {
      entry.props.onLongPress();
    });
  return result;
}

/**
 * 填地址并按下登录按钮。
 *
 * 地址框不再预填默认服务器（T30），空地址时按钮是禁用的，
 * 所以这里必须先写一个地址，再点继续登录。
 */
async function pressLogin(
  tree: ReactTestRenderer.ReactTestRenderer,
  address = 'relay.example.com',
): Promise<void> {
  const input = tree.root.find(
    node =>
      node.props.testID === 'login-server-input' &&
      typeof node.props.onChangeText === 'function',
  );
  await ReactTestRenderer.act(async () => {
    input.props.onChangeText(address);
  });
  const button = tree.root.find(
    node =>
      node.props.testID === 'login-submit' &&
      typeof node.props.onPress === 'function',
  );
  await ReactTestRenderer.act(async () => {
    await button.props.onPress();
  });
}

describe('LoginScreen', () => {
  it('无账号时复用欢迎页，长按在共用 sheet 输入空地址', async () => {
    const tree = await render(fakeService(async () => SESSION));
    const all = texts(tree);

    // 中文模式下欢迎页字标用中文名。
    expect(all).toContain('百智办公');
    expect(all).toContain('添加服务器');
    expect(all.join('')).toContain('继续登录');
    // 服务器地址在输入框的 value 上，且不再预填任何默认服务器（T30）
    const input = tree.root.find(
      node =>
        node.props.testID === 'login-server-input' &&
        typeof node.props.onChangeText === 'function',
    );
    expect(String(input.props.value)).toBe('');
  });

  it('登录成功后回调 onSignedIn，不显示错误', async () => {
    const seen: AuthSession[] = [];
    const tree = await render(
      fakeService(async () => SESSION),
      s => seen.push(s),
    );

    await pressLogin(tree);
    expect(seen).toEqual([SESSION]);
    expect(texts(tree).join('')).not.toContain('登录失败');
  });

  it('等待浏览器授权时显示 AuthWaitCard、host 与凭据声明', async () => {
    let resolveSignIn!: (session: AuthSession) => void;
    const pending = new Promise<AuthSession>(resolve => {
      resolveSignIn = resolve;
    });
    const tree = await render(fakeService(() => pending));

    const input = tree.root.find(
      node =>
        node.props.testID === 'login-server-input' &&
        typeof node.props.onChangeText === 'function',
    );
    await ReactTestRenderer.act(async () => {
      input.props.onChangeText('115.159.57.250');
    });
    const button = tree.root.find(
      node =>
        node.props.testID === 'login-submit' &&
        typeof node.props.onPress === 'function',
    );
    let request: Promise<void> | undefined;
    await ReactTestRenderer.act(async () => {
      request = button.props.onPress();
      await Promise.resolve();
    });

    expect(
      tree.root.findAllByProps({ testID: 'auth-wait-card' }).length,
    ).toBeGreaterThan(0);
    const all = texts(tree).join('|');
    expect(all).toContain('登录服务器');
    // 等待卡片显示用户刚填的地址（输入框不再预填，T30）
    expect(all).toContain('115.159.57.250');
    expect(all).toContain('已在系统浏览器打开');
    expect(all).toContain('凭据不会保存在本机');
    expect(
      tree.root.findAllByProps({ testID: 'auth-wait-cancel' }).length,
    ).toBeGreaterThan(0);

    // 取消收起等待卡片，留在引导页；地址仍可通过长按打开 sheet
    const cancel = tree.root.find(
      node =>
        node.props.testID === 'auth-wait-cancel' &&
        typeof node.props.onPress === 'function',
    );
    await ReactTestRenderer.act(async () => {
      cancel.props.onPress();
    });
    expect(
      tree.root.findAllByProps({ testID: 'login-server-input' }),
    ).toHaveLength(0);
    expect(texts(tree).join('|')).toContain('百智办公');

    await ReactTestRenderer.act(async () => {
      resolveSignIn(SESSION);
      await request;
    });
  });

  it('state 不符时显示对应的中文原因与重试', async () => {
    const tree = await render(
      fakeService(async () => {
        throw new AuthError(AuthErrorCode.stateMismatch);
      }),
    );

    await pressLogin(tree);
    const all = texts(tree).join('|');
    expect(all).toContain('state');
    // 失败后按钮保持「登录」，错误原因在下方说明里 —— 文案本身已经带了
    // 「请重新登录」，再把按钮改成「重试」是重复信息。
    expect(all).toContain('请重新登录');
    expect(
      tree.root.findAllByProps({ testID: 'intro-error' }).length,
    ).toBeGreaterThan(0);
  });

  it('网络错误映射成可读文案，而不是错误码', async () => {
    const tree = await render(
      fakeService(async () => {
        throw Object.assign(new Error('x'), { code: 'network_error' });
      }),
    );

    await pressLogin(tree);
    const all = texts(tree).join('|');
    expect(all).toContain('网络不可用');
    expect(all).not.toContain('network_error');
  });

  it('密钥库不可用（鸿蒙）时明确提出提示', async () => {
    const tree = await render(
      fakeService(async () => {
        throw new AuthError(AuthErrorCode.secureStore);
      }),
    );

    await pressLogin(tree);
    expect(texts(tree).join('|')).toContain('密钥库');
  });
});
