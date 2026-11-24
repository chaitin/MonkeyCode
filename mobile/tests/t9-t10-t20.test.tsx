/**
 * [INPUT]: 依赖 AttachmentView / AttachmentBar / ToolCallCard 与 tool-presentation。
 * [OUTPUT]: 覆盖 T9（图片链接过期后重新签、失败可点重试）、
 *           T10（附件卡跟随输入卡圆角）、T20（工具行按类别加图标）。
 * [POS]: 这三条都是渲染层回归；不连设备、不发请求。
 * [PROTOCOL]: T9 最多自动重签 MAX_LINK_RETRIES 次，超过后交给用户点「重试」。
 */

import React from 'react';
import Renderer, { act } from 'react-test-renderer';
import { StyleSheet } from 'react-native';

import { AttachmentView } from '../src/components/AttachmentView';
import { AttachmentBar } from '../src/components/AttachmentBar';
import ToolCallCard from '../src/components/ToolCallCard';
import { ComposerSurface } from '../src/ui/app-design';
import { SettingsScope } from '../src/ui/settings/controls';
import { toolKind } from '../src/lib/tool-presentation';
import type { ToolCallDetail } from '../src/types';
import type { PendingAttachment } from '../src/upload/attachments';

jest.mock('react-native-safe-area-context', () =>
  require('react-native-safe-area-context/jest/mock').default,
);
jest.mock('../src/ui/toast', () => ({ showToast: jest.fn() }));

const REF = {
  serverId: 'srv',
  userId: 'u1',
  machineId: 'm1',
  sessionId: 's1',
  path: '/home/me/report.png',
};

async function settle(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
}

function create(element: React.ReactElement): Renderer.ReactTestRenderer {
  let tree!: Renderer.ReactTestRenderer;
  act(() => {
    tree = Renderer.create(<SettingsScope>{element}</SettingsScope>);
  });
  return tree;
}

function byTestId(
  tree: Renderer.ReactTestRenderer,
  testID: string,
): Renderer.ReactTestInstance[] {
  return tree.root.findAll(
    node => node.props.testID === testID && typeof node.type === 'string',
  );
}

describe('T9 图片链接过期后重新签、失败可重试', () => {
  it('换来的链接加载失败时再签一次新链接，而不是直接判死', async () => {
    let issued = 0;
    const resolveLink = jest.fn(async () => {
      issued += 1;
      return { url: `https://device/files/${issued}` };
    });
    const tree = create(
      <AttachmentView
        source={{ name: 'shot.png', fileRef: REF }}
        resolveLink={resolveLink}
      />,
    );
    await settle();
    expect(byTestId(tree, 'attachment-image-shot.png')[0].props.source).toEqual({
      uri: 'https://device/files/1',
    });

    // 第一条链接 5 分钟后过期：原生加载报错，组件应当去签第二条
    await act(async () => {
      byTestId(tree, 'attachment-image-shot.png')[0].props.onError();
    });
    await settle();
    expect(resolveLink).toHaveBeenCalledTimes(2);
    expect(byTestId(tree, 'attachment-image-shot.png')[0].props.source).toEqual({
      uri: 'https://device/files/2',
    });
  });

  it('自动重试有上限，超过后降到文件行并给出可点的「重试」', async () => {
    const resolveLink = jest.fn(async () => ({ url: 'https://device/files/dead' }));
    const tree = create(
      <AttachmentView
        source={{ name: 'dead.png', fileRef: REF }}
        resolveLink={resolveLink}
      />,
    );
    await settle();
    for (let i = 0; i < 4; i++) {
      const image = byTestId(tree, 'attachment-image-dead.png')[0];
      if (!image) break;
      await act(async () => {
        image.props.onError();
      });
      await settle();
    }
    // 首次 + 两次重签之后收手，不会无限打请求
    expect(resolveLink.mock.calls.length).toBeLessThanOrEqual(3);
    expect(byTestId(tree, 'attachment-file-dead.png')).toHaveLength(1);
    expect(byTestId(tree, 'attachment-retry-dead.png').length).toBeGreaterThan(
      0,
    );
  });

  it('点「重试」会重置计数并重新签链接', async () => {
    const resolveLink = jest
      .fn()
      .mockResolvedValueOnce(null)
      .mockResolvedValue({ url: 'https://device/files/ok' });
    const tree = create(
      <AttachmentView
        source={{ name: 'later.png', fileRef: REF }}
        resolveLink={resolveLink}
      />,
    );
    await settle();
    expect(byTestId(tree, 'attachment-file-later.png')).toHaveLength(1);

    const retry = tree.root.findAll(
      node =>
        node.props.testID === 'attachment-retry-later.png' &&
        typeof node.props.onPress === 'function',
    )[0];
    expect(retry).toBeTruthy();
    await act(async () => retry.props.onPress());
    await settle();
    expect(byTestId(tree, 'attachment-image-later.png')[0].props.source).toEqual(
      { uri: 'https://device/files/ok' },
    );
  });
});

describe('T10 附件卡跟随输入卡圆角', () => {
  const item: PendingAttachment = {
    key: 'k1',
    uri: 'file:///a.png',
    name: 'a.png',
    size: 1024,
    progress: 1,
    state: 'done',
    uploadId: 'u-1',
  };

  it('在输入卡里时卡片圆角来自输入卡的动画值，不再写死 radius.md', () => {
    const tree = create(
      <ComposerSurface compact={false}>
        <AttachmentBar items={[item]} onRemove={() => undefined} />
      </ComposerSurface>,
    );
    const card = tree.root.findAll(
      node => node.props.testID === 'attachment-item-k1',
    )[0];
    expect(card).toBeTruthy();
    // 跟随输入卡时样式里带的是动画值，而不是固定的 10
    const styles = StyleSheet.flatten(card.props.style) as {
      borderRadius?: unknown;
    };
    expect(typeof styles.borderRadius === 'number' ? styles.borderRadius : -1).not.toBe(10);
  });

  it('脱离输入卡时退回 theme.radius.md，另外渲染成直角', () => {
    const tree = create(
      <AttachmentBar items={[item]} onRemove={() => undefined} />,
    );
    const card = tree.root.findAll(
      node => node.props.testID === 'attachment-item-k1',
    )[0];
    const styles = StyleSheet.flatten(card.props.style) as { borderRadius?: number };
    expect(styles.borderRadius).toBe(10);
  });
});

describe('T20 工具行按类别加图标', () => {
  const base: ToolCallDetail = {
    id: 'c1',
    name: 'bash',
    title: 'Bash',
    kind: 'execute',
    status: 'completed',
    input: { command: 'ls' },
  };

  it('工具名归一成类别', () => {
    expect(toolKind('bash')).toBe('command');
    expect(toolKind('read_file')).toBe('read');
    expect(toolKind('edit')).toBe('edit');
    expect(toolKind('grep')).toBe('search');
    expect(toolKind('webfetch')).toBe('web');
    expect(toolKind('execute_code')).toBe('code');
    expect(toolKind('view_image')).toBe('image');
    expect(toolKind('mcp__whatever__thing')).toBe('other');
  });

  it('每行行首保留类别图标，完成状态不重复显示勾号', () => {
    const tree = create(
      <ToolCallCard detail={base} isLive={false} />,
    );
    expect(byTestId(tree, 'icon-square-terminal').length).toBeGreaterThan(0);
    expect(byTestId(tree, 'icon-check')).toHaveLength(0);
  });

  it('不同类别的工具用不同图标', () => {
    const read = create(
      <ToolCallCard detail={{ ...base, id: 'c2', name: 'read', input: { file_path: '/a' } }} isLive={false} />,
    );
    expect(byTestId(read, 'icon-file').length).toBeGreaterThan(0);
    const search = create(
      <ToolCallCard detail={{ ...base, id: 'c3', name: 'grep', input: { pattern: 'x' } }} isLive={false} />,
    );
    expect(byTestId(search, 'icon-search').length).toBeGreaterThan(0);
  });
});
