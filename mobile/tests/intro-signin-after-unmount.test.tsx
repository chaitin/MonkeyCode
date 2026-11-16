/**
 * [INPUT]: IntroScreen 与 mock 的登录编排（beginServerLogin）。
 * [OUTPUT]: 本屏在登录完成前被卸载时，仍要向内层回调 onSignedIn。
 * [POS]: 「欢迎页地址登录成功后停在欢迎页」的回归；根因是登录瞬间会话变更
 *        会替换 RouteNavigator 的 key，整棵原生栈重建并把本屏卸载。
 * [PROTOCOL]: 与 PairingScreen 一致——回调经 ref 取，不因卸载而跳过。
 */
jest.mock(
  'react-native-safe-area-context',
  () => require('react-native-safe-area-context/jest/mock').default,
);
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest'),
);

import React from 'react';
import ReactTestRenderer from 'react-test-renderer';

import { ServerSheetHost } from './helpers/ServerSheetHost';
import { resetSheetsForTests } from '../src/store/sheets';

const SESSION = {
  serverUrl: 'https://relay.example.com',
  userId: 'u1',
  userName: 'fn ln',
  accessToken: 'a',
  refreshToken: 'r',
  expiresAt: 0,
  grantId: 'g',
  scopes: [] as string[],
};

/** beginServerLogin 的三个入参；测试只关心怎么放行，签名对齐即可。 */
type BeginLoginArgs = [
  unknown,
  string,
  { onProbing(): void; onWaiting(): void; onError(message: string): void },
];

/** 登录挂起，等测试主动放行；用它把「卸载」精确插在成功之前。 */
let settle: (session: typeof SESSION | null) => void = () => undefined;
const mockBeginLogin = jest.fn(
  (..._args: BeginLoginArgs) =>
    new Promise<typeof SESSION | null>(resolve => {
      settle = resolve;
    }),
);
jest.mock('../src/auth/login-flow', () => ({
  ...jest.requireActual('../src/auth/login-flow'),
  beginServerLogin: (...args: BeginLoginArgs) => mockBeginLogin(...args),
}));

const { IntroScreen } = require('../src/screens/IntroScreen');

beforeEach(() => {
  resetSheetsForTests();
  mockBeginLogin.mockClear();
});

async function openServerSheet() {
  let tree!: ReactTestRenderer.ReactTestRenderer;
  const onSignedIn = jest.fn();
  await ReactTestRenderer.act(async () => {
    tree = ReactTestRenderer.create(
      <ServerSheetHost>
        <IntroScreen onSignedIn={onSignedIn} service={{} as never} />
      </ServerSheetHost>,
    );
  });
  await ReactTestRenderer.act(async () => {
    tree.root
      .find(
        n =>
          n.props.testID === 'intro-scan-login' &&
          typeof n.props.onLongPress === 'function',
      )
      .props.onLongPress();
  });
  await ReactTestRenderer.act(async () => {
    tree.root
      .find(
        n =>
          n.props.testID === 'login-server-input' &&
          typeof n.props.onChangeText === 'function',
      )
      .props.onChangeText('relay.example.com');
  });
  await ReactTestRenderer.act(async () => {
    tree.root
      .find(
        n =>
          n.props.testID === 'login-submit' &&
          typeof n.props.onPress === 'function',
      )
      .props.onPress();
    await Promise.resolve();
  });
  return { tree, onSignedIn };
}

describe('欢迎页登录与本屏卸载', () => {
  it('登录完成前本屏被卸载，仍然回调 onSignedIn', async () => {
    const { tree, onSignedIn } = await openServerSheet();
    expect(mockBeginLogin).toHaveBeenCalled();

    // 模拟会话切换导致原生栈重建、本屏卸载
    await ReactTestRenderer.act(async () => tree.unmount());

    await ReactTestRenderer.act(async () => {
      settle(SESSION);
      await new Promise(resolve => setTimeout(resolve, 20));
    });

    expect(onSignedIn).toHaveBeenCalledWith(SESSION);
  });

  it('用户取消（返回 null）时不回调，避免误进主页', async () => {
    const { tree, onSignedIn } = await openServerSheet();

    await ReactTestRenderer.act(async () => {
      settle(null);
      await new Promise(resolve => setTimeout(resolve, 20));
    });

    expect(onSignedIn).not.toHaveBeenCalled();
    await ReactTestRenderer.act(async () => tree.unmount());
  });
});
