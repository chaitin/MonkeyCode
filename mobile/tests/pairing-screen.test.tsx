import React from 'react';
import Renderer, { act } from 'react-test-renderer';
import { PairingScreen } from '../src/screens/PairingScreen';
import { joinPairing, pollPairingToken } from '../src/api/pairing';
import { readBranding } from '../src/api/branding';
import { setTrustedServerOrigin } from '../src/lib/tls-trust';
import { OEM } from '../src/oem';
import { allowsLoginServer } from '../src/auth/login-server-policy';
import type { AuthService } from '../src/services';

jest.mock(
  'react-native-safe-area-context',
  () => require('react-native-safe-area-context/jest/mock').default,
);
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest'),
);
jest.mock('../src/api/pairing', () => ({
  joinPairing: jest.fn(),
  pollPairingToken: jest.fn(),
}));
jest.mock('../src/api/branding', () => ({
  readBranding: jest.fn(),
}));
jest.mock('../src/lib/endpoint-id', () => ({
  loadOrCreateMachineId: async () => 'machine',
}));
jest.mock('../src/lib/tls-trust', () => ({
  setTrustedServerOrigin: jest.fn(async () => undefined),
}));
jest.mock('../src/oem', () => ({ ...jest.requireActual('../src/oem'), OEM: { id: 'test', names: { 'en-US': 'Test', 'zh-CN': '测试' }, allowCustomUrl: false, serverUrl: null } }));
const join = joinPairing as jest.Mock;
const trust = setTrustedServerOrigin as jest.Mock;
const poll = pollPairingToken as jest.Mock;
const branding = readBranding as jest.Mock;
const payload = {
  serverUrl: 'https://work.test',
  pairingId: '00000000-0000-4000-8000-00000000000a',
  secret: 's'.repeat(43),
};
const session = {
  serverUrl: payload.serverUrl,
  userId: 'u',
  userName: 'User',
  accessToken: 'access',
  refreshToken: 'refresh',
  expiresAt: 999999,
  scopes: [],
  grantId: 'g',
};
const token = {
  accessToken: 'access',
  refreshToken: 'refresh',
  expiresIn: 3600,
  scopes: [],
  grantId: 'g',
};
const complete = jest.fn();
const service = { completePairingLogin: complete } as unknown as AuthService;
let tree: Renderer.ReactTestRenderer;
async function mount(
  onSignedIn = jest.fn(),
  onCancel = jest.fn(),
  onRescan = jest.fn(),
) {
  await act(async () => {
    tree = Renderer.create(
      <PairingScreen
        payload={payload}
        onSignedIn={onSignedIn}
        onCancel={onCancel}
        onRescan={onRescan}
        service={service}
      />,
    );
  });
  return { onSignedIn, onCancel, onRescan };
}
async function advance(ms: number) {
  await act(async () => {
    jest.advanceTimersByTime(ms);
  });
}
beforeEach(() => {
  jest.useFakeTimers();
  branding.mockReset().mockResolvedValue({ workspaceName: '长亭科技' });
  join.mockReset().mockResolvedValue({
    userCode: 'ABCD-EFGH',
    deviceCode: 'd'.repeat(43),
    interval: 5,
    expiresIn: 60,
  });
  poll.mockReset().mockResolvedValue({ kind: 'pending' });
  complete.mockReset().mockResolvedValue(session);
});
afterEach(async () => {
  if (tree) await act(async () => tree.unmount());
  jest.useRealTimers();
});
it('固定服务器：其他部署的码在信任登记与网络请求之前被拒绝', async () => {
  const previous = { allowCustomUrl: OEM?.allowCustomUrl, serverUrl: OEM?.serverUrl };
  Object.assign(OEM!, { allowCustomUrl: true, serverUrl: 'https://work.test/org/' });
  try {
    expect(allowsLoginServer('https://WORK.test:443/org')).toBe(true);
    for (const other of ['http://work.test/org', 'https://work.test:444/org', 'https://work.test/org2', 'https://work.test.example/org']) expect(allowsLoginServer(other)).toBe(false);
    await mount();
    expect(JSON.stringify(tree.toJSON())).toContain('此二维码来自其他服务器');
    expect(trust).not.toHaveBeenCalled();
    expect(branding).not.toHaveBeenCalled();
    expect(join).not.toHaveBeenCalled();
  } finally { Object.assign(OEM!, previous); }
});
it('fetches the scanned server team name and shows the destination before the code', async () => {
  await mount();
  /*
    登记改由 setTrustedServerOrigin 负责（见 PairingScreen 的 run 开头），
    readBranding 不再自己登记：它在登记完成后才发，只是取团队名显示。
  */
  expect(branding).toHaveBeenCalledWith(payload.serverUrl);
  const rendered = JSON.stringify(tree.toJSON());
  expect(rendered).toContain('扫码成功，即将登录到：');
  expect(rendered).toContain('长亭科技');
  expect(rendered).toContain(payload.serverUrl);
  expect(rendered).toContain(
    '请在电脑端输入下面的配对码，完成后手机即可自动登录。',
  );
  expect(rendered.indexOf('长亭科技')).toBeLessThan(
    rendered.indexOf('ABCD-EFGH'),
  );
  expect(rendered.indexOf(payload.serverUrl)).toBeLessThan(
    rendered.indexOf('ABCD-EFGH'),
  );
  const expiryNode =
    tree.root
      .findAll(
        node =>
          node.props.testID === 'pairing-expiry' &&
          typeof node.type === 'string',
      )[0];
  // 文案现在是一个带占位符的整句，不再拆成数组。
  const expiry = () => {
    const children = expiryNode.props.children;
    return Array.isArray(children) ? children.join('') : String(children);
  };
  expect(expiry()).toBe('验证码 60 秒内有效');
  await advance(1000);
  expect(expiry()).toBe('验证码 59 秒内有效');
});
it('does not delay the pairing code when the team name is still loading', async () => {
  let resolve!: (value: { workspaceName: string; productName: string }) => void;
  branding.mockImplementation(
    () =>
      new Promise(done => {
        resolve = done;
      }),
  );
  await mount();
  expect(JSON.stringify(tree.toJSON())).toContain('ABCD-EFGH');
  expect(
    tree.root.findAllByProps({ testID: 'pairing-team-name' }),
  ).toHaveLength(0);
  await act(async () =>
    resolve({ workspaceName: '另一个团队', productName: 'MonkeyAI' }),
  );
  expect(JSON.stringify(tree.toJSON())).toContain('另一个团队');
});
it('still pairs when branding fails, without inventing a team name', async () => {
  branding.mockRejectedValue(new Error('offline'));
  const { onSignedIn } = await mount();
  expect(
    tree.root.findAllByProps({ testID: 'pairing-team-name' }),
  ).toHaveLength(0);
  expect(JSON.stringify(tree.toJSON())).toContain(payload.serverUrl);
  poll.mockResolvedValueOnce({ kind: 'token', token });
  await advance(5000);
  expect(onSignedIn).toHaveBeenCalledWith(session);
});
it('ignores the previous server team name after switching pairing destinations', async () => {
  let resolveOld!: (value: {
    workspaceName: string;
    productName: string;
  }) => void;
  branding.mockImplementationOnce(
    () =>
      new Promise(done => {
        resolveOld = done;
      }),
  );
  await mount();
  branding.mockResolvedValueOnce({ workspaceName: '新团队' });
  await act(async () =>
    tree.update(
      <PairingScreen
        payload={{ ...payload, serverUrl: 'https://other.test' }}
        onSignedIn={jest.fn()}
        onCancel={jest.fn()}
        service={service}
      />,
    ),
  );
  await act(async () =>
    resolveOld({ workspaceName: '旧团队', productName: 'MonkeyAI' }),
  );
  const rendered = JSON.stringify(tree.toJSON());
  expect(rendered).toContain('新团队');
  expect(rendered).not.toContain('旧团队');
  expect(rendered).toContain('https://other.test');
});
it('uses PKCE, honors pending and slow_down, and only announces sign-in after secure completion', async () => {
  const { onSignedIn } = await mount();
  expect(JSON.stringify(tree.toJSON())).toContain('ABCD-EFGH');
  expect(join).toHaveBeenCalledWith(
    expect.objectContaining({
      secret: payload.secret,
      challenge: expect.any(String),
      device: expect.objectContaining({
        machineId: 'machine',
        platform: 'ios',
      }),
    }),
  );
  await advance(5000);
  expect(poll).toHaveBeenCalledTimes(1);
  expect(complete).not.toHaveBeenCalled();
  poll.mockResolvedValueOnce({ kind: 'slow_down' });
  await advance(5000);
  await advance(9999);
  expect(poll).toHaveBeenCalledTimes(2);
  poll.mockResolvedValueOnce({ kind: 'token', token });
  await advance(1);
  expect(complete).toHaveBeenCalledWith(
    expect.objectContaining({
      ...token,
      serverUrl: payload.serverUrl,
      signal: expect.anything(),
    }),
  );
  expect(onSignedIn).toHaveBeenCalledWith(session);
  await advance(60_000);
  expect(onSignedIn).toHaveBeenCalledTimes(1);
});
it('cancelling while a request is in flight aborts it and ignores its late token', async () => {
  let resolve!: (v: unknown) => void;
  poll.mockImplementation(
    () =>
      new Promise(done => {
        resolve = done;
      }),
  );
  const { onSignedIn, onCancel } = await mount();
  await advance(5000);
  const signal = poll.mock.calls[0][0].signal as AbortSignal;
  await act(async () => {
    tree.root
      .find(
        n =>
          n.props.testID === 'pairing-cancel' &&
          typeof n.props.onPress === 'function',
      )
      .props.onPress();
  });
  expect(onCancel).toHaveBeenCalledTimes(1);
  expect(signal.aborted).toBe(true);
  await act(async () => {
    resolve({ kind: 'token', token });
  });
  expect(complete).not.toHaveBeenCalled();
  expect(onSignedIn).not.toHaveBeenCalled();
});
it.each(['denied', 'expired', 'error'])(
  'terminal %s stops polling and never saves a session',
  async kind => {
    poll.mockResolvedValue({ kind });
    const { onSignedIn } = await mount();
    await advance(5000);
    await advance(120_000);
    expect(poll).toHaveBeenCalledTimes(1);
    expect(complete).not.toHaveBeenCalled();
    expect(onSignedIn).not.toHaveBeenCalled();
    // 失败态保留「重新扫码」：回到上一页并重新拉起相机，而不是留在原地。
    expect(JSON.stringify(tree.toJSON())).toContain('重新扫码');
  },
);
it('expiry stops polling even when the server keeps responding pending', async () => {
  const { onSignedIn } = await mount();
  for (let i = 0; i < 12; i++) await advance(5000);
  const count = poll.mock.calls.length;
  expect(JSON.stringify(tree.toJSON())).toContain('配对已过期');
  await advance(30_000);
  expect(poll).toHaveBeenCalledTimes(count);
  expect(onSignedIn).not.toHaveBeenCalled();
});
it('a normal parent rerender preserves the pairing and cancellation state', async () => {
  await mount();
  await act(async () => {
    tree.update(
      <PairingScreen
        payload={{ ...payload }}
        onSignedIn={jest.fn()}
        onCancel={jest.fn()}
        service={service}
      />,
    );
  });
  expect(join).toHaveBeenCalledTimes(1);
  await advance(5000);
  expect(poll).toHaveBeenCalledTimes(1);
});
it('shows only the reason when the pairing code cannot be fetched', async () => {
  join.mockRejectedValue(
    Object.assign(new Error('conflict'), { code: 'pairing_already_joined' }),
  );
  await mount();
  const rendered = JSON.stringify(tree.toJSON());
  expect(rendered).toContain('该二维码已被使用，请在桌面端重新扫码进行登录。');
  // 取码阶段就失败时不再顶一行标题，只留原因。
  expect(rendered).not.toContain('未能完成登录');
});
it('keeps the failure title when the pairing fails after the code is shown', async () => {
  poll.mockResolvedValue({ kind: 'denied' });
  await mount();
  await advance(5000);
  const rendered = JSON.stringify(tree.toJSON());
  expect(rendered).toContain('未能完成登录');
  expect(rendered).toContain('电脑端已拒绝这次配对，请重新扫码。');
});
it('the rescan button returns to the scanner instead of only leaving the page', async () => {
  const { onSignedIn, onCancel, onRescan } = await mount(
    jest.fn(),
    jest.fn(),
    jest.fn(),
  );
  await advance(5000);
  poll.mockResolvedValue({ kind: 'expired' });
  await advance(5000);
  expect(JSON.stringify(tree.toJSON())).toContain('重新扫码');
  const button = tree.root.find(
    n =>
      n.props.testID === 'pairing-cancel' &&
      typeof n.props.onPress === 'function',
  );
  await act(async () => button.props.onPress());
  expect(onRescan).toHaveBeenCalledTimes(1);
  // 重新扫码不等于退出：返回原页面的回调不该被调用。
  expect(onCancel).not.toHaveBeenCalled();
  expect(onSignedIn).not.toHaveBeenCalled();
});
it('the footer button still cancels while the pairing is running', async () => {
  const { onCancel, onRescan } = await mount();
  expect(JSON.stringify(tree.toJSON())).toContain('取消配对');
  const button = tree.root.find(
    n =>
      n.props.testID === 'pairing-cancel' &&
      typeof n.props.onPress === 'function',
  );
  await act(async () => button.props.onPress());
  expect(onCancel).toHaveBeenCalledTimes(1);
  expect(onRescan).not.toHaveBeenCalled();
});

/*
  登记必须在 joinPairing 之前完成。

  setTrustedServerOrigin 要跨线程调原生模块。如果它和 joinPairing 并行发出，
  配对请求会抢在登记之前到达服务器，走系统默认校验——自签证书的服务器直接
  失败。鸿蒙上 115 连不上就是这个原因：日志里连 addOrigin 都来不及打。
*/
it('先登记受信来源再提交配对', async () => {
  await mount();

  expect(trust).toHaveBeenCalledWith(payload.serverUrl);
  const registeredAt = trust.mock.invocationCallOrder[0];
  const joinedAt = join.mock.invocationCallOrder[0];
  expect(registeredAt).toBeLessThan(joinedAt);
});
