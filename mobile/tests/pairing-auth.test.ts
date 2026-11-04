import { createAuthService, AuthErrorCode } from '../src/auth/session';
import { fetchMe } from '../src/api/me';
import type { CredentialStore } from '../src/services';
jest.mock('../src/api/me', () => ({ fetchMe: jest.fn() }));
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest'),
);
const me = fetchMe as jest.Mock;
const input = {
  serverUrl: 'https://work.test/',
  accessToken: 'a',
  refreshToken: 'r',
  expiresIn: 3600,
  grantId: 'g',
  scopes: ['session:read'],
};
const user = {
  id: 'u',
  name: 'User',
  email: 'user@work.test',
  avatarUrl: 'https://work.test/avatar',
};
function setup() {
  const store: CredentialStore = {
    available: jest.fn(async () => true),
    save: jest.fn(async () => undefined),
    load: jest.fn(async () => null),
    clear: jest.fn(async () => undefined),
  };
  const auth = createAuthService({ store, now: () => 1000 });
  const changed = jest.fn();
  auth.onChange(changed);
  return { auth, store, changed };
}
beforeEach(() => {
  me.mockReset().mockResolvedValue(user);
});
it('verifies identity and persists email/avatar/tokens before announcing login', async () => {
  const { auth, store, changed } = setup();
  let release!: () => void;
  (store.save as jest.Mock).mockImplementation(
    () =>
      new Promise<void>(done => {
        release = done;
      }),
  );
  const promise = auth.completePairingLogin!(input);
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
  expect(changed).not.toHaveBeenCalled();
  expect(auth.current()).toBeNull();
  release();
  const session = await promise;
  expect(session).toMatchObject({
    serverUrl: 'https://work.test',
    userId: user.id,
    userName: user.name,
    userEmail: user.email,
    avatarUrl: user.avatarUrl,
    accessToken: 'a',
    refreshToken: 'r',
    expiresAt: 3_601_000,
  });
  expect(store.save).toHaveBeenCalledWith(session);
  expect(auth.current()).toBe(session);
  expect(changed).toHaveBeenCalledWith(session);
});
it('secure storage failure never publishes a signed-in state', async () => {
  const { auth, store, changed } = setup();
  (store.save as jest.Mock).mockRejectedValue(new Error('locked'));
  await expect(auth.completePairingLogin!(input)).rejects.toMatchObject({
    code: AuthErrorCode.secureStore,
  });
  expect(changed).not.toHaveBeenCalled();
  expect(auth.current()).toBeNull();
});
it('cancelling while identity is loading prevents persistence and session switching', async () => {
  let release!: (value: typeof user) => void;
  me.mockImplementation(
    () =>
      new Promise(done => {
        release = done;
      }),
  );
  const { auth, store, changed } = setup();
  const controller = new AbortController();
  const promise = auth.completePairingLogin!({
    ...input,
    signal: controller.signal,
  });
  await Promise.resolve();
  await Promise.resolve();
  controller.abort();
  release(user);
  await expect(promise).rejects.toThrow('pairing_cancelled');
  expect(store.save).not.toHaveBeenCalled();
  expect(changed).not.toHaveBeenCalled();
});
it('valid pairing deep links are dispatched separately from OAuth callbacks', async () => {
  const { auth } = setup();
  const callback = jest.fn();
  auth.setPairingHandler!(callback);
  const pairingId = '00000000-0000-4000-8000-00000000000a';
  const link = `monkeyai-mobile://pair/scan?v=1&server=https%3A%2F%2Fwork.test&id=${pairingId}&secret=${'s'.repeat(
    43,
  )}`;
  await expect(auth.handleDeepLink!(link)).resolves.toBe(true);
  expect(callback).toHaveBeenCalledWith({
    serverUrl: 'https://work.test',
    pairingId,
    secret: 's'.repeat(43),
  });
  auth.setPairingHandler!(null);
  await expect(auth.handleDeepLink!(link)).resolves.toBe(false);
  await expect(auth.handleDeepLink!(`${link}&unexpected=x`)).resolves.toBe(
    false,
  );
});
