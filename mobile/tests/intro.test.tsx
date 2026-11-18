/**
 * [INPUT]: 依赖 react-test-renderer、IntroScreen 与 mock 的登录编排。
 * [OUTPUT]: 验证品牌、三张卖点卡、共用服务器 sheet，以及登录进行中与失败状态。
 * [POS]: 功能介绍页回归；重点是地址只填一次——填完就地确认服务器并弹授权页。
 * [PROTOCOL]: 视觉对照原型 7323bc6f；登录顺序由 src/auth/login-flow 统一定义。
 */

jest.mock(
  'react-native-safe-area-context',
  () => require('react-native-safe-area-context/jest/mock').default,
);
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest'),
);

const mockBeginLogin = jest.fn();
jest.mock('../src/auth/login-flow', () => ({
  ...jest.requireActual('../src/auth/login-flow'),
  beginServerLogin: (...args: unknown[]) => mockBeginLogin(...args),
}));

import { ServerSheetHost } from './helpers/ServerSheetHost';
import { resetSheetsForTests } from '../src/store/sheets';
beforeEach(resetSheetsForTests);
import React from 'react';
import ReactTestRenderer from 'react-test-renderer';

import { IntroScreen } from '../src/screens/IntroScreen';
import type { AuthService } from '../src/services';
import type { AuthSession } from '../src/types';

const SESSION: AuthSession = {
  serverUrl: 'https://relay.example.com',
  userId: 'u1',
  userName: 'fn ln',
  accessToken: 'a',
  refreshToken: 'r',
  expiresAt: 0,
  grantId: 'g',
  scopes: [],
};

const service = {} as AuthService;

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
  onSignedIn: (session: AuthSession) => void = () => undefined,
): Promise<ReactTestRenderer.ReactTestRenderer> {
  let tree!: ReactTestRenderer.ReactTestRenderer;
  await ReactTestRenderer.act(async () => {
    tree = ReactTestRenderer.create(
      <ServerSheetHost>
        <IntroScreen onSignedIn={onSignedIn} service={service} />
      </ServerSheetHost>,
    );
  });
  // Address entry is only rendered by the shared sheet after the long press.
  await ReactTestRenderer.act(async () => {
    tree.root
      .find(
        node =>
          node.props.testID === 'intro-scan-login' &&
          typeof node.props.onLongPress === 'function',
      )
      .props.onLongPress();
  });
  return tree;
}

function input(tree: ReactTestRenderer.ReactTestRenderer) {
  return tree.root.find(
    node =>
      node.props.testID === 'login-server-input' &&
      typeof node.props.onChangeText === 'function',
  );
}

function continueButton(tree: ReactTestRenderer.ReactTestRenderer) {
  return tree.root.find(
    node =>
      node.props.testID === 'login-submit' &&
      typeof node.props.onPress === 'function',
  );
}

async function tapContinue(
  tree: ReactTestRenderer.ReactTestRenderer,
): Promise<void> {
  await ReactTestRenderer.act(async () => {
    continueButton(tree).props.onPress();
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
}

beforeEach(() => {
  mockBeginLogin.mockReset();
  mockBeginLogin.mockResolvedValue(SESSION);
});

describe('IntroScreen 文案与结构', () => {
  it('显示品牌、副标题与三张卖点卡', async () => {
    const tree = await render();
    const all = texts(tree).join('|');

    // 中文模式下字标用中文名，与 lib/app-name.ts 的约定一致。
    expect(all).toContain('百智办公');
    expect(all).toContain('企业级 AI 办公工作台');

    expect(all).toContain('危险操作，先问你一句');
    expect(all).toContain(
      '改文件、跑命令之前都会弹出来确认，授权范围你说了算。',
    );
    expect(all).toContain('任务跑在电脑，手机只管看');
    expect(all).toContain(
      '手机连上团队的工作机，长任务在桌面继续跑，进度随时看。',
    );
    expect(all).toContain('一台手机，多个服务器');
    expect(all).toContain(
      '团队机器和公司中继都能登录，随时切换，任务跟着账号走。',
    );

    for (const key of ['confirm', 'remote', 'multi']) {
      expect(
        tree.root.findAllByProps({ testID: `intro-feature-${key}` }).length,
      ).toBeGreaterThan(0);
    }
  });

  it('服务器地址只在共用 sheet 中输入，首次打开是空输入框', async () => {
    const tree = await render();
    const all = texts(tree).join('|');

    expect(all).toContain('服务器地址');
    expect(all).toContain('添加服务器');
    expect(all).not.toContain(
      '填你所在团队的服务器地址，只填域名也行，会自动补 https。',
    );
    // 不预填任何服务器（T30）：地址由用户自己声明，或回填上次登录成功的那台
    expect(input(tree).props.value).toBe('');
    expect(input(tree).props.placeholder).toBeTruthy();
  });
});

/*
  关键改动：欢迎页自己走完登录，不再「只收集地址然后跳登录页」。
  否则用户要在两屏各填一次地址，而第二屏看起来像第一屏没生效。
*/
describe('IntroScreen 自己发起登录', () => {
  it('点继续登录就地发起，成功后回调会话', async () => {
    const onSignedIn = jest.fn();
    const tree = await render(onSignedIn);

    await ReactTestRenderer.act(async () => {
      input(tree).props.onChangeText('relay.example.com');
    });
    await tapContinue(tree);

    // ServerSheet 先归一地址，再交给共享 login-flow 编排
    expect(mockBeginLogin).toHaveBeenCalledWith(
      service,
      'https://relay.example.com',
      expect.objectContaining({
        onProbing: expect.any(Function),
        onWaiting: expect.any(Function),
        onError: expect.any(Function),
      }),
    );
    expect(onSignedIn).toHaveBeenCalledWith(SESSION);
  });

  it('登录失败时留在本屏显示原因，地址还在框里', async () => {
    const onSignedIn = jest.fn();
    mockBeginLogin.mockImplementation(
      async (_service, _url, handlers: { onError(m: string): void }) => {
        handlers.onError('连不上这台服务器，请检查地址与网络后重试');
        return null;
      },
    );
    const tree = await render(onSignedIn);

    await ReactTestRenderer.act(async () => {
      input(tree).props.onChangeText('10.0.0.1');
    });
    await tapContinue(tree);

    expect(onSignedIn).not.toHaveBeenCalled();
    expect(texts(tree).join('|')).toContain('连不上这台服务器');
    // 输入值没被清掉，改一个字就能重试
    await ReactTestRenderer.act(async () => {
      tree.root
        .find(
          n =>
            n.props.testID === 'intro-scan-login' &&
            typeof n.props.onLongPress === 'function',
        )
        .props.onLongPress();
    });
    expect(input(tree).props.value).toBe('https://10.0.0.1');
  });

  it('确认服务器期间按钮不可点，避免重复发起', async () => {
    let release: (value: AuthSession | null) => void = () => undefined;
    mockBeginLogin.mockImplementation(
      (_service: unknown, _url: unknown, handlers: { onProbing(): void }) =>
        new Promise<AuthSession | null>(resolve => {
          handlers.onProbing();
          release = resolve;
        }),
    );
    const tree = await render();

    await ReactTestRenderer.act(async () => {
      input(tree).props.onChangeText('relay.example.com');
    });
    await ReactTestRenderer.act(async () => {
      continueButton(tree).props.onPress();
      await Promise.resolve();
    });

    expect(
      tree.root.find(
        n =>
          n.props.testID === 'intro-scan-login' &&
          typeof n.props.onLongPress === 'function',
      ).props.disabled,
    ).toBe(true);
    expect(
      tree.root.findAllByProps({ testID: 'add-server-sheet' }),
    ).toHaveLength(0);
    expect(texts(tree).join('|')).toContain('正在确认服务器');

    await ReactTestRenderer.act(async () => {
      release(null);
      await Promise.resolve();
    });
  });
});
