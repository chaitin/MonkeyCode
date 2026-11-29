import React from 'react';
import { NativeModules, PermissionsAndroid, Platform } from 'react-native';
import { ScanGuideSheet } from '../src/components/ScanLoginButton';
import Renderer, { act } from 'react-test-renderer';
import { IntroScreen } from '../src/screens/IntroScreen';
import { LoginScreen } from '../src/screens/LoginScreen';
import { ServerSheet } from '../src/components/ServerSheet';
import {
  closeSheet,
  resetSheetsForTests,
  useSheetRequest,
} from '../src/store/sheets';
function SheetTestHost({ children }: { children: React.ReactNode }) {
  const request = useSheetRequest();
  return (
    <>
      {children}
      {request?.kind === 'scan-guide' ? (
        <ScanGuideSheet onStart={request.onStart} onClose={closeSheet} />
      ) : null}
      {request?.kind === 'server' ? (
        <ServerSheet
          serverUrl={request.serverUrl}
          onClose={closeSheet}
          onSubmit={request.onSubmit}
        />
      ) : null}
    </>
  );
}

import type { AuthService } from '../src/services';

jest.mock(
  'react-native-safe-area-context',
  () => require('react-native-safe-area-context/jest/mock').default,
);
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest'),
);
const ID = '00000000-0000-4000-8000-00000000000a';
const LINK = `monkeyai-mobile://pair/scan?v=1&server=https%3A%2F%2Fwork.test&id=${ID}&secret=${'s'.repeat(
  43,
)}`;
const scan = jest.fn();
const signIn = jest.fn();
const baseService = {
  listAccounts: async () => [],
  lastServerUrl: async () => null,
  probeAccount: async () => 'ok',
  signIn,
} as unknown as AuthService;
const account = {
  accountKey: 'https://work.test#u',
  serverUrl: 'https://work.test',
  userId: 'u',
  userName: 'User',
  lastUsedAt: 1,
  loggedIn: true,
  isCurrent: true,
};
let tree: Renderer.ReactTestRenderer;
const button = (id: string) =>
  tree.root.find(
    n => n.props.testID === id && typeof n.props.onPress === 'function',
  );
async function mount(element: React.ReactElement) {
  await act(async () => {
    tree = Renderer.create(<SheetTestHost>{element}</SheetTestHost>);
  });
}
beforeEach(() => {
  resetSheetsForTests();
  scan.mockReset();
  signIn.mockReset();
  NativeModules.MonkeyQrScanner = { scan };
});

async function startFromGuide(id = 'intro-scan-login') {
  const before = scan.mock.calls.length;
  await act(async () => button(id).props.onPress());
  expect(scan).toHaveBeenCalledTimes(before);
  await act(async () => button('scan-guide-start').props.onPress());
  await act(async () => {
    await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
  });
}
afterEach(async () => {
  if (tree) await act(async () => tree.unmount());
  delete NativeModules.MonkeyQrScanner;
});

it.each(['intro', 'empty', 'accounts', 'signedout'] as const)(
  '%s defaults to scan and delivers the validated payload without browser login',
  async kind => {
    const onPairing = jest.fn();
    const service = {
      ...baseService,
      listAccounts: async () =>
        kind === 'accounts' || kind === 'signedout'
          ? [{ ...account, loggedIn: kind === 'accounts' }]
          : [],
    };
    await mount(
      kind === 'intro' ? (
        <IntroScreen
          onSignedIn={jest.fn()}
          service={service}
          onPairing={onPairing}
        />
      ) : (
        <LoginScreen
          managing={kind === 'accounts'}
          onBack={jest.fn()}
          service={service}
          onPairing={onPairing}
        />
      ),
    );
    const id =
      kind === 'intro'
        ? 'intro-scan-login'
        : kind === 'accounts' || kind === 'signedout'
        ? 'login-server-display'
        : 'intro-scan-login';
    expect(button(id).props.delayLongPress).toBe(10_000);
    const content = JSON.stringify(tree.toJSON());
    expect(content).toContain('扫码登录');
    expect(content).not.toMatch(/长按|fallback|10 秒|10s|服务器地址|继续登录/);
    expect(
      tree.root.findAll(
        n =>
          n.props.testID === 'intro-server-input' ||
          n.props.testID === 'login-server-input',
      ),
    ).toHaveLength(0);
    scan.mockResolvedValue(LINK);
    await startFromGuide(id);
    expect(onPairing).toHaveBeenCalledTimes(1);
    expect(onPairing).toHaveBeenCalledWith({
      serverUrl: 'https://work.test',
      pairingId: ID,
      secret: 's'.repeat(43),
    });
    expect(signIn).not.toHaveBeenCalled();
  },
);

it.each(['intro', 'empty', 'accounts', 'signedout'] as const)(
  '%s long press opens the shared server sheet and release does not open camera',
  async kind => {
    const service = {
      ...baseService,
      listAccounts: async () =>
        kind === 'accounts' || kind === 'signedout'
          ? [{ ...account, loggedIn: kind === 'accounts' }]
          : [],
    };
    await mount(
      kind === 'intro' ? (
        <IntroScreen onSignedIn={jest.fn()} service={service} />
      ) : (
        <LoginScreen
          managing={kind === 'accounts'}
          onBack={jest.fn()}
          service={service}
        />
      ),
    );
    const id =
      kind === 'intro'
        ? 'intro-scan-login'
        : kind === 'accounts' || kind === 'signedout'
        ? 'login-server-display'
        : 'intro-scan-login';
    const entry = button(id);
    await act(async () => {
      entry.props.onLongPress();
      entry.props.onPress();
    });
    expect(scan).not.toHaveBeenCalled();
    expect(
      tree.root.findAll(n => n.props.testID === 'login-server-input').length,
    ).toBeGreaterThan(0);
    if (kind === 'accounts' || kind === 'signedout')
      expect(
        tree.root.findAllByProps({
          testID: `account-row-${account.accountKey}`,
        }).length,
      ).toBeGreaterThan(0);
    expect(
      tree.root.findAllByProps({ testID: 'add-server-sheet' }).length,
    ).toBeGreaterThan(0);
    expect(JSON.stringify(tree.toJSON())).not.toContain(
      '填你所在团队的服务器地址',
    );
    await act(async () => button('add-server-close').props.onPress());
    expect(
      tree.root.findAllByProps({ testID: 'login-server-input' }),
    ).toHaveLength(0);
    if (kind === 'intro' || kind === 'empty') {
      expect(tree.root.findAllByType(IntroScreen)).toHaveLength(1);
      expect(JSON.stringify(tree.toJSON())).toContain('危险操作，先问你一句');
    }
  },
);

it.each([null, undefined])('camera cancellation (%s) is quiet; a subsequent scan still reports invalid QR and denied permission', async cancelled => {
  const onPairing = jest.fn();
  await mount(
    <IntroScreen
      onSignedIn={jest.fn()}
      onPairing={onPairing}
      service={baseService}
    />,
  );
  scan
    .mockResolvedValueOnce(cancelled)
    .mockResolvedValueOnce('https://unrelated.test')
    .mockRejectedValueOnce(
      Object.assign(new Error('没有相机权限'), { code: 'camera_denied' }),
    );
  await startFromGuide();
  expect(
    tree.root.findAllByProps({ testID: 'intro-scan-login-error' }),
  ).toHaveLength(0);
  await startFromGuide();
  expect(JSON.stringify(tree.toJSON())).toContain('登录二维码');
  await startFromGuide();
  expect(JSON.stringify(tree.toJSON())).toContain('允许访问相机');
  expect(onPairing).not.toHaveBeenCalled();
  expect(
    tree.root.findAllByProps({ testID: 'intro-server-input' }),
  ).toHaveLength(0);
});

it('scanning the app download QR points to the second step instead of the generic login hint', async () => {  const onPairing = jest.fn();
  await mount(
    <IntroScreen
      onSignedIn={jest.fn()}
      onPairing={onPairing}
      service={baseService}
    />,
  );
  scan.mockResolvedValueOnce('https://work.baizhi.cloud/#clients');
  await startFromGuide();
  const shown = JSON.stringify(tree.toJSON());
  expect(shown).toContain('APP 下载二维码');
  expect(shown).toContain('我已安装好 APP');
  expect(onPairing).not.toHaveBeenCalled();
});

it('repeated taps do not launch concurrent scanners, and a late result after leaving is ignored', async () => {
  let resolve!: (v: string) => void;
  scan.mockImplementation(
    () =>
      new Promise<string>(done => {
        resolve = done;
      }),
  );
  const onPairing = jest.fn();
  await mount(<IntroScreen onSignedIn={jest.fn()} onPairing={onPairing} />);
  await act(async () => {
    button('intro-scan-login').props.onPress();
    button('intro-scan-login').props.onPress();
  });
  await startFromGuide();
  expect(scan).toHaveBeenCalledTimes(1);
  await act(async () => tree.unmount());
  await act(async () => {
    resolve(LINK);
  });
  expect(onPairing).not.toHaveBeenCalled();
});

it('Android 开始扫码改为让页面递增 autoScan，旧实例不再直接开相机', async () => {
  const originalOS = Platform.OS;
  Platform.OS = 'android' as typeof Platform.OS;
  try {
    const onRescan = jest.fn();
    await mount(
      <IntroScreen
        onSignedIn={jest.fn()}
        onPairing={jest.fn()}
        onRescan={onRescan}
        service={baseService}
      />,
    );
    await act(async () => button('intro-scan-login').props.onPress());
    await act(async () => button('scan-guide-start').props.onPress());
    await act(async () => {
      await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
    });
    // 弹层关闭会整页重建，旧实例里的 scan() 没人接收：改为交给 App 重挂载后扫。
    expect(onRescan).toHaveBeenCalledTimes(1);
    expect(scan).not.toHaveBeenCalled();
  } finally {
    Platform.OS = originalOS;
  }
});

it('Android 清空账号后的欢迎页把扫码交给重建后的页面，只打开一次相机', async () => {
  const originalOS = Platform.OS;
  Platform.OS = 'android';
  const permission = jest.spyOn(PermissionsAndroid, 'request')
    .mockResolvedValue(PermissionsAndroid.RESULTS.GRANTED);
  const onRescan = jest.fn();
  scan.mockResolvedValue(null);
  try {
    const page = (autoScan?: number) => (
      <LoginScreen key={autoScan ?? 0} service={baseService}
        onRescan={onRescan} autoScan={autoScan} />
    );
    await mount(page());
    await startFromGuide();
    expect(onRescan).toHaveBeenCalledTimes(1);
    expect(scan).not.toHaveBeenCalled();
    await act(async () => tree.update(<SheetTestHost>{page(1)}</SheetTestHost>));
    expect(scan).toHaveBeenCalledTimes(1);
  } finally {
    permission.mockRestore();
    Platform.OS = originalOS;
  }
});

it('页面带 autoScan 重新挂载时直接拉起扫码', async () => {
  await mount(
    <IntroScreen
      onSignedIn={jest.fn()}
      onPairing={jest.fn()}
      autoScan={1}
      service={baseService}
    />,
  );
  await act(async () => {
    await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
  });
  expect(scan).toHaveBeenCalledTimes(1);
});
