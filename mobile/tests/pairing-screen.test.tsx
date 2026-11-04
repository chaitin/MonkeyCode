import React from 'react';
import Renderer, { act } from 'react-test-renderer';
import { PairingScreen } from '../src/screens/PairingScreen';
import { joinPairing, pollPairingToken } from '../src/api/pairing';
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
jest.mock('../src/lib/endpoint-id', () => ({
  loadOrCreateMachineId: async () => 'machine',
}));
const join = joinPairing as jest.Mock;
const poll = pollPairingToken as jest.Mock;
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
async function mount(onSignedIn = jest.fn(), onCancel = jest.fn()) {
  await act(async () => {
    tree = Renderer.create(
      <PairingScreen
        payload={payload}
        onSignedIn={onSignedIn}
        onCancel={onCancel}
        service={service}
      />,
    );
  });
  return { onSignedIn, onCancel };
}
async function advance(ms: number) {
  await act(async () => {
    jest.advanceTimersByTime(ms);
  });
}
beforeEach(() => {
  jest.useFakeTimers();
  join
    .mockReset()
    .mockResolvedValue({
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
