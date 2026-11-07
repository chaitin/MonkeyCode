jest.mock('../src/auth/session', () => ({
  auth: { current: () => mockCurrent },
}));
jest.mock('../src/store/account-groups', () => ({
  accountTeamName: jest.fn(),
}));
jest.mock('../src/ui/toast', () => ({ showToast: jest.fn() }));
import { showAccountNotice } from '../src/lib/account-notice';
import { accountTeamName } from '../src/store/account-groups';
import { showToast } from '../src/ui/toast';
import type { AuthSession } from '../src/types';
const session = {
  serverUrl: 'https://work.chaitin.net',
  userId: 'u',
  userName: '张三',
} as AuthSession;
let mockCurrent: AuthSession | null = session;
beforeEach(() => {
  jest.clearAllMocks();
  mockCurrent = session;
  jest.mocked(accountTeamName).mockResolvedValue('长亭科技');
});
test.each([
  ['login', '已登录 张三 @长亭科技'],
  ['switch', '已切换到 张三 @长亭科技'],
] as const)(
  '%s uses the actual account and server team name',
  async (action, message) => {
    await showAccountNotice(session, action);
    expect(showToast).toHaveBeenCalledWith(message);
    expect(accountTeamName).toHaveBeenCalledWith(session.serverUrl);
  },
);
test('late branding results cannot notify for an account that was switched or logged out', async () => {
  let finish!: (team: string) => void;
  jest.mocked(accountTeamName).mockImplementationOnce(
    () =>
      new Promise(resolve => {
        finish = resolve;
      }),
  );
  const pending = showAccountNotice(session, 'login');
  mockCurrent = null;
  finish('旧团队');
  await pending;
  expect(showToast).not.toHaveBeenCalled();
});
test('only the latest successful action can notify when branding requests finish out of order', async () => {
  let finish!: (team: string) => void;
  jest.mocked(accountTeamName).mockImplementationOnce(
    () =>
      new Promise(resolve => {
        finish = resolve;
      }),
  );
  const pending = showAccountNotice(session, 'login');
  await showAccountNotice(session, 'switch');
  finish('旧团队');
  await pending;
  expect(showToast).toHaveBeenCalledTimes(1);
  expect(showToast).toHaveBeenCalledWith('已切换到 张三 @长亭科技');
});
test('a branding failure does not hide a successful login', async () => {
  jest.mocked(accountTeamName).mockRejectedValueOnce(new Error('offline'));
  await showAccountNotice(session, 'login');
  expect(showToast).toHaveBeenCalledWith('已登录 张三 @work.chaitin.net');
});
