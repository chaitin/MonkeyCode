/**
 * [INPUT]: 依赖 AttachmentView、UserMessage 与 mock 的链接换取函数。
 * [OUTPUT]: 覆盖本地附件、远端 fileRef 换链接、失败降级、图片与文件两种形态。
 * [POS]: T17 / T26 的回归；远端附件在手机上没有实体，只能靠 fileRef 换 URL。
 */

import React from 'react';
import ReactTestRenderer from 'react-test-renderer';

import { AttachmentView, attachmentImageBox } from '../src/components/AttachmentView';
import UserMessage from '../src/components/UserMessage';
import type { ChatMessage, DeviceFileRef } from '../src/types';
import { HapticPressable } from '../src/ui/HapticPressable';
import { Modal } from 'react-native';

jest.mock('react-native-safe-area-context', () =>
  require('react-native-safe-area-context/jest/mock').default,
);

const REF: DeviceFileRef = {
  serverId: 'srv',
  userId: 'u1',
  machineId: 'm1',
  sessionId: 's1',
  path: '/home/me/report.png',
};

function render(element: React.ReactElement): ReactTestRenderer.ReactTestRenderer {
  let tree: ReactTestRenderer.ReactTestRenderer;
  ReactTestRenderer.act(() => {
    tree = ReactTestRenderer.create(element);
  });
  return tree!;
}

async function settle(): Promise<void> {
  await ReactTestRenderer.act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
}

/**
 * 按 testID 找节点。
 *
 * testID 会同时出现在组件层与宿主 View 层，直接 findAll 会拿到两个；
 * 只保留宿主节点（type 是字符串）刚好等一个。
 */
function byTestId(
  tree: ReactTestRenderer.ReactTestRenderer,
  testID: string,
): ReactTestRenderer.ReactTestInstance[] {
  return tree.root.findAll(
    node => node.props.testID === testID && typeof node.type === 'string',
  );
}

describe('AttachmentView', () => {
  it('点击附件打开原图预览，支持关闭按钮与系统返回', async () => {
    const tree = render(<AttachmentView source={{ name: 'photo.png', uri: 'file:///photo.png' }} />);
    await settle();
    const open = () => ReactTestRenderer.act(() => {
      tree.root.findAllByType(HapticPressable).find(node => node.props.testID === 'attachment-image-open-photo.png')!.props.onPress();
    });
    expect(byTestId(tree, 'image-preview-image')).toHaveLength(0);
    open();
    expect(byTestId(tree, 'image-preview-image')[0].props.source.uri).toBe('file:///photo.png');
    expect(byTestId(tree, 'image-preview-image')[0].props.resizeMode).toBe('contain');
    ReactTestRenderer.act(() => {
      tree.root.findAllByType(HapticPressable).find(node => node.props.testID === 'image-preview-close')!.props.onPress();
    });
    expect(byTestId(tree, 'image-preview-image')).toHaveLength(0);
    open();
    ReactTestRenderer.act(() => tree.root.findByType(Modal).props.onRequestClose());
    expect(byTestId(tree, 'image-preview-image')).toHaveLength(0);
    ReactTestRenderer.act(() => tree.unmount());
  });
  /*
    容器必须按原图比例给宽高：之前固定 180×180 + cover，
    横图上下被裁、竖图左右被裁，用户永远看不到完整画面。
  */
  describe('图片展示尺寸按原图比例', () => {
    it('横图铺满宽度，高度按比例收', () => {
      expect(attachmentImageBox(4000, 3000)).toEqual({ width: 180, height: 135 });
    });

    it('竖图铺满高度，宽度按比例收', () => {
      expect(attachmentImageBox(1000, 4000)).toEqual({ width: 65, height: 260 });
    });

    it('方图正好是最大宽度', () => {
      expect(attachmentImageBox(800, 800)).toEqual({ width: 180, height: 180 });
    });

    it('拿不到尺寸时给 4:3 占位，不塌成 0', () => {
      expect(attachmentImageBox(0, 0)).toEqual({ width: 180, height: 135 });
    });
  });

  it('图片 load 后按真实宽高重算容器，比例与原图一致', async () => {
    const tree = render(
      <AttachmentView source={{ name: 'wide.jpg', uri: 'file:///w.jpg' }} />,
    );
    await settle();
    const before = byTestId(tree, 'attachment-image-wide.jpg')[0];
    const placeholder = Array.isArray(before.props.style)
      ? Object.assign({}, ...before.props.style)
      : before.props.style;
    expect(placeholder.height).toBe(135); // 4:3 占位

    await ReactTestRenderer.act(async () => {
      before.props.onLoad({ nativeEvent: { source: { width: 1600, height: 1200 } } });
    });

    const after = byTestId(tree, 'attachment-image-wide.jpg')[0];
    const box = Array.isArray(after.props.style)
      ? Object.assign({}, ...after.props.style)
      : after.props.style;
    expect(box.width).toBe(180);
    expect(box.height).toBe(135);
    expect(box.width / box.height).toBeCloseTo(1600 / 1200);
  });

  it('本地附件直接用 uri 渲染，不去换链接', async () => {
    const resolveLink = jest.fn();
    const tree = render(
      <AttachmentView
        source={{ name: 'a.png', uri: 'file:///local/a.png' }}
        resolveLink={resolveLink}
      />,
    );
    await settle();

    expect(resolveLink).not.toHaveBeenCalled();
    const image = byTestId(tree, 'attachment-image-a.png')[0];
    expect(image).toBeTruthy();
    expect(image.props.source).toEqual({ uri: 'file:///local/a.png' });
  });

  /*
    远端附件（电脑端发出的）只有 fileRef，本地 uri 是空的。
    不换链接直接渲染 <Image> 只会是空白——这正是 T17/T26。
  */
  it('远端 fileRef 会去换链接，图片用换来的 URL 渲染', async () => {
    const resolveLink = jest.fn(async () => ({ url: 'https://device/files/abc' }));
    const tree = render(
      <AttachmentView source={{ name: 'report.png', fileRef: REF }} resolveLink={resolveLink} />,
    );

    // 换取期间是加载态
    expect(byTestId(tree, 'attachment-image-report.png')).toHaveLength(0);

    await settle();
    expect(resolveLink).toHaveBeenCalledWith(REF);
    const image = byTestId(tree, 'attachment-image-report.png')[0];
    expect(image.props.source).toEqual({ uri: 'https://device/files/abc' });
  });

  it('非图片类型的远端附件显示为一行文件名，不内联', async () => {
    const resolveLink = jest.fn(async () => ({ url: 'https://device/files/abc' }));
    const tree = render(
      <AttachmentView source={{ name: 'log.txt', fileRef: REF }} resolveLink={resolveLink} />,
    );
    await settle();

    expect(byTestId(tree, 'attachment-file-log.txt')).toHaveLength(1);
    expect(byTestId(tree, 'attachment-image-log.txt')).toHaveLength(0);
  });

  it('换链接失败时降级成文件名并标注「无法加载」，不抛错', async () => {
    const resolveLink = jest.fn(async () => null);
    const tree = render(
      <AttachmentView source={{ name: 'photo.jpg', fileRef: REF }} resolveLink={resolveLink} />,
    );
    await settle();

    // 图片拿不到 URL 时退回文件行，而不是留一块空白
    expect(byTestId(tree, 'attachment-file-photo.jpg')).toHaveLength(1);
  });

  it('没有 resolveLink 时只显示文件名，不发请求', async () => {
    const tree = render(<AttachmentView source={{ name: 'x.png', fileRef: REF }} />);
    await settle();
    expect(byTestId(tree, 'attachment-file-x.png')).toHaveLength(1);
  });

  it('图片加载失败（onError）也降级成文件行', async () => {
    const tree = render(
      <AttachmentView source={{ name: 'broken.png', uri: 'https://bad/x.png' }} />,
    );
    await settle();
    const image = byTestId(tree, 'attachment-image-broken.png')[0];
    expect(image).toBeTruthy();
    await ReactTestRenderer.act(async () => {
      image.props.onError();
    });
    expect(byTestId(tree, 'attachment-file-broken.png')).toHaveLength(1);
  });

  /*
    用户看到的「pill 显示出来了，但写着无法加载」就是这一条：
    历史消息里的 uri 是**设备上**的路径（手机上没有这个文件），
    本地那条路一定读不到，必须退回 fileRef 换链接。
  */
  it('本地 uri 读不到时退回 fileRef 换链接，成功就显示图片', async () => {
    const resolveLink = jest.fn(async () => ({ url: 'https://device/files/ok' }));
    const tree = render(
      <AttachmentView
        source={{ name: 'IMG_2893.jpg', uri: 'file:///storage/emulated/0/x.jpg', fileRef: REF }}
        resolveLink={resolveLink}
      />,
    );
    await settle();

    const image = byTestId(tree, 'attachment-image-IMG_2893.jpg')[0];
    expect(image.props.source).toEqual({ uri: 'file:///storage/emulated/0/x.jpg' });

    await ReactTestRenderer.act(async () => {
      image.props.onError();
    });
    await settle();

    expect(resolveLink).toHaveBeenCalledWith(REF);
    expect(byTestId(tree, 'attachment-image-IMG_2893.jpg')[0].props.source).toEqual({
      uri: 'https://device/files/ok',
    });
  });

  it('回退换链接也失败时才标「无法加载」', async () => {
    const resolveLink = jest.fn(async () => null);
    const tree = render(
      <AttachmentView source={{ name: 'IMG_1.jpg', uri: 'file:///gone.jpg', fileRef: REF }} resolveLink={resolveLink} />,
    );
    await settle();
    const image = byTestId(tree, 'attachment-image-IMG_1.jpg')[0];
    await ReactTestRenderer.act(async () => {
      image.props.onError();
    });
    await settle();
    expect(resolveLink).toHaveBeenCalledTimes(1);
    expect(byTestId(tree, 'attachment-file-IMG_1.jpg')).toHaveLength(1);
  });
});

describe('UserMessage 渲染附件（T26）', () => {
  function message(parts: ChatMessage['parts']): ChatMessage {
    return { id: 'u1', role: 'user', at: 1, parts };
  }

  /*
    之前 UserMessage 只取 text part，file 整个丢掉——
    附件确实发上去了，气泡里却什么都没有。
  */
  it('用户气泡里能渲染出 file part', async () => {
    const tree = render(
      <UserMessage message={message([{ type: 'file', name: 'shot.png', uri: 'file:///a.png' }])} />,
    );
    await settle();
    expect(byTestId(tree, 'attachment-image-shot.png')).toHaveLength(1);
  });

  it('只有附件没有文字时气泡仍然正常渲染', async () => {
    const tree = render(
      <UserMessage
        message={message([{ type: 'file', name: 'doc.pdf', uri: 'file:///a.pdf' }])}
        resolveLink={jest.fn()}
      />,
    );
    await settle();
    expect(byTestId(tree, 'attachment-file-doc.pdf')).toHaveLength(1);
    expect(byTestId(tree, 'user-message-u1')).toHaveLength(1);
  });

  it('文字与附件同时存在时两者都渲染', async () => {
    const tree = render(
      <UserMessage
        message={message([
          { type: 'text', text: '看这个' },
          { type: 'file', name: 'x.png', uri: 'file:///x.png' },
        ])}
      />,
    );
    await settle();
    expect(byTestId(tree, 'attachment-image-x.png')).toHaveLength(1);
  });
});
