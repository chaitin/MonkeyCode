/**
 * [INPUT]: 依赖 AttachmentBar 组件与主题。
 * [OUTPUT]: 验证附件条的大小/进度/失败文案、删除回调与空列表不占位。
 * [POS]: 附件展示的回归；上传状态画错会让用户以为文件已经发走了。
 * [PROTOCOL]: 文案来源见 src/upload/attachments 与 src/lib/error-text。
 */

import { installLocales } from '../src/i18n/locales';
import { setLocale } from '../src/i18n';
// 文案来自 i18n；这组断言写的是简中原文。
installLocales();
setLocale('zh-CN');

import React from 'react';
import ReactTestRenderer from 'react-test-renderer';

import { AttachmentBar, attachmentMeta } from '../src/components/AttachmentBar';
import type { PendingAttachment } from '../src/upload/attachments';

function item(overrides: Partial<PendingAttachment> = {}): PendingAttachment {
  return {
    key: 'k1',
    uri: 'content://doc/1',
    name: '报告.pdf',
    size: 2048,
    progress: 0,
    state: 'ready',
    ...overrides,
  };
}

function texts(tree: ReactTestRenderer.ReactTestRenderer): string[] {
  return tree.root
    .findAll(node => typeof node.type === 'string')
    .map(node => node.children.filter(child => typeof child === 'string').join(''))
    .filter(Boolean);
}

async function render(
  items: PendingAttachment[],
  onRemove = jest.fn(),
  disabled = false,
): Promise<ReactTestRenderer.ReactTestRenderer> {
  let tree: ReactTestRenderer.ReactTestRenderer | null = null;
  await ReactTestRenderer.act(async () => {
    tree = ReactTestRenderer.create(
      <AttachmentBar items={items} onRemove={onRemove} disabled={disabled} />,
    );
  });
  return tree!;
}

describe('attachmentMeta', () => {
  it('就绪显示大小，上传中显示百分比，完成标注已附加', () => {
    expect(attachmentMeta(item())).toBe('2 KB');
    expect(attachmentMeta(item({ state: 'uploading', progress: 0.4 }))).toBe(
      '上传中 40%',
    );
    expect(attachmentMeta(item({ state: 'done', progress: 1 }))).toBe(
      '2 KB · 已附加',
    );
  });

  it('失败显示码表里的整句', () => {
    expect(attachmentMeta(item({ state: 'failed', error: 'upload_too_large' }))).toContain(
      '文件超出大小上限',
    );
  });
});

describe('AttachmentBar', () => {
  it('空列表不占位', async () => {
    const tree = await render([]);
    expect(tree.root.findAll(node => node.props.testID === 'attachment-bar')).toHaveLength(0);
  });

  it('渲染文件名、大小与上传进度', async () => {
    const tree = await render([
      item(),
      item({ key: 'k2', name: '日志.txt', size: 1024, state: 'uploading', progress: 0.65 }),
    ]);
    expect(texts(tree)).toEqual(
      expect.arrayContaining(['报告.pdf', '2 KB', '日志.txt', '上传中 65%']),
    );
  });

  it('点删除把 key 交回调用方', async () => {
    const onRemove = jest.fn();
    const tree = await render([item()], onRemove);
    const button = tree.root.find(
      node =>
        node.props.testID === 'attachment-remove-k1' &&
        typeof node.props.onPress === 'function',
    );
    await ReactTestRenderer.act(async () => {
      button.props.onPress();
    });
    expect(onRemove).toHaveBeenCalledWith('k1');
  });

  it('上传中的附件删不掉', async () => {
    const onRemove = jest.fn();
    const tree = await render([item({ state: 'uploading', progress: 0.2 })], onRemove);
    const button = tree.root.find(
      node =>
        node.props.testID === 'attachment-remove-k1' &&
        typeof node.props.onPress === 'function',
    );
    expect(button.props.disabled).toBe(true);
  });
});
