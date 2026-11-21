/**
 * [INPUT]: 依赖 api/workspace 的四个协议方法、diff 纯函数与错误映射，用桩客户端代替设备。
 * [OUTPUT]: 覆盖请求参数、响应校验、非 git 归一、diff 行数统计 / hunk 行号与截断处理。
 * [POS]: P7 的协议回归；样本形状取自 docs/UI-REFACTOR-PLAN.md §P7 的协议表。
 * [PROTOCOL]: diff 只回原始文本，`+N −M` 与行号必须由客户端算出来。
 */

import { ApiError } from '../src/api/http';
import type { WorkspaceClient } from '../src/api/workspace';
import {
  OPERATION_MARK,
  OPERATION_TEXT,
  baseName,
  changesWorkspace,
  countDiffLines,
  describeDownloadFailure,
  describeWorkspaceError,
  diffWorkspace,
  listWorkspace,
  parentSegments,
  parseDiffHunks,
  readWorkspace,
  relativePath,
} from '../src/api/workspace';

const SESSION = '8536ba0b-9f69-424d-a62f-0289b1ae4bf7';

interface FakeClient {
  request: jest.Mock;
}

function fakeClient(result: unknown): FakeClient {
  return { request: jest.fn(async () => result) };
}

function asWorkspaceClient(fake: FakeClient): WorkspaceClient {
  return fake as unknown as WorkspaceClient;
}

/* ---------------- diff 统计 ---------------- */

const STANDARD_DIFF = [
  'diff --git a/src/a.ts b/src/a.ts',
  'index 1111111..2222222 100644',
  '--- a/src/a.ts',
  '+++ b/src/a.ts',
  '@@ -1,3 +1,4 @@ const a = 1;',
  ' const a = 1;',
  '-const b = 2;',
  '+const b = 3;',
  '+const c = 4;',
  ' export default a;',
  '',
].join('\n');

describe('countDiffLines', () => {
  it('普通 diff 只数 + / - 行，排除 +++ / --- 文件头', () => {
    expect(countDiffLines(STANDARD_DIFF)).toEqual({ added: 2, removed: 1 });
  });

  it('只有新增', () => {
    const diff = ['@@ -0,0 +1,2 @@', '+a', '+b', ''].join('\n');
    expect(countDiffLines(diff)).toEqual({ added: 2, removed: 0 });
  });

  it('只有删除', () => {
    const diff = ['@@ -1,2 +0,0 @@', '-a', '-b', ''].join('\n');
    expect(countDiffLines(diff)).toEqual({ added: 0, removed: 2 });
  });

  it('二进制 diff 没有 hunk，统计为 0', () => {
    const diff = 'Binary files a/logo.png and b/logo.png differ\n';
    expect(countDiffLines(diff)).toEqual({ added: 0, removed: 0 });
  });

  it('只有文件头、没有 hunk 时仍然是 0', () => {
    const diff = ['--- a/empty.txt', '+++ b/empty.txt', ''].join('\n');
    expect(countDiffLines(diff)).toEqual({ added: 0, removed: 0 });
  });

  it('空字符串返回 0 / 0', () => {
    expect(countDiffLines('')).toEqual({ added: 0, removed: 0 });
  });

  it('CRLF 换行不影响统计', () => {
    const diff = '@@ -1 +1 @@\r\n-a\r\n+b\r\n';
    expect(countDiffLines(diff)).toEqual({ added: 1, removed: 1 });
  });
});

/* ---------------- hunk 解析 ---------------- */

describe('parseDiffHunks', () => {
  it('按 @@ 头切分，并从 a / c 起算新旧行号', () => {
    const hunks = parseDiffHunks(STANDARD_DIFF);
    expect(hunks).toHaveLength(1);
    expect(hunks[0].header).toBe('@@ -1,3 +1,4 @@ const a = 1;');
    expect(hunks[0].lines).toEqual([
      { type: 'ctx', text: 'const a = 1;', oldLine: 1, newLine: 1 },
      { type: 'del', text: 'const b = 2;', oldLine: 2 },
      { type: 'add', text: 'const b = 3;', newLine: 2 },
      { type: 'add', text: 'const c = 4;', newLine: 3 },
      { type: 'ctx', text: 'export default a;', oldLine: 3, newLine: 4 },
    ]);
  });

  it('支持省略行数的单行 hunk 头', () => {
    const diff = ['@@ -7 +9 @@', '-old', '+new', ''].join('\n');
    const hunks = parseDiffHunks(diff);
    expect(hunks[0].header).toBe('@@ -7 +9 @@');
    expect(hunks[0].lines[0]).toEqual({ type: 'del', text: 'old', oldLine: 7 });
    expect(hunks[0].lines[1]).toEqual({ type: 'add', text: 'new', newLine: 9 });
  });

  it('多个 hunk 各自独立计数', () => {
    const diff = [
      '@@ -1,1 +1,1 @@',
      '-a',
      '+b',
      '@@ -10,1 +10,1 @@',
      '-c',
      '+d',
      '',
    ].join('\n');
    const hunks = parseDiffHunks(diff);
    expect(hunks).toHaveLength(2);
    expect(hunks[1].lines[0]).toEqual({ type: 'del', text: 'c', oldLine: 10 });
    expect(hunks[1].lines[1]).toEqual({ type: 'add', text: 'd', newLine: 10 });
  });

  it('二进制 / 无 hunk 返回空数组', () => {
    expect(
      parseDiffHunks('Binary files a/x.bin and b/x.bin differ\n'),
    ).toEqual([]);
    expect(parseDiffHunks('')).toEqual([]);
  });

  it('截断的 diff 按已读到的部分解析', () => {
    const truncated = ['@@ -3,4 +3,5 @@', ' ctx', '-del', '+add', '+add'].join(
      '\n',
    );
    const hunks = parseDiffHunks(truncated);
    expect(hunks).toHaveLength(1);
    expect(hunks[0].lines.map(line => line.type)).toEqual([
      'ctx',
      'del',
      'add',
      'add',
    ]);
    expect(hunks[0].lines[3]).toEqual({
      type: 'add',
      text: 'add',
      newLine: 5,
    });
  });

  it('跳过 \\ No newline at end of file 且不占行号', () => {
    const diff = [
      '@@ -1,1 +1,1 @@',
      '-a',
      '\\ No newline at end of file',
      '+b',
      '\\ No newline at end of file',
      '',
    ].join('\n');
    const hunks = parseDiffHunks(diff);
    expect(hunks[0].lines).toEqual([
      { type: 'del', text: 'a', oldLine: 1 },
      { type: 'add', text: 'b', newLine: 1 },
    ]);
  });

  it('上下文行内容为空也不会被误判成 hunk 结束', () => {
    const diff = ['@@ -1,2 +1,2 @@', ' ', '-x', '+y', ''].join('\n');
    const hunks = parseDiffHunks(diff);
    expect(hunks[0].lines[0]).toEqual({
      type: 'ctx',
      text: '',
      oldLine: 1,
      newLine: 1,
    });
    expect(hunks[0].lines[1]).toEqual({ type: 'del', text: 'x', oldLine: 2 });
    expect(hunks[0].lines[2]).toEqual({ type: 'add', text: 'y', newLine: 2 });
  });
});

/* ---------------- list ---------------- */

describe('listWorkspace', () => {
  it('根目录只传 sessionId', async () => {
    const fake = fakeClient({
      path: '/data/dev/demo',
      entries: [],
      nextOffset: 0,
    });
    const listing = await listWorkspace(asWorkspaceClient(fake), {
      sessionId: SESSION,
    });

    expect(fake.request).toHaveBeenCalledWith('_monkeyai/workspace/list', {
      sessionId: SESSION,
    });
    expect(listing.nextOffset).toBeNull();
  });

  it('path 与 offset 原样带上，0 不传', async () => {
    const fake = fakeClient({
      path: '/data/dev/demo/src',
      entries: [{ name: 'a.ts', path: '/data/dev/demo/src/a.ts', kind: 'file' }],
      nextOffset: 500,
    });
    const listing = await listWorkspace(asWorkspaceClient(fake), {
      sessionId: SESSION,
      path: '/data/dev/demo/src',
      offset: 500,
    });

    expect(fake.request).toHaveBeenCalledWith('_monkeyai/workspace/list', {
      sessionId: SESSION,
      path: '/data/dev/demo/src',
      offset: 500,
    });
    expect(listing.entries[0].kind).toBe('file');
    expect(listing.nextOffset).toBe(500);

    await listWorkspace(asWorkspaceClient(fake), {
      sessionId: SESSION,
      offset: 0,
    });
    expect(fake.request).toHaveBeenLastCalledWith('_monkeyai/workspace/list', {
      sessionId: SESSION,
    });
  });

  it('丢掉坏条目，保留合法条目', async () => {
    const fake = fakeClient({
      path: '/',
      entries: [
        { name: 'ok', path: '/ok', kind: 'file' },
        { name: 'bad', path: '/bad', kind: 'socket' },
        { name: 'no-path', kind: 'file' },
      ],
      nextOffset: null,
    });
    const listing = await listWorkspace(asWorkspaceClient(fake), {
      sessionId: SESSION,
    });
    expect(listing.entries).toEqual([
      { name: 'ok', path: '/ok', kind: 'file' },
    ]);
  });

  it('缺 sessionId 直接报 invalid_request，不发请求', async () => {
    const fake = fakeClient({});
    await expect(
      listWorkspace(asWorkspaceClient(fake), { sessionId: '' }),
    ).rejects.toMatchObject({ code: 'invalid_request' });
    expect(fake.request).not.toHaveBeenCalled();
  });

  it('entries 不是数组时报 invalid_response', async () => {
    const fake = fakeClient({ path: '/', entries: null });
    await expect(
      listWorkspace(asWorkspaceClient(fake), { sessionId: SESSION }),
    ).rejects.toBeInstanceOf(ApiError);
  });
});

/* ---------------- read ---------------- */

describe('readWorkspace', () => {
  it('文本文件原样返回 content（空串保留）', async () => {
    const fake = fakeClient({
      path: 'a.ts',
      kind: 'text',
      content: '',
    });
    const file = await readWorkspace(asWorkspaceClient(fake), {
      sessionId: SESSION,
      path: 'a.ts',
    });
    expect(fake.request).toHaveBeenCalledWith('_monkeyai/workspace/read', {
      sessionId: SESSION,
      path: 'a.ts',
    });
    expect(file).toEqual({ path: 'a.ts', kind: 'text', content: '' });
  });

  it('unavailable 带上 reason', async () => {
    const fake = fakeClient({ path: 'a.png', kind: 'unavailable', reason: 'binary' });
    const file = await readWorkspace(asWorkspaceClient(fake), {
      sessionId: SESSION,
      path: 'a.png',
    });
    expect(file.kind).toBe('unavailable');
    expect(file.reason).toBe('binary');
  });

  it('image 带上 imageUrl', async () => {
    const fake = fakeClient({
      path: 'a.png',
      kind: 'image',
      imageUrl: 'http://device/files/a.png',
    });
    const file = await readWorkspace(asWorkspaceClient(fake), {
      sessionId: SESSION,
      path: 'a.png',
    });
    // 服务端仍可能返回 image（旧版本/小图），解析时归到 linkUrl 上
    expect(file.linkUrl).toBe('http://device/files/a.png');
  });

  it('未知 kind 报 invalid_response', async () => {
    const fake = fakeClient({ path: 'a', kind: 'video' });
    await expect(
      readWorkspace(asWorkspaceClient(fake), {
        sessionId: SESSION,
        path: 'a',
      }),
    ).rejects.toMatchObject({ code: 'invalid_response' });
  });

  it('缺 path 报 invalid_request', async () => {
    const fake = fakeClient({});
    await expect(
      readWorkspace(asWorkspaceClient(fake), { sessionId: SESSION, path: '' }),
    ).rejects.toMatchObject({ code: 'invalid_request' });
  });
});

/* ---------------- changes ---------------- */

describe('changesWorkspace', () => {
  it('解析文件列表与 renamed 的 previousPath', async () => {
    const fake = fakeClient({
      git: true,
      files: [
        { path: 'src/a.ts', operation: 'updated', staged: false },
        {
          path: 'src/b.ts',
          previousPath: 'src/old-b.ts',
          operation: 'renamed',
          staged: true,
        },
      ],
    });
    const changes = await changesWorkspace(asWorkspaceClient(fake), {
      sessionId: SESSION,
    });
    expect(fake.request).toHaveBeenCalledWith(
      '_monkeyai/workspace/changes',
      { sessionId: SESSION },
    );
    expect(changes.git).toBe(true);
    expect(changes.files).toEqual([
      { path: 'src/a.ts', operation: 'updated', staged: false },
      {
        path: 'src/b.ts',
        previousPath: 'src/old-b.ts',
        operation: 'renamed',
        staged: true,
      },
    ]);
  });

  it('非 git 目录保留 git:false，并清掉任何残留文件', async () => {
    const fake = fakeClient({
      git: false,
      files: [{ path: 'a.ts', operation: 'updated' }],
    });
    const changes = await changesWorkspace(asWorkspaceClient(fake), {
      sessionId: SESSION,
    });
    expect(changes).toEqual({ git: false, files: [] });
  });

  it('git 不是布尔值时报 invalid_response', async () => {
    const fake = fakeClient({ git: 'yes', files: [] });
    await expect(
      changesWorkspace(asWorkspaceClient(fake), { sessionId: SESSION }),
    ).rejects.toMatchObject({ code: 'invalid_response' });
  });

  it('未知 operation 报 invalid_response', async () => {
    const fake = fakeClient({
      git: true,
      files: [{ path: 'a.ts', operation: 'merged', staged: false }],
    });
    await expect(
      changesWorkspace(asWorkspaceClient(fake), { sessionId: SESSION }),
    ).rejects.toMatchObject({ code: 'invalid_response' });
  });
});

/* ---------------- diff ---------------- */

describe('diffWorkspace', () => {
  it('原始文本逐字节保留，truncated / untracked 透传', async () => {
    const fake = fakeClient({
      path: 'src/a.ts',
      diff: STANDARD_DIFF,
      truncated: true,
      untracked: false,
    });
    const result = await diffWorkspace(asWorkspaceClient(fake), {
      sessionId: SESSION,
      path: 'src/a.ts',
    });

    expect(fake.request).toHaveBeenCalledWith('_monkeyai/workspace/diff', {
      sessionId: SESSION,
      path: 'src/a.ts',
    });
    expect(result.diff).toBe(STANDARD_DIFF);
    expect(result.truncated).toBe(true);
    expect(result.untracked).toBe(false);
  });

  it('缺省时 truncated / untracked 都是 false', async () => {
    const fake = fakeClient({ path: 'a.ts', diff: '' });
    const result = await diffWorkspace(asWorkspaceClient(fake), {
      sessionId: SESSION,
      path: 'a.ts',
    });
    expect(result).toEqual({
      path: 'a.ts',
      diff: '',
      truncated: false,
      untracked: false,
    });
  });

  it('diff 不是字符串时报 invalid_response', async () => {
    const fake = fakeClient({ path: 'a.ts', diff: null });
    await expect(
      diffWorkspace(asWorkspaceClient(fake), { sessionId: SESSION, path: 'a.ts' }),
    ).rejects.toMatchObject({ code: 'invalid_response' });
  });
});

/* ---------------- 文案与路径 ---------------- */

describe('文案与路径工具', () => {
  it('改动类型有单字标记与中文', () => {
    expect(OPERATION_MARK.created).toBe('A');
    expect(OPERATION_MARK.updated).toBe('M');
    expect(OPERATION_TEXT.deleted()).toBe('删除');
  });

  it('兼容两种分隔符取文件名与父目录', () => {
    expect(baseName('/data/dev/a.ts')).toBe('a.ts');
    expect(baseName('C:\\work\\src\\a.ts')).toBe('a.ts');
    expect(baseName('C:\\work\\src\\')).toBe('src');
    expect(parentSegments('C:\\work\\src\\a.ts')).toEqual(['C:', 'work', 'src']);
    expect(parentSegments('a.ts')).toEqual([]);
  });

  it('相对工作目录显示：剥掉相同前缀', () => {
    const cwd = '/data/dev/projects/ct/inno/monkeyai-app';
    expect(relativePath(`${cwd}/App.tsx`, cwd)).toBe('App.tsx');
    expect(relativePath(`${cwd}/src/components/markdown/Render.tsx`, cwd)).toBe(
      'src/components/markdown/Render.tsx',
    );
    // cwd 带尾斜杠也能匹配
    expect(relativePath(`${cwd}/src/a.ts`, `${cwd}/`)).toBe('src/a.ts');
  });

  it('Windows 路径按反斜杠前缀切，大小写不同也算同一个目录', () => {
    expect(relativePath('C:\\work\\src\\a.ts', 'C:\\work')).toBe('src\\a.ts');
    expect(relativePath('C:\\WORK\\src\\a.ts', 'C:\\work')).toBe('src\\a.ts');
    // 原样保留原分隔符，不把 Windows 路径改写成 / 风格
    expect(relativePath('C:\\work\\src\\a.ts', 'C:/work')).toBe('src\\a.ts');
  });

  it('不在工作目录下、或没有 cwd 时原样返回', () => {
    const outside = '/tmp/other/a.ts';
    expect(relativePath(outside, '/data/dev/app')).toBe(outside);
    expect(relativePath(outside, null)).toBe(outside);
    expect(relativePath(outside, '')).toBe(outside);
  });

  it('前缀只是字符串相同、实际是别的目录时不能误切', () => {
    // /data/app2 不在 /data/app 之下
    expect(relativePath('/data/app2/a.ts', '/data/app')).toBe('/data/app2/a.ts');
    // 路径就是 cwd 本身时用末段当名字
    expect(relativePath('/data/app', '/data/app')).toBe('app');
  });

  it('错误码映射成中文，未知错误保留 message', () => {
    expect(
      describeWorkspaceError(new ApiError('permission_denied', 200, 'denied')),
    ).toBe('没有读取该目录的权限');
    expect(describeWorkspaceError({ code: 'acp_not_connected' })).toBe(
      '设备连接已断开',
    );
    expect(describeWorkspaceError(new Error('设备说了句话'))).toBe(
      '设备说了句话',
    );
    expect(describeWorkspaceError(null)).toBe('读取工作区失败');
  });

  it('下载失败保留原始报错，便于定位', () => {
    const failure = describeDownloadFailure(
      'download',
      new Error('A TS error occurred: socket closed'),
    );
    expect(failure).toContain('无法开始下载');
    expect(failure).toContain('A TS error occurred: socket closed');
    expect(describeDownloadFailure('link', 'boom')).toContain('boom');
  });
});
