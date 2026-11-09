/**
 * [INPUT]: 依赖 WebAuthSheet 与 auth.signIn 的新签名。
 * [OUTPUT]: 覆盖内嵌授权页的渲染、回调拦截、关闭与「用系统浏览器登录」退路。
 * [POS]: 原型 14 的回归；回调拦截错了会加载自定义协议失败，用户卡在空白页。
 */

import React from 'react';
import ReactTestRenderer from 'react-test-renderer';

jest.mock('react-native-safe-area-context', () =>
  require('react-native-safe-area-context/jest/mock').default,
);

import { isAuthCallback, handleWebAuthBack, WebAuthSheet } from '../src/components/WebAuthSheet';
import { OAUTH_REDIRECT_URI } from '../src/config';
import {
  handleSheetBack,
  registerSheetBackHandler,
  resetSheetsForTests,
} from '../src/store/sheets';

async function mount(node: React.ReactElement): Promise<ReactTestRenderer.ReactTestRenderer> {
  let tree!: ReactTestRenderer.ReactTestRenderer;
  await ReactTestRenderer.act(async () => {
    tree = ReactTestRenderer.create(node);
  });
  return tree;
}

function texts(tree: ReactTestRenderer.ReactTestRenderer): string[] {
  const out: string[] = [];
  const walk = (node: ReactTestRenderer.ReactTestInstance | string): void => {
    if (typeof node === 'string') {
      out.push(node);
      return;
    }
    for (const child of node.children) walk(child);
  };
  walk(tree.root);
  return out;
}

const CALLBACK_BASE = OAUTH_REDIRECT_URI.split('?')[0];

describe('isAuthCallback', () => {
  it('认得出带参数的回调', () => {
    expect(isAuthCallback(`${CALLBACK_BASE}?code=abc&state=xyz`)).toBe(true);
  });

  it('普通网页不算回调', () => {
    expect(isAuthCallback('https://relay.monkey.ai/oauth/authorize?x=1')).toBe(false);
    expect(isAuthCallback(`${CALLBACK_BASE}-evil?code=abc`)).toBe(false);
  });
});

describe('WebAuthSheet', () => {
  const noop = () => undefined;

  it('标题是「登录到 团队名」，并给出「用系统浏览器登录」的退路', async () => {
    const tree = await mount(
      <WebAuthSheet
        url="https://relay.monkey.ai/oauth/authorize?x=1"
        serverUrl="https://relay.monkey.ai"
        teamName="研发部"
        onCancel={noop}
        onCallback={noop}
        onSystemBrowser={noop}
      />,
    );
    const all = texts(tree).join('|');
    /*
      标题用团队名而不是固定的「登录服务器」：用户刚在上一屏填过地址，
      这里回报「你连的是哪一家」，比一串 IP 更有确认价值。
    */
    expect(all).toContain('登录到 研发部');
    expect(all).toContain('relay.monkey.ai');
    expect(all).toContain('用系统浏览器登录');
  });

  it('点关闭触发 onCancel', async () => {
    const onCancel = jest.fn();
    const tree = await mount(
      <WebAuthSheet
        url="https://relay.monkey.ai/oauth/authorize"
        serverUrl="https://relay.monkey.ai"
        teamName="研发部"
        onCancel={onCancel}
        onCallback={noop}
        onSystemBrowser={noop}
      />,
    );
    const close = tree.root.find(
      node => node.props.testID === 'web-auth-close' && typeof node.props.onPress === 'function',
    );
    await ReactTestRenderer.act(async () => {
      close.props.onPress();
    });
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it('点「用系统浏览器登录」触发 onSystemBrowser', async () => {
    const onSystemBrowser = jest.fn();
    const tree = await mount(
      <WebAuthSheet
        url="https://relay.monkey.ai/oauth/authorize"
        serverUrl="https://relay.monkey.ai"
        teamName="研发部"
        onCancel={noop}
        onCallback={noop}
        onSystemBrowser={onSystemBrowser}
      />,
    );
    const button = tree.root.find(
      node =>
        node.props.testID === 'web-auth-system-browser' &&
        typeof node.props.onPress === 'function',
    );
    await ReactTestRenderer.act(async () => {
      button.props.onPress();
    });
    expect(onSystemBrowser).toHaveBeenCalledTimes(1);
  });
});

/*
  Android 的硬件返回键由 App 的 BackHandler 统一处理，WebView 自己不拦。
  不把返回交给 WebView 的话，用户在授权页里点进「忘记密码」「注册」再按返回，
  整个授权页直接消失，得从头再来一遍。
*/
describe('授权页的返回键', () => {
  it('有历史时后退一页，不关弹层', () => {
    const goBack = jest.fn();

    expect(handleWebAuthBack({ canGoBack: true, goBack })).toBe(true);
    expect(goBack).toHaveBeenCalledTimes(1);
  });

  it('退无可退时交回 App（弹层才会关）', () => {
    const goBack = jest.fn();

    expect(handleWebAuthBack({ canGoBack: false, goBack })).toBe(false);
    expect(goBack).not.toHaveBeenCalled();
  });
});

describe('sheet 返回键注册表', () => {
  afterEach(() => resetSheetsForTests());

  it('没有注册时返回 false，App 照常关弹层', () => {
    expect(handleSheetBack()).toBe(false);
  });

  it('注册后由弹层消费，注销后恢复 false', () => {
    const handler = jest.fn(() => true);
    const unregister = registerSheetBackHandler(handler);

    expect(handleSheetBack()).toBe(true);
    expect(handler).toHaveBeenCalledTimes(1);

    unregister();
    expect(handleSheetBack()).toBe(false);
  });

  it('后注册的覆盖先注册的，旧弹层注销时不误清新弹层', () => {
    const first = jest.fn(() => true);
    const second = jest.fn(() => true);
    const offFirst = registerSheetBackHandler(first);
    registerSheetBackHandler(second);

    // 第一个弹层退场时注销，此时生效的应该是第二个
    offFirst();
    expect(handleSheetBack()).toBe(true);
    expect(second).toHaveBeenCalledTimes(1);
    expect(first).not.toHaveBeenCalled();
  });
});
