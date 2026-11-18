/**
 * [INPUT]: 依赖 LoginScreen 与 mock 的品牌探针。
 * [OUTPUT]: 覆盖「先确认服务器、再开浏览器」这条顺序，以及四类失败文案与团队名称展示。
 * [POS]: T19 的行为回归；顺序写反会让用户白走一趟浏览器才发现地址填错。
 */

jest.mock(
  'react-native-safe-area-context',
  () => require('react-native-safe-area-context/jest/mock').default,
);
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest'),
);

const mockReadBranding = jest.fn();
jest.mock('../src/api/branding', () => ({
  ...jest.requireActual('../src/api/branding'),
  readBranding: (...args: unknown[]) => mockReadBranding(...args),
}));

import { ServerSheetHost } from './helpers/ServerSheetHost';
import { resetSheetsForTests } from '../src/store/sheets';
beforeEach(resetSheetsForTests);
import React from 'react';
import ReactTestRenderer from 'react-test-renderer';

import { BrandingError } from '../src/api/branding';
import { LoginScreen, brandingMessage } from '../src/screens/LoginScreen';
import type { AuthService } from '../src/services';
import type { AuthSession } from '../src/types';

const SESSION: AuthSession = {
  serverUrl: 'https://work.chaitin.net',
  userId: 'u1',
  userName: 'fn ln',
  accessToken: 'a',
  refreshToken: 'r',
  expiresAt: 0,
  grantId: 'g',
  scopes: [],
};

function fakeService(signIn: jest.Mock): AuthService {
  return {
    signIn: signIn as unknown as AuthService['signIn'],
    handleCallback: async () => false,
    accessToken: async () => 'a',
    current: () => null,
    listAccounts: async () => [],
    lastServerUrl: async () => null,
    removeAccount: async () => undefined,
    probeAccount: async () => 'ok',
    switchTo: async () => null,
    signOut: async () => undefined,
    onChange: () => () => undefined,
  } as unknown as AuthService;
}

async function mount(
  service: AuthService,
): Promise<ReactTestRenderer.ReactTestRenderer> {
  let tree: ReactTestRenderer.ReactTestRenderer;
  await ReactTestRenderer.act(async () => {
    tree = ReactTestRenderer.create(
      <ServerSheetHost>
        <LoginScreen service={service} />
      </ServerSheetHost>,
    );
    await Promise.resolve();
    await Promise.resolve();
  });
  await ReactTestRenderer.act(async () => {
    tree!.root
      .find(
        node =>
          ['login-scan-login', 'intro-scan-login'].includes(
            node.props.testID,
          ) && typeof node.props.onLongPress === 'function',
      )
      .props.onLongPress();
  });
  return tree!;
}

function texts(tree: ReactTestRenderer.ReactTestRenderer): string[] {
  const out: string[] = [];
  for (const node of tree.root.findAllByType('Text' as never)) {
    const children = node.props.children;
    if (typeof children === 'string') out.push(children);
  }
  return out;
}

async function typeAndSubmit(
  tree: ReactTestRenderer.ReactTestRenderer,
  url: string,
): Promise<void> {
  const input = tree.root.find(
    node =>
      node.props.testID === 'login-server-input' &&
      typeof node.type === 'string',
  );
  await ReactTestRenderer.act(async () => {
    input.props.onChangeText(url);
  });
  const button = tree.root.find(
    node =>
      node.props.testID === 'login-submit' &&
      typeof node.props.onPress === 'function',
  );
  await ReactTestRenderer.act(async () => {
    button.props.onPress();
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
}

beforeEach(() => {
  mockReadBranding.mockReset();
  mockReadBranding.mockResolvedValue({
    workspaceName: '研发部',
    productName: '百智办公',
  });
});

describe('brandingMessage', () => {
  it('四类失败各给一句可照做的说明', () => {
    expect(brandingMessage(new BrandingError('invalid'))).toContain(
      '格式不合法',
    );
    expect(brandingMessage(new BrandingError('unreachable'))).toContain(
      '连不上',
    );
    expect(brandingMessage(new BrandingError('notBranded'))).toContain(
      '不是 MonkeyAI',
    );
    expect(brandingMessage(new BrandingError('badResponse'))).toContain(
      '响应不完整',
    );
  });
});

describe('登录前先确认服务器（T19）', () => {
  it('探针通过后才调 signIn', async () => {
    const signIn = jest.fn(async () => SESSION);
    const tree = await mount(fakeService(signIn));

    await typeAndSubmit(tree, 'https://work.chaitin.net');

    expect(mockReadBranding).toHaveBeenCalledWith('https://work.chaitin.net', {
      trust: true,
    });
    expect(signIn).toHaveBeenCalled();
    /*
      团队名称不再显示在表单里：它现在出现在授权弹层的标题
      （「登录到 研发部」），见 tests/web-auth.test.tsx。
      表单下方留一行团队名反而会和按钮抢注意力。
    */
    expect(texts(tree).join('')).not.toContain('研发部');
  });

  /*
    这条是核心：地址不对时必须**在打开浏览器之前**就停下来。
    放行的话用户要走完一趟授权才发现进错了系统。
  */
  it('探针失败时不发起登录，并给出原因', async () => {
    mockReadBranding.mockRejectedValue(new BrandingError('notBranded'));
    const signIn = jest.fn(async () => SESSION);
    const tree = await mount(fakeService(signIn));

    await typeAndSubmit(tree, 'https://wrong.example.com');

    expect(signIn).not.toHaveBeenCalled();
    expect(texts(tree).join('')).toContain('不是 MonkeyAI');
  });

  it('连不上时也不发起登录', async () => {
    mockReadBranding.mockRejectedValue(new BrandingError('unreachable'));
    const signIn = jest.fn(async () => SESSION);
    const tree = await mount(fakeService(signIn));

    await typeAndSubmit(tree, 'https://10.0.0.1');

    expect(signIn).not.toHaveBeenCalled();
    expect(texts(tree).join('')).toContain('连不上');
  });

  it('探针返回空团队名时不显示那一行，但登录照常', async () => {
    mockReadBranding.mockResolvedValue({
      workspaceName: '',
      productName: 'MonkeyAI',
    });
    const signIn = jest.fn(async () => SESSION);
    const tree = await mount(fakeService(signIn));

    await typeAndSubmit(tree, 'https://work.chaitin.net');
    expect(signIn).toHaveBeenCalled();
  });
});
