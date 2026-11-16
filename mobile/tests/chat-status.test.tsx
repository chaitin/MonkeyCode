/** Status-strip disclosures and real protocol occupancy, including unknown/stale states. */
import React from 'react';
import ReactTestRenderer from 'react-test-renderer';
import { Clipboard, StyleSheet } from 'react-native';
import type { SessionTask } from '@monkeyai/protocol';
import { ChatStatusBar } from '../src/components/ChatStatusBar';
import { ChatStatusSheet } from '../src/components/ChatStatusSheet';
import {
  contextOccupancy,
  workspaceLabel,
  showWorkspaceRow,
  compactTaskStatus,
} from '../src/lib/chat-status';
import { installLocales } from '../src/i18n/locales';
import { setLocale } from '../src/i18n';

// 顶部两条测试直接调纯函数，需要在模块求值时就装好字典。
installLocales();
setLocale('zh-CN');
import {
  normalizeHistory,
  normalizeSessionDetails,
  normalizeSessionTasks,
  normalizeUsage,
} from '../src/session/normalize';
import { resetSheetsForTests, sheetRequest } from '../src/store/sheets';
import type { ChatStatusSnapshot } from '../src/store/chat';
import { SheetHeightContext } from '../src/ui/sheet-height';
import { SheetPanel } from '../src/ui/NativePage';
import { ScrollView } from 'react-native';

it('紧凑状态按语义分档取值，不再解析中文前缀', () => {
  expect(compactTaskStatus('running')).toBe('进行中');
  expect(compactTaskStatus('running', '4分')).toBe('进行中 · 4分');
  expect(compactTaskStatus('completed')).toBe('已完成');
  expect(compactTaskStatus('interrupted')).toBe('已中断');
  expect(compactTaskStatus('other')).toBe('');
});

it('切换语言后紧凑状态跟着变', () => {
  installLocales();
  setLocale('en-US');
  expect(compactTaskStatus('running')).toBe('Running');
  setLocale('zh-CN');
});

it('工作位置通过不同图标区分项目与目录', () => {
  expect(workspaceLabel({ projectId: 'p', projectName: '示例' }).icon).toBe('folder-kanban');
  expect(workspaceLabel({ cwd: '/repo' }).icon).toBe('folder-open');
});

jest.mock(
  'react-native-safe-area-context',
  () => require('react-native-safe-area-context/jest/mock').default,
);
jest.mock('../src/store/chat', () => ({
  useChatStatus: () => mockSnapshot,
  stopBackgroundTask: jest.fn(async () => undefined),
}));

const task: SessionTask = {
  id: 'build',
  type: 'process',
  status: 'running',
  subject: '运行导航测试',
  command: 'pnpm test navigation',
  background: true,
  startedAt: 1000,
  toolCallId: 'tool-build',
};
const plan = [
  { content: '检查实现', status: 'completed' },
  { content: '对齐交互', status: 'in_progress' },
];
let mockSnapshot: ChatStatusSnapshot;
let tree: ReactTestRenderer.ReactTestRenderer | undefined;

beforeEach(() => {
  setLocale('zh-CN');
  resetSheetsForTests();
  mockSnapshot = {
    plan,
    tasks: [task],
    usage: { contextUsed: 64000, contextWindow: 200000 },
    cwd: '/work/project',
    branch: 'codex/status-bar',
    projectId: null,
    projectName: null,
    isDefaultWorkspace: false,
    git: true,
    syncing: false,
    phase: 'ready',
    status: 'running',
    pendingInteraction: null,
  };
});
afterEach(async () => {
  if (tree) await ReactTestRenderer.act(async () => tree?.unmount());
  tree = undefined;
});

const press = (testID: string) =>
  tree!.root
    .find(
      node =>
        node.props.testID === testID &&
        typeof node.props.onPress === 'function',
    )
    .props.onPress();
const text = () =>
  tree!.root
    .findAllByType('Text' as never)
    .map(node => node.children.join(''))
    .join(' ');

it('reads ACP used/size and engine context fields without confusing cumulative tokens with occupancy', () => {
  expect(
    normalizeUsage({ used: 64000, size: 200000, totalTokens: 999999 }),
  ).toEqual({ contextUsed: 64000, contextWindow: 200000, totalTokens: 999999 });
  expect(normalizeUsage({ context_used: 0, context_window: 128000 })).toEqual({
    contextUsed: 0,
    contextWindow: 128000,
  });
  expect(normalizeUsage({ used: -1, size: Infinity })).toEqual({});
  expect(
    contextOccupancy({ totalTokens: 64000, contextWindow: 200000 }),
  ).toBeNull();
  expect(
    contextOccupancy({ contextUsed: 0, contextWindow: 200000 })?.percent,
  ).toBe(0);
  expect(
    contextOccupancy({ contextUsed: 220000, contextWindow: 200000 }),
  ).toMatchObject({ percent: 110, fraction: 1 });
});

it('distinguishes an explicit project, a selected directory and an independent workspace', () => {
  expect(
    workspaceLabel({
      cwd: '/work/directory',
      projectId: 'project',
      projectName: '我的项目',
    }),
  ).toMatchObject({ kind: 'project', name: '我的项目' });
  expect(workspaceLabel({ cwd: '/work/directory' })).toMatchObject({
    kind: 'directory',
    name: 'directory',
  });
  expect(
    workspaceLabel({ cwd: '/profiles/uuid', isDefaultWorkspace: true }),
  ).toMatchObject({ kind: 'default', name: '独立工作区' });
});

it.each([
  [true, false, null, false],
  [true, true, null, true],
  [true, null, null, true],
  [false, false, null, true],
  [true, false, 'project', true],
] as const)(
  'independent=%s git=%s project=%s shows workspace row=%s',
  (isDefaultWorkspace, git, projectId, expected) => {
    expect(showWorkspaceRow({ isDefaultWorkspace, git, projectId })).toBe(
      expected,
    );
  },
);

it('hides the entire non-Git independent workspace row and reclaims its height', async () => {
  await ReactTestRenderer.act(async () => {
    tree = ReactTestRenderer.create(
      <ChatStatusBar
        machineId="machine"
        sessionId="session"
        cwd="/profiles/uuid"
        branch={null}
        git={false}
        isDefaultWorkspace
        plan={[]}
        tasks={[]}
        usage={null}
        statusText="已完成"
        tone="idle"
        syncing={false}
        waiting={false}
      />,
    );
  });
  expect(
    tree!.root.findAllByProps({ testID: 'chat-project-row' }),
  ).toHaveLength(0);
  expect(
    tree!.root.findAllByProps({ testID: 'chat-status-row' }).length,
  ).toBeGreaterThan(0);
  expect(
    StyleSheet.flatten(
      tree!.root.findByProps({ testID: 'chat-status-bar' }).props.style,
    ).height,
  ).toBe(32);
});

it('restores context, tasks and checklist from history and only clears fields present in incremental state', () => {
  const details = normalizeHistory({
    session: { context: { used: 64000, window: 200000 }, tasks: [task], plan },
  }).details;
  expect(details).toMatchObject({
    usage: { contextUsed: 64000, contextWindow: 200000 },
    tasks: [task],
    plan,
  });
  expect(normalizeSessionDetails({ state: { title: 'renamed' } })).toEqual({});
  expect(normalizeSessionDetails({ state: { plan: [], tasks: [] } })).toEqual({
    plan: [],
    tasks: [],
  });
  expect(
    normalizeSessionTasks([
      task,
      { ...task, status: 'made-up' },
      { ...task, startedAt: NaN },
    ]),
  ).toEqual([task]);
});

it('uses two independent dropdowns that open different native sheet routes', async () => {
  await ReactTestRenderer.act(async () => {
    tree = ReactTestRenderer.create(
      <ChatStatusBar
        machineId="machine"
        sessionId="session"
        cwd="/work/project"
        branch="codex/status-bar"
        plan={plan}
        tasks={[task]}
        usage={mockSnapshot.usage}
        statusText="进行中，本轮已耗时 2 分钟"
        tone="running"
        syncing={false}
        waiting={false}
      />,
    );
  });
  const project = tree!.root.find(
    node =>
      node.props.testID === 'chat-project-name' &&
      typeof node.props.onPress === 'function',
  );
  const branch = tree!.root.find(
    node =>
      node.props.testID === 'chat-branch-name' &&
      typeof node.props.onPress === 'function',
  );
  expect(StyleSheet.flatten(project.props.style).maxWidth).toBe('48%');
  expect(StyleSheet.flatten(branch.props.style)).toMatchObject({
    maxWidth: '48%',
    marginLeft: 'auto',
    justifyContent: 'flex-end',
  });
  expect(
    tree!.root.findAll(node => node.props.name === 'chevron-down'),
  ).toHaveLength(3);
  await ReactTestRenderer.act(async () => press('chat-plan-open'));
  expect(sheetRequest()).toMatchObject({
    kind: 'chat-plan',
    machineId: 'machine',
    sessionId: 'session',
  });
  await ReactTestRenderer.act(async () => press('chat-background-open'));
  expect(sheetRequest()).toMatchObject({
    kind: 'chat-tasks',
    machineId: 'machine',
    sessionId: 'session',
  });
});

it.each([null, ''] as const)(
  'a project/directory uses the full row when its branch is %s',
  async branch => {
    await ReactTestRenderer.act(async () => {
      tree = ReactTestRenderer.create(
        <ChatStatusBar
          machineId="machine"
          sessionId="session"
          cwd="/work/very-long-directory-name"
          branch={branch}
          plan={[]}
          tasks={[]}
          usage={null}
          statusText="已完成"
          tone="idle"
          syncing={false}
          waiting={false}
        />,
      );
    });
    const project = tree!.root.find(
      node =>
        node.props.testID === 'chat-project-name' &&
        typeof node.props.onPress === 'function',
    );
    expect(StyleSheet.flatten(project.props.style)).toMatchObject({
      maxWidth: '100%',
      flexGrow: 1,
    });
    expect(
      tree!.root.findAllByProps({ testID: 'chat-branch-name' }),
    ).toHaveLength(0);
  },
);

it('workspace details stay visible and measurable inside the Android/Harmony native sheet host', async () => {
  mockSnapshot.projectId = 'project';
  mockSnapshot.projectName = '项目名称与目录名不同';
  await ReactTestRenderer.act(async () => {
    tree = ReactTestRenderer.create(
      <SheetPanel pageKey="sheet:chat-workspace">
        <ChatStatusSheet
          request={{
            kind: 'chat-workspace',
            machineId: 'machine',
            sessionId: 'session',
          }}
          onClose={jest.fn()}
        />
      </SheetPanel>,
    );
  });
  const host = (id: string) =>
    tree!.root.find(
      node => node.props.testID === id && typeof node.type === 'string',
    );
  expect(
    StyleSheet.flatten(host('chat-status-sheet-scope').props.style).flex,
  ).toBe(1);
  expect(text()).toContain('项目与分支');
  expect(text()).toContain('项目名称与目录名不同');
  expect(text()).toContain('/work/project');
  await ReactTestRenderer.act(async () => {
    host('chat-workspace-sheet-header').props.onLayout({
      nativeEvent: { layout: { height: 80 } },
    });
    tree!.root.findByType(ScrollView).props.onContentSizeChange(320, 220);
  });
  expect(
    StyleSheet.flatten(host('native-sheet-panel').props.style).height,
  ).toBe(300);
});

it('the UIKit content-sized sheet keeps a natural-height scope', async () => {
  await ReactTestRenderer.act(async () => {
    tree = ReactTestRenderer.create(
      <SheetHeightContext.Provider value={null}>
        <ChatStatusSheet
          request={{
            kind: 'chat-workspace',
            machineId: 'machine',
            sessionId: 'session',
          }}
          onClose={jest.fn()}
        />
      </SheetHeightContext.Provider>,
    );
  });
  const scope = tree!.root.find(
    node =>
      node.props.testID === 'chat-status-sheet-scope' &&
      typeof node.type === 'string',
  );
  expect(StyleSheet.flatten(scope.props.style).flex).toBe(0);
  expect(text()).toContain('工作目录与分支');
  expect(text()).toContain('/work/project');
});

it.each(['chat-plan', 'chat-tasks'] as const)(
  '%s shows just its own content, with no tabs',
  async kind => {
    await ReactTestRenderer.act(async () => {
      tree = ReactTestRenderer.create(
        <ChatStatusSheet
          request={{ kind, machineId: 'machine', sessionId: 'session' }}
          onClose={jest.fn()}
        />,
      );
    });
    expect(
      tree!.root.findAll(
        node =>
          node.props.accessibilityRole === 'tab' ||
          node.props.accessibilityRole === 'tablist',
      ),
    ).toHaveLength(0);
    expect(text()).toContain(
      kind === 'chat-plan' ? '对齐交互' : '运行导航测试',
    );
    expect(text()).not.toContain(
      kind === 'chat-plan' ? '运行导航测试' : '对齐交互',
    );
  },
);

it('shows unknown context as unavailable rather than a fabricated zero', async () => {
  mockSnapshot.usage = null;
  await ReactTestRenderer.act(async () => {
    tree = ReactTestRenderer.create(
      <ChatStatusSheet
        request={{
          kind: 'chat-context',
          machineId: 'machine',
          sessionId: 'session',
        }}
        onClose={jest.fn()}
      />,
    );
  });
  expect(text()).toContain('设备尚未报告上下文占用');
  expect(text()).not.toContain('0%');
});

it('marks stale task details and disables stopping while disconnected', async () => {
  mockSnapshot.syncing = true;
  await ReactTestRenderer.act(async () => {
    tree = ReactTestRenderer.create(
      <ChatStatusSheet
        request={{
          kind: 'chat-tasks',
          machineId: 'machine',
          sessionId: 'session',
        }}
        onClose={jest.fn()}
      />,
    );
  });
  expect(text()).toContain('最新状态待同步');
  const stop = tree!.root.find(
    node =>
      node.props.testID === 'chat-task-stop-build' &&
      node.props.disabled !== undefined,
  );
  expect(stop.props.disabled).toBe(true);
});

it('copies the full project name and path from their field labels', async () => {
  mockSnapshot.projectId = 'p';
  mockSnapshot.projectName = '项目的完整名称';
  mockSnapshot.cwd = '/work/project/a/long/directory';
  const copy = jest
    .spyOn(Clipboard, 'setString')
    .mockImplementation(() => undefined);
  try {
    await ReactTestRenderer.act(async () => {
      tree = ReactTestRenderer.create(
        <ChatStatusSheet
          request={{ kind: 'chat-workspace', machineId: 'm', sessionId: 's' }}
          onClose={jest.fn()}
        />,
      );
    });
    await ReactTestRenderer.act(async () => press('workspace-copy-name'));
    expect(copy).toHaveBeenLastCalledWith('项目的完整名称');
    await ReactTestRenderer.act(async () => press('workspace-copy-path'));
    expect(copy).toHaveBeenLastCalledWith('/work/project/a/long/directory');
  } finally {
    copy.mockRestore();
  }
});
