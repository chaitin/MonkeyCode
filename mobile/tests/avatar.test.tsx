/**
 * [INPUT]: 依赖 Avatar 组件、normalizeMe 与 parseSession。
 * [OUTPUT]: 覆盖头像地址的解析、持久化与「加载失败回落到姓名首字」。
 * [POS]: 头像链路的回归；服务端只有部分账号返回 avatar_url。
 * [PROTOCOL]: 字段名是下划线风格的 avatar_url，见 src/api/me.ts。
 */

import React from 'react';
import { StyleSheet } from 'react-native';
import ReactTestRenderer from 'react-test-renderer';

import { normalizeMe } from '../src/api/me';
import { Avatar } from '../src/components/Avatar';
import { parseSession } from '../src/lib/secure-store';
import { ThemeProvider } from '../src/ui/ThemeProvider';
import { makeTheme, theme } from '../src/ui/theme';

/** 浅色主题（墨色强调）的令牌；用于断言「纯白底」那一档 */
const lightTheme = makeTheme('light', 'ink');

async function mount(node: React.ReactElement): Promise<ReactTestRenderer.ReactTestRenderer> {
  let tree!: ReactTestRenderer.ReactTestRenderer;
  await ReactTestRenderer.act(async () => {
    tree = ReactTestRenderer.create(node);
  });
  return tree;
}

describe('normalizeMe 读取头像', () => {
  it('服务端给了 avatar_url 就带上', () => {
    const user = normalizeMe({
      id: 'u1',
      name: '吴权轩',
      email: 'a@b.c',
      avatar_url: 'https://auth.example.com/avatar/abc?l=1',
    });
    expect(user.avatarUrl).toBe('https://auth.example.com/avatar/abc?l=1');
  });

  it('没有该字段时省略，界面回落到首字', () => {
    const user = normalizeMe({ id: 'u1', name: 'fn ln' });
    expect(user.avatarUrl).toBeUndefined();
  });

  it('空串当作没有，避免界面拿空 uri 去发请求', () => {
    const user = normalizeMe({ id: 'u1', name: 'x', avatar_url: '' });
    expect(user.avatarUrl).toBeUndefined();
  });

  it('非字符串也忽略，不把对象塞进 uri', () => {
    const user = normalizeMe({ id: 'u1', name: 'x', avatar_url: { href: 'y' } });
    expect(user.avatarUrl).toBeUndefined();
  });
});

describe('parseSession 读写头像', () => {
  const base = {
    serverUrl: 'https://work.chaitin.net',
    userId: 'u1',
    userName: '吴权轩',
    accessToken: 'a',
    refreshToken: 'r',
    expiresAt: 123,
    grantId: 'g',
    scopes: [],
  };

  it('存过的 avatarUrl 能读回来', () => {
    const session = parseSession(JSON.stringify({ ...base, avatarUrl: 'https://x/a.png' }));
    expect(session?.avatarUrl).toBe('https://x/a.png');
  });

  it('旧凭据没有这个字段也能正常解析（不强制重登）', () => {
    const session = parseSession(JSON.stringify(base));
    expect(session).not.toBeNull();
    expect(session?.avatarUrl).toBeUndefined();
  });
});

describe('Avatar', () => {
  it('有地址时渲染图片', async () => {
    const tree = await mount(
      <Avatar userName="吴权轩" avatarUrl="https://x/a.png" />,
    );
    expect(tree.root.findAllByType('Image' as never).length).toBeGreaterThan(0);
  });

  it('没有地址时渲染姓名首字', async () => {
    const tree = await mount(<Avatar userName="吴权轩" />);
    const texts = tree.root
      .findAllByType('Text' as never)
      .flatMap(node => (Array.isArray(node.props.children) ? node.props.children : [node.props.children]));
    expect(texts).toContain('吴');
    expect(tree.root.findAllByType('Image' as never)).toHaveLength(0);
  });

  it('图片加载失败后回落到首字', async () => {
    const tree = await mount(
      <Avatar userName="吴权轩" avatarUrl="https://x/broken.png" />,
    );
    const image = tree.root.findAllByType('Image' as never)[0];
    await ReactTestRenderer.act(async () => {
      image.props.onError();
    });
    expect(tree.root.findAllByType('Image' as never)).toHaveLength(0);
  });

  it('换了头像地址要清掉失败标记，新账号仍能显示图片', async () => {
    let tree!: ReactTestRenderer.ReactTestRenderer;
    await ReactTestRenderer.act(async () => {
      tree = ReactTestRenderer.create(
        <Avatar userName="吴权轩" avatarUrl="https://x/broken.png" />,
      );
    });
    await ReactTestRenderer.act(async () => {
      tree.root.findAllByType('Image' as never)[0].props.onError();
    });
    expect(tree.root.findAllByType('Image' as never)).toHaveLength(0);

    await ReactTestRenderer.act(async () => {
      tree.update(<Avatar userName="张三" avatarUrl="https://x/ok.png" />);
    });
    expect(tree.root.findAllByType('Image' as never).length).toBeGreaterThan(0);
  });

  it('名字为空时用问号，不留空圆', async () => {
    const tree = await mount(<Avatar userName="" />);
    const texts = tree.root
      .findAllByType('Text' as never)
      .map(node => node.props.children);
    expect(texts).toContain('?');
  });
});

describe('无头像时的配色（tone=primary）', () => {
  /** 取首字块的底色与文字色 */
  const colorsOf = (tree: ReactTestRenderer.ReactTestRenderer) => {
    const block = tree.root.findAll(
      node =>
        node.props.testID === 'avatar-initial' && typeof node.type === 'string',
    )[0];
    const style = StyleSheet.flatten(block.props.style) as {
      backgroundColor?: string;
    };
    const label = tree.root.findAll(
      node => typeof node.type === 'string' && node.props.children === '吴',
    )[0];
    const text = StyleSheet.flatten(label.props.style) as { color?: string };
    return { background: style.backgroundColor, text: text.color };
  };

  it('深色主题：纯黑底 + 主题色字', async () => {
    const tree = await mount(<Avatar userName="吴权轩" tone="primary" />);
    const { background, text } = colorsOf(tree);
    expect(background).toBe('#000000');
    // 默认主题的 primary 是近白，与纯黑底形成最大对比
    expect(text).toBe(theme.color.primary);
    expect(text).not.toBe(theme.color.primaryForeground);
  });

  it('浅色主题：纯白底 + 主题色字', async () => {
    const tree = await mount(
      <ThemeProvider mode="light" accent="ink" motionReduced>
        <Avatar userName="吴权轩" tone="primary" />
      </ThemeProvider>,
    );
    const { background, text } = colorsOf(tree);
    expect(background).toBe('#ffffff');
    expect(text).toBe(lightTheme.color.primary);
  });

  it('有头像图时不受影响：仍渲染图片，不套纯黑白底', async () => {
    const tree = await mount(
      <Avatar userName="吴权轩" avatarUrl="https://x/a.png" tone="primary" />,
    );
    expect(() => colorsOf(tree)).toThrow();
  });
});
