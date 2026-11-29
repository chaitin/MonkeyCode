/**
 * [INPUT]: 依赖 WorkspaceScreen、store/sessions 的注入点与三个新组件，用桩客户端代替设备。
 * [OUTPUT]: 覆盖头部路径、文件树展开 / 预览、变更摘要、按需 diff、非 git 空态与禁用页签。
 * [POS]: P7 工作区页的交互回归；不连真实设备、不碰网络。
 * [PROTOCOL]: 变更段只在文件块第一次展开时请求 workspace/diff（首个文件自动展开）。
 */

import React from 'react';
import { View } from 'react-native';
import ReactTestRenderer from 'react-test-renderer';

import type { AcpClient, SessionService } from '../src/services';
import WorkspaceScreen, {
  middleEllipsis,
  WorkspacePreviewSheet,
} from '../src/screens/WorkspaceScreen';
import { closeSheet, resetSheetsForTests, useSheetRequest } from '../src/store/sheets';
import { ModelService } from '../src/session/models';
import { SessionWriter } from '../src/session/writer';
import {
  resetSessionsForTests,
  setSessionRuntimeDeps,
} from '../src/store/sessions';
// 工作区页自己算安全区（整屏页面没有 AppHeader）
jest.mock('react-native-safe-area-context', () =>
  require('react-native-safe-area-context/jest/mock').default,
);
jest.mock('../src/ui/toast', () => ({ showToast: jest.fn() }));
jest.mock('../src/lib/id', () => ({ uuidV4: () => 'preview-test-id' }));
jest.mock('../src/native/file-transfer', () => ({
  cacheRemoteImage: jest.fn(async (name: string) => 'file:///cache/' + name),
}));

const MACHINE = '82bd4951-1fee-4689-aed4-6e57de26567a';
const SESSION = '8536ba0b-9f69-424d-a62f-0289b1ae4bf7';
const CWD = '/data/dev/demo-app';

const ROOT_LISTING = {
  path: CWD,
  entries: [
    { name: 'src', path: 'src', kind: 'directory' },
    { name: 'README.md', path: 'README.md', kind: 'file' },
    { name: 'logo.png', path: 'logo.png', kind: 'file' },
    { name: 'missing.ts', path: 'missing.ts', kind: 'file' },
  ],
  nextOffset: 0,
};

const SRC_LISTING = {
  path: 'src',
  entries: [
    { name: 'a.ts', path: 'src/a.ts', kind: 'file' },
    { name: 'b.ts', path: 'src/b.ts', kind: 'file' },
  ],
  nextOffset: 0,
};

const DIFF_A = [
  '@@ -1,1 +1,2 @@',
  '-old',
  '+new',
  '+more',
  '',
].join('\n');
const DIFF_B = ['@@ -0,0 +1,1 @@', '+hello', ''].join('\n');

type Handler = (params: Record<string, unknown>) => unknown;

interface Fixture {
  list?: unknown | Handler;
  stat?: unknown | Handler;
  read?: unknown | Handler;
  link?: unknown | Handler;
  changes?: unknown | Handler;
  diff?: unknown | Handler;
}

function resolve(source: unknown | Handler, params: Record<string, unknown>): unknown {
  const value = typeof source === 'function' ? (source as Handler)(params) : source;
  if (value instanceof Error) throw value;
  return value;
}

function fakeClient(fixture: Fixture): AcpClient {
  return {
    connect: jest.fn(async () => undefined),
    disconnect: jest.fn(async () => undefined),
    phase: () => 'ready',
    reason: () => undefined,
    state: () => ({ machineId: MACHINE, phase: 'ready' }),
    capabilities: () => ({}),
    request: jest.fn(async (method: string, params: unknown) => {
      const args = (params ?? {}) as Record<string, unknown>;
      switch (method) {
        case '_monkeyai/workspace/list':
          return resolve(fixture.list, args);
        case '_monkeyai/workspace/stat':
          return resolve(fixture.stat, args);
        case '_monkeyai/workspace/read':
          return resolve(fixture.read, args);
        case '_monkeyai/workspace/link':
          return resolve(fixture.link, args);
        case '_monkeyai/workspace/changes':
          return resolve(fixture.changes, args);
        case '_monkeyai/workspace/diff':
          return resolve(fixture.diff, args);
        default:
          throw new Error(`未预期的方法 ${method}`);
      }
    }) as unknown as AcpClient['request'],
    on: () => () => undefined,
    onServerRequest: () => () => undefined,
    respond: () => undefined,
    cancelServerRequest: () => undefined,
  };
}

function stubService(): SessionService {
  return {
    list: jest.fn(async () => []),
    load: jest.fn(async () => ({ currentModeId: 'auto', availableModes: [] })),
    setMode: jest.fn(async () => 'auto'),
    history: jest.fn(async () => ({
      messages: [],
      toolCalls: {},
      olderCursor: null,
      newerCursor: null,
      eventSeq: 0,
    })),
    older: jest.fn(async () => ({
      messages: [],
      toolCalls: {},
      olderCursor: null,
    })),
    newer: jest.fn(async () => ({
      messages: [],
      toolCalls: {},
      newerCursor: null,
    })),
  };
}

let client: AcpClient;

function install(fixture: Fixture): AcpClient {
  client = fakeClient(fixture);
  setSessionRuntimeDeps({
    createClient: () => client,
    createService: () => stubService(),
    createWriter: () => new SessionWriter({ client }),
    createModels: () => new ModelService({ client }),
  });
  return client;
}

let tree: ReactTestRenderer.ReactTestRenderer | null = null;

async function flush(): Promise<void> {
  for (let index = 0; index < 10; index += 1) await Promise.resolve();
}

function PreviewHost() {
  const request = useSheetRequest();
  return request?.kind === 'workspace-preview'
    ? <WorkspacePreviewSheet key={request.path} request={request} onClose={closeSheet} />
    : null;
}

async function render(): Promise<ReactTestRenderer.ReactTestRenderer> {
  await ReactTestRenderer.act(async () => {
    tree = ReactTestRenderer.create(
      <View><WorkspaceScreen
        machineId={MACHINE}
        sessionId={SESSION}
        cwd={CWD}
        onBack={jest.fn()}
      /><PreviewHost /></View>,
    );
    await flush();
  });
  return tree!;
}

/** 找可点击节点：Pressable 的 testID 会落在内层 host View 上。 */
function clickable(
  rendered: ReactTestRenderer.ReactTestRenderer,
  testID: string,
): ReactTestRenderer.ReactTestInstance {
  const node = rendered.root.findAll(
    candidate =>
      candidate.props.testID === testID &&
      typeof candidate.props.onPress === 'function',
  )[0];
  if (!node) throw new Error(`找不到可点击节点 ${testID}`);
  return node;
}

async function tap(
  rendered: ReactTestRenderer.ReactTestRenderer,
  testID: string,
): Promise<void> {
  await ReactTestRenderer.act(async () => {
    clickable(rendered, testID).props.onPress();
    await flush();
  });
}

function flatten(value: unknown, out: string[]): void {
  if (typeof value === 'string') {
    out.push(value);
    return;
  }
  if (typeof value === 'number') {
    out.push(String(value));
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) flatten(item, out);
  }
}

function texts(rendered: ReactTestRenderer.ReactTestRenderer): string[] {
  const out: string[] = [];
  for (const node of rendered.root.findAllByType('Text' as never)) {
    flatten(node.props.children, out);
  }
  return out;
}

/**
 * 整棵渲染树的文本拼成一串。
 *
 * 代码着色后一行会拆成多个 <Text> 片段，逐节点断言只会拿到碎片，
 * 所以「出现了这段代码」这类断言改用整串包含。
 */
function contentText(rendered: ReactTestRenderer.ReactTestRenderer): string {
  const walk = (value: unknown): string => {
    if (typeof value === 'string') return value;
    if (typeof value === 'number') return String(value);
    if (Array.isArray(value)) return value.map(walk).join('');
    if (value && typeof value === 'object' && 'children' in value) {
      return walk((value as { children?: unknown }).children);
    }
    return '';
  };
  return walk(rendered.toJSON());
}

function has(
  rendered: ReactTestRenderer.ReactTestRenderer,
  testID: string,
): boolean {
  return rendered.root.findAll(node => node.props.testID === testID).length > 0;
}

function calls(method: string): Array<Record<string, unknown>> {
  return (client.request as jest.Mock).mock.calls
    .filter(([name]) => name === method)
    .map(([, params]) => params as Record<string, unknown>);
}

beforeEach(() => {
  resetSheetsForTests();
  resetSessionsForTests();
  jest.clearAllMocks();
});

afterEach(() => {
  if (tree) {
    ReactTestRenderer.act(() => tree?.unmount());
    tree = null;
  }
  resetSessionsForTests();
  setSessionRuntimeDeps(null);
});

/* ---------------- 纯函数 ---------------- */

describe('路径展示纯函数', () => {
  it('短路径原样显示，长路径省略中间并保留尾部', () => {
    expect(middleEllipsis('/work/app', 46)).toBe('/work/app');
    const long = '/Users/someone/projects/very/long/path/monkeyai-app';
    const shown = middleEllipsis(long, 30);
    expect(shown).toHaveLength(30);
    expect(shown).toContain('…');
    expect(shown.endsWith('monkeyai-app')).toBe(true);
  });
});

/* ---------------- 文件段 ---------------- */

describe('文件段', () => {
  function fileFixture(overrides: Partial<Fixture> = {}): Fixture {
    return {
      list: (params: Record<string, unknown>) =>
        params.path === 'src' ? SRC_LISTING : ROOT_LISTING,
      /*
        stat 决定取数通道：图片与超过 512 KiB 的文本都走 link，正文不进 ACP。
        拿不到 stat 时按格式判断，所以这里给一个正常的小文本返回值兜底。
      */
      stat: (params: Record<string, unknown>) => {
        const path = params.path as string;
        if (path === 'missing.ts') return { path, exists: false, size: 0, mtimeMs: 0 };
        return { path, exists: true, size: 1024, mtimeMs: 0 };
      },
      link: (params: Record<string, unknown>) => ({
        url: `http://device/files/${String(params.path)}`,
        expires_in: 300,
        expires_at: new Date(Date.now() + 300_000).toISOString(),
      }),
      read: (params: Record<string, unknown>) => {
        const path = params.path as string;
        if (path === 'logo.png') {
          // 新路径下图片走 link，read 不该被调用；留着是为了兜旧服务端
          return {
            path,
            kind: 'image',
            imageUrl: 'http://device/files/logo.png',
          };
        }
        if (path === 'missing.ts') {
          return { path, kind: 'unavailable', reason: 'missing' };
        }
        if (path === 'README.md') {
          return {
            path,
            kind: 'markdown',
            content: '# 标题\n\n正文 **加粗**。',
          };
        }
        return { path, kind: 'text', content: 'const a = 1;\nconst b = 2;' };
      },
      changes: { git: false, files: [] },
      ...overrides,
    };
  }

  it('头部显示标题与 cwd，文件树渲染根目录', async () => {
    install(fileFixture());
    const rendered = await render();

    expect(texts(rendered)).toEqual(
      expect.arrayContaining(['工作区', CWD, 'src', 'README.md', 'logo.png']),
    );
    expect(has(rendered, 'workspace-tab-files')).toBe(true);
    expect(has(rendered, 'workspace-tab-changes')).toBe(true);
  });

  it('点文件后请求 read，并按行渲染代码与行号', async () => {
    install(fileFixture());
    const rendered = await render();

    await tap(rendered, 'file-tree-entry-src');
    expect(has(rendered, 'workspace-code')).toBe(false);
    await tap(rendered, 'file-tree-entry-src/a.ts');
    expect(has(rendered, 'workspace-preview-sheet')).toBe(true);

    expect(calls('_monkeyai/workspace/read')).toEqual([
      { sessionId: SESSION, path: 'src/a.ts' },
    ]);
    expect(has(rendered, 'workspace-code')).toBe(true);
    expect(texts(rendered)).toEqual(expect.arrayContaining(['1', '2']));
    const content = contentText(rendered);
    expect(content).toContain('const a = 1;');
    expect(content).toContain('const b = 2;');
    await tap(rendered, 'workspace-preview-close');
    expect(has(rendered, 'workspace-code')).toBe(false);
    expect(has(rendered, 'file-tree-entry-src/a.ts')).toBe(true);
  });

  it('展开目录时带上 path 再列一页', async () => {
    install(fileFixture());
    const rendered = await render();

    await tap(rendered, 'file-tree-entry-src');

    expect(calls('_monkeyai/workspace/list')).toEqual(
      expect.arrayContaining([
        { sessionId: SESSION },
        { sessionId: SESSION, path: 'src' },
      ]),
    );
    expect(texts(rendered)).toEqual(expect.arrayContaining(['a.ts', 'b.ts']));
  });

  it('Markdown 默认渲染文档，切到源码显示行号且互不串台', async () => {
    install(fileFixture());
    const rendered = await render();

    await tap(rendered, 'file-tree-entry-README.md');
    // 预览是默认形态：标题渲染成文字，不再出现 Markdown 记号
    expect(has(rendered, 'workspace-markdown-preview')).toBe(true);
    expect(has(rendered, 'workspace-code-lines')).toBe(false);
    expect(has(rendered, 'workspace-view-preview')).toBe(true);
    expect(contentText(rendered)).toContain('正文');
    expect(contentText(rendered)).not.toContain('# 标题');

    await tap(rendered, 'workspace-view-source');
    expect(has(rendered, 'workspace-code-lines')).toBe(true);
    expect(has(rendered, 'workspace-markdown-preview')).toBe(false);
    expect(contentText(rendered)).toContain('# 标题');
    // 源码下才有字号与换行控件
    expect(texts(rendered)).toEqual(expect.arrayContaining(['A−', 'A+']));

    // 非 Markdown 文本没有切换器，直接是源码
    await tap(rendered, 'workspace-preview-close');
    await tap(rendered, 'file-tree-entry-src');
    await tap(rendered, 'file-tree-entry-src/b.ts');
    expect(has(rendered, 'workspace-view-preview')).toBe(false);
    expect(has(rendered, 'workspace-code-lines')).toBe(true);
  });

  it('老执行端把 .md 报成 text 时仍按文档预览', async () => {
    // 服务端只把 .md / .markdown 标成 markdown，旧版本可能整类报 text
    install(fileFixture({
      read: (params: Record<string, unknown>) => params.path === 'README.md'
        ? { path: 'README.md', kind: 'text', content: '# 标题' }
        : { path: params.path, kind: 'text', content: 'x' },
    }));
    const rendered = await render();

    await tap(rendered, 'file-tree-entry-README.md');
    expect(has(rendered, 'workspace-markdown-preview')).toBe(true);
    expect(has(rendered, 'workspace-code-lines')).toBe(false);
  });

  it('图片走 imageUrl，不可预览按 reason 出中文', async () => {
    install(fileFixture());
    const rendered = await render();

    await tap(rendered, 'file-tree-entry-logo.png');
    const image = rendered.root.findAll(
      node => node.props.source?.uri === 'file:///cache/logo.png',
    )[0];
    expect(image).toBeDefined();
    expect(has(rendered, 'workspace-code-image')).toBe(true);
    await tap(rendered, 'workspace-preview-close');

    await tap(rendered, 'file-tree-entry-missing.ts');
    expect(texts(rendered)).toEqual(
      expect.arrayContaining(['文件不存在或已被删除']),
    );
  });

  it('目录加载失败显示错误与重试，不显示空白树', async () => {
    install(fileFixture({ list: new Error('设备离线') }));
    const rendered = await render();

    expect(has(rendered, 'workspace-tree-error')).toBe(true);
    expect(texts(rendered)).toEqual(expect.arrayContaining(['设备离线']));
    expect(has(rendered, 'workspace-tree-retry')).toBe(true);
  });

  it('空目录显示专门空态', async () => {
    install(
      fileFixture({
        list: { path: CWD, entries: [], nextOffset: 0 },
      }),
    );
    const rendered = await render();
    expect(has(rendered, 'workspace-tree-empty')).toBe(true);
    expect(texts(rendered)).toEqual(expect.arrayContaining(['这个目录是空的']));
  });
});

/* ---------------- 变更段 ---------------- */

describe('变更段', () => {
  function changesFixture(overrides: Partial<Fixture> = {}): Fixture {
    return {
      list: ROOT_LISTING,
      read: { path: 'src/a.ts', kind: 'text', content: 'x' },
      changes: {
        git: true,
        files: [
          { path: 'src/a.ts', operation: 'updated', staged: false },
          { path: 'src/b.ts', operation: 'created', staged: false },
        ],
      },
      diff: (params: Record<string, unknown>) => ({
        path: params.path,
        diff: params.path === 'src/a.ts' ? DIFF_A : DIFF_B,
        truncated: false,
        untracked: params.path === 'src/b.ts',
      }),
      ...overrides,
    };
  }

  it('切到变更后显示摘要，首个文件自动展开并统计', async () => {
    install(changesFixture());
    const rendered = await render();

    await tap(rendered, 'workspace-tab-changes');

    expect(texts(rendered)).toEqual(
      expect.arrayContaining([
        '2 个文件',
        '已修改',
        '+2',
        '−1',
        '已统计 1/2',
      ]),
    );
    // 只请求了自动展开的第一个文件
    expect(calls('_monkeyai/workspace/diff')).toEqual([
      { sessionId: SESSION, path: 'src/a.ts' },
    ]);
    expect(texts(rendered)).toEqual(
      expect.arrayContaining(['new', 'more', 'old']),
    );
  });

  it('变更行显示相对工作目录的路径，不带绝对前缀', async () => {
    // 服务端给的是绝对路径（实测就是这样），界面要剥掉 cwd 那一截
    install(
      changesFixture({
        changes: {
          git: true,
          files: [
            {
              path: `${CWD}/src/a.ts`,
              operation: 'updated',
              staged: false,
            },
            {
              path: `${CWD}/src/b.ts`,
              operation: 'created',
              staged: false,
            },
          ],
        },
      }),
    );
    const rendered = await render();
    await tap(rendered, 'workspace-tab-changes');

    const all = texts(rendered);
    expect(all).toEqual(expect.arrayContaining(['src/a.ts', 'src/b.ts']));
    // 整条绝对路径不能出现在任何一行里（头部副标题只有 cwd 本身，不含尾部的 /）
    expect(all.some(text => text.includes(`${CWD}/`))).toBe(false);
  });

  it('只有第一次展开才请求 diff，收起再展开复用结果', async () => {
    install(changesFixture());
    const rendered = await render();
    await tap(rendered, 'workspace-tab-changes');

    await tap(rendered, 'workspace-change-src/b.ts');
    expect(calls('_monkeyai/workspace/diff')).toEqual([
      { sessionId: SESSION, path: 'src/a.ts' },
      { sessionId: SESSION, path: 'src/b.ts' },
    ]);
    // 两个都加载后摘要给出总增量，不再显示「已统计」
    expect(texts(rendered)).toEqual(expect.arrayContaining(['+3', '−1']));
    expect(texts(rendered)).not.toEqual(
      expect.arrayContaining(['已统计 2/2']),
    );

    await tap(rendered, 'workspace-change-src/b.ts');
    await tap(rendered, 'workspace-change-src/b.ts');
    expect(calls('_monkeyai/workspace/diff')).toHaveLength(2);
  });

  it('truncated 与 untracked 都给出提示', async () => {
    // 即使带有 untracked 标记，非空 diff 仍优先按差异展示。
    install(
      changesFixture({
        diff: (params: Record<string, unknown>) => ({
          path: params.path,
          diff: DIFF_A,
          truncated: params.path === 'src/a.ts',
          untracked: params.path === 'src/a.ts',
        }),
      }),
    );
    const rendered = await render();
    await tap(rendered, 'workspace-tab-changes');

    expect(texts(rendered)).toEqual(
      expect.arrayContaining(['diff 过长已截断', '新文件，尚未纳入 Git 跟踪']),
    );
  });

  it('展开没有补丁的未跟踪文本时直接展示文件正文', async () => {
    install(changesFixture({
      diff: { path: 'src/a.ts', diff: '', truncated: false, untracked: true },
      stat: { path: 'src/a.ts', exists: true, size: 12 },
      read: { path: 'src/a.ts', kind: 'text', content: 'const n = 1;' },
    }));
    const rendered = await render();
    await tap(rendered, 'workspace-tab-changes');
    expect(has(rendered, 'diff-source')).toBe(true);
    expect(has(rendered, 'diff-empty')).toBe(false);
    expect(contentText(rendered)).toContain('const n = 1;');
  });

  it('非 git 目录显示专门空态，而不是「没有改动」', async () => {
    install(changesFixture({ changes: { git: false, files: [] } }));
    const rendered = await render();
    await tap(rendered, 'workspace-tab-changes');

    expect(has(rendered, 'workspace-changes-nogit')).toBe(true);
    expect(texts(rendered)).toEqual(
      expect.arrayContaining(['此目录不是 git 仓库']),
    );
    expect(has(rendered, 'workspace-changes-empty')).toBe(false);
    expect(has(rendered, 'workspace-summary')).toBe(false);
  });

  it('git 仓库但没有改动时显示「工作区没有改动」', async () => {
    install(changesFixture({ changes: { git: true, files: [] } }));
    const rendered = await render();
    await tap(rendered, 'workspace-tab-changes');

    expect(has(rendered, 'workspace-changes-empty')).toBe(true);
    expect(texts(rendered)).toEqual(
      expect.arrayContaining(['工作区没有改动']),
    );
  });

  it('变更请求失败显示错误与重试', async () => {
    install(changesFixture({ changes: new Error('设备离线') }));
    const rendered = await render();
    await tap(rendered, 'workspace-tab-changes');

    expect(has(rendered, 'workspace-changes-error')).toBe(true);
    expect(texts(rendered)).toEqual(expect.arrayContaining(['设备离线']));
    expect(has(rendered, 'workspace-changes-retry')).toBe(true);
  });

  it('diff 失败可重试，重试后渲染内容', async () => {
    let failed = false;
    install(
      changesFixture({
        diff: (params: Record<string, unknown>) => {
          if (!failed) {
            failed = true;
            return new Error('读取差异失败');
          }
          return { path: params.path, diff: DIFF_A, truncated: false, untracked: false };
        },
      }),
    );
    const rendered = await render();
    await tap(rendered, 'workspace-tab-changes');

    expect(texts(rendered)).toEqual(expect.arrayContaining(['读取差异失败']));
    await tap(rendered, 'workspace-diff-retry-src/a.ts');
    expect(texts(rendered)).toEqual(expect.arrayContaining(['new']));
  });
});

/* ---------------- 页签与状态 ---------------- */

describe('页签', () => {
  it('终端页签切到终端段；设备没开终端时给出说明', async () => {
    install({
      list: ROOT_LISTING,
      changes: { git: false, files: [] },
    });
    const rendered = await render();

    await tap(rendered, 'workspace-tab-terminal');
    // 假客户端没有声明 _meta.terminal，按「没有开启终端能力」处理
    expect(has(rendered, 'workspace-files-body')).toBe(false);
    expect(has(rendered, 'workspace-terminal-unsupported')).toBe(true);
  });

  it('不展示浏览器页签', async () => {
    install({
      list: ROOT_LISTING,
      changes: { git: false, files: [] },
    });
    const rendered = await render();
    // 手机端没有内置浏览器宿主，这个入口点了也只能说「待接入」
    expect(has(rendered, 'workspace-tab-browser')).toBe(false);
  });

  it('变更页签带改动文件数', async () => {
    install({
      list: ROOT_LISTING,
      changes: {
        git: true,
        files: [
          { path: 'a.ts', operation: 'updated' },
          { path: 'b.ts', operation: 'created' },
        ],
      },
      diff: (params: Record<string, unknown>) => ({
        path: params.path,
        diff: '',
        truncated: false,
        untracked: false,
      }),
    });
    const rendered = await render();

    expect(texts(rendered)).toEqual(expect.arrayContaining(['变更', '2']));
  });

  it('返回按钮回传 onBack', async () => {
    install({ list: ROOT_LISTING, changes: { git: false, files: [] } });
    const onBack = jest.fn();
    await ReactTestRenderer.act(async () => {
      tree = ReactTestRenderer.create(
        <WorkspaceScreen
          machineId={MACHINE}
          sessionId={SESSION}
          cwd={CWD}
          onBack={onBack}
        />,
      );
      await flush();
    });

    await tap(tree!, 'workspace-back');
    expect(onBack).toHaveBeenCalledTimes(1);
  });
});
