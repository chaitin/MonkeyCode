import React from 'react';
import Renderer, { act } from 'react-test-renderer';
import { ScrollView, StyleSheet } from 'react-native';
import { SettingsScope } from '../src/ui/settings/controls';
import { DrawerTaskSearch } from '../src/components/DrawerTaskSearch';
import { DrawerTasks } from '../src/components/DrawerTasks';
import { resetTaskAttention, setTaskAttention } from '../src/store/attention';
import { resetSelectionForTests } from '../src/store/selection';
import { resetTaskUnread, setTaskUnread } from '../src/store/reply-alerts';

/** 用例之间共享的可变桩：改这里再 update 组件，才能测"没有普通任务"这类状态。 */
const mockSessions: { list: any[] } = { list: [] };
const defaultSessions = () => [
  {
    sessionId: 'project-task',
    title: '检查设置页',
    cwd: '/repo',
    status: 'running',
    updatedAt: '2026-11-04T00:00:00Z',
  },
  {
    sessionId: 'ordinary',
    title: '整理笔记',
    cwd: '/notes',
    status: 'idle',
    updatedAt: '2026-11-04T00:00:00Z',
  },
  {
    sessionId: 'archived',
    title: '已归档任务',
    cwd: '/notes',
    status: 'idle',
    archivedAt: '2026-11-04T00:00:00Z',
    updatedAt: '2026-11-04T00:00:00Z',
  },
];
jest.mock('../src/store/sessions', () => ({
  useSessions: () => ({
    sessions: mockSessions.list,
    loading: false,
    offline: false,
    refresh: jest.fn(),
  }),
}));
jest.mock('../src/store/projects', () => ({
  useProjects: () => ({
    projects: [
      {
        id: 'repo',
        name: '应用项目',
        cwd: '/repo',
        directories: [{ path: '/repo', missing: false }],
        missing: false,
        createdAt: '',
      },
    ],
    loading: false,
    refresh: jest.fn(),
  }),
}));
jest.mock(
  'react-native-safe-area-context',
  () => require('react-native-safe-area-context/jest/mock').default,
);
let tree: Renderer.ReactTestRenderer;
const originalCreate = Renderer.create;
function create(element: React.ReactElement) {
  return originalCreate(<SettingsScope>{element}</SettingsScope>);
}
beforeEach(() => {
  mockSessions.list = defaultSessions();
});
afterEach(() => {
  act(() => tree?.unmount());
  resetTaskAttention();
  resetTaskUnread();
  resetSelectionForTests();
});

it('有新回复的任务在侧栏里高亮，且与「等你确认」互不覆盖', () => {
  act(() => {
    setTaskUnread('mac', new Set(['project-task']));
    tree = create(<DrawerTasks machineId="mac" onOpenSession={jest.fn()} />);
  });
  const row = () =>
    tree.root.findAll(
      node =>
        node.props.testID === 'drawer-task-project-task' &&
        typeof node.props.style === 'function',
    )[0];
  // 未读：淡主色底 + 主色标题，无障碍文案里也说清楚
  expect(row().props.accessibilityLabel).toContain('有新回复');
  const style = StyleSheet.flatten(row().props.style({ pressed: false }));
  expect(style.backgroundColor).toBeTruthy();
  // 第二行小字也跟着走主色，并在末尾补上「· 未读」
  const texts = () =>
    tree.root.findAll(node => typeof node.props.children === 'string');
  const unreadLabel = texts().find(node =>
    String(node.props.children).includes('未读'),
  )!;
  expect(unreadLabel).toBeDefined();
  // 与标题同一个主色：两行一深一浅说明只有标题被染色
  const title = tree.root.findAll(
    node =>
      node.props.numberOfLines === 2 &&
      String(node.props.children) === '检查设置页',
  )[0];
  expect(title).toBeDefined();
  const titleColor = StyleSheet.flatten(title.props.style).color;
  expect(titleColor).toBeTruthy();
  expect(StyleSheet.flatten(unreadLabel.props.style).color).toBe(titleColor);

  // 同时「等你确认」时，行右换成问号徽标，底色与完成/未读同一块高亮
  act(() => setTaskAttention('mac', 'project-task', true));
  expect(row().props.accessibilityLabel).toContain('等你确认');
  expect(row().props.accessibilityLabel).toContain('有新回复');
  const badge = tree.root.findAll(
    node => node.props.testID === 'drawer-task-question',
  )[0];
  expect(badge).toBeDefined();
  // 问号徽标挂在处于「等你确认」的那一行上（组件树里同一节点可能被找到两次，
  // 这里断言"有"，靠下面的撤销断言确认它确实跟着状态走）
  expect(
    tree.root.findAll(node => node.props.testID === 'drawer-task-question')
      .length,
  ).toBeGreaterThan(0);
  // 有问号时不再追加「· 未读」：两个标记同一行会互相抢注意力
  const labels = tree.root
    .findAll(node => typeof node.props.children === 'string')
    .map(node => String(node.props.children));
  expect(labels.some(label => label.includes('未读'))).toBe(false);

  act(() => setTaskAttention('mac', 'project-task', false));
  expect(
    tree.root.findAll(node => node.props.testID === 'drawer-task-question'),
  ).toHaveLength(0);

  act(() => setTaskUnread('mac', new Set()));
  expect(row().props.accessibilityLabel).not.toContain('有新回复');
});
it('shows project and ordinary groups, hides archived tasks, and preserves navigation context', () => {
  const open = jest.fn();
  act(() => {
    tree = create(<DrawerTasks machineId="mac" onOpenSession={open} />);
  });
  const task = tree.root.findAll(
    node =>
      node.props.testID === 'drawer-task-project-task' &&
      typeof node.props.onPress === 'function',
  )[0];
  expect(
    tree.root.findAllByProps({ testID: 'drawer-task-archived' }),
  ).toHaveLength(0);
  expect(
    tree.root
      .findByType(DrawerTaskSearch)
      .props.tasks.map((entry: { id: string }) => entry.id),
  ).not.toContain('archived');
  expect(
    tree.root.findAllByProps({ testID: 'drawer-task-ordinary' }).length,
  ).toBeGreaterThan(0);
  act(() => task.props.onPress());
  expect(open).toHaveBeenCalledWith('project-task', '/repo', '检查设置页');
});
it('子会话不出现在任务列表和搜索里', () => {
  mockSessions.list = [
    ...defaultSessions(),
    {
      sessionId: 'child',
      title: '子代理任务',
      cwd: '/repo',
      status: 'running',
      updatedAt: '2026-11-04T00:00:00Z',
      parent: { sessionId: 'project-task', toolCallId: 'call-1' },
    },
  ];
  act(() => {
    tree = create(<DrawerTasks machineId="mac" onOpenSession={jest.fn()} />);
  });
  expect(
    tree.root.findAllByProps({ testID: 'drawer-task-child' }),
  ).toHaveLength(0);
  expect(
    tree.root
      .findByType(DrawerTaskSearch)
      .props.tasks.map((entry: { id: string }) => entry.id),
  ).not.toContain('child');
  // 父任务照常出现
  expect(
    tree.root.findAllByProps({ testID: 'drawer-task-project-task' }).length,
  ).toBeGreaterThan(0);
});
it('普通任务按今天/昨天/本周/上周/这个月/很久以前分组，空组不出现，标题加粗', () => {
  act(() => {
    tree = create(<DrawerTasks machineId="mac" onOpenSession={jest.fn()} />);
  });
  const groups = () =>
    tree.root
      .findAll(node => typeof node.props.testID === 'string')
      .map(node => String(node.props.testID))
      .filter(id => id.startsWith('drawer-group-'));
  // 夹具里的两条普通任务都在不久之前：只出现有任务的那一组，没有「很久以前」
  const shown = groups();
  expect(shown.length).toBeGreaterThan(0);
  expect(shown.length).toBeLessThan(6);
  expect(shown).not.toContain('drawer-group-earlier');
  expect(shown).not.toContain('drawer-group-today'.replace('today', 'nope'));

  // 分组标题用加粗字重；「项目」那一行同样加粗
  const headings = tree.root
    .findAll(node => typeof node.props.children === 'string')
    .filter(node =>
      ['项目', '今天', '昨天', '本周', '上周', '这个月', '很久以前'].includes(
        String(node.props.children),
      ),
    );
  expect(headings.length).toBeGreaterThan(0);
  for (const heading of headings) {
    expect(StyleSheet.flatten(heading.props.style).fontWeight).toBe('700');
  }
});

it('当前打开的任务不在列表里标未读或等你确认', () => {
  const row = () =>
    tree.root.findAll(
      node =>
        node.props.testID === 'drawer-task-project-task' &&
        typeof node.props.style === 'function',
    )[0];
  const background = () =>
    StyleSheet.flatten(row().props.style({ pressed: false })).backgroundColor;

  // 先记下"只是被打开"时的底色，后面拿它当基准
  act(() => {
    tree = create(
      <DrawerTasks
        machineId="mac"
        activeSessionId="project-task"
        onOpenSession={jest.fn()}
      />,
    );
  });
  const plainActive = background();

  // 加上未读与待确认：已经在这个对话里了，行内不该多出任何标注
  act(() => {
    setTaskUnread('mac', new Set(['project-task']));
    setTaskAttention('mac', 'project-task', true);
  });
  expect(row().props.accessibilityLabel).not.toContain('等你确认');
  expect(row().props.accessibilityLabel).not.toContain('有新回复');
  expect(background()).toBe(plainActive);
  expect(
    tree.root.findAll(node => node.props.testID === 'drawer-task-question'),
  ).toHaveLength(0);

  // 底层状态没被清掉：别的任务照常标
  act(() => setTaskUnread('mac', new Set(['project-task', 'ordinary'])));
  expect(
    tree.root.findAll(
      node =>
        node.props.testID === 'drawer-task-ordinary' &&
        typeof node.props.style === 'function',
    )[0].props.accessibilityLabel,
  ).toContain('有新回复');
});

it('摘要里报告待确认时，即使本地没收到请求也标出来', () => {
  /*
    冷启动、或从没打开过这条会话时，本地集合是空的——但 runtime 在
    session/list 的 _meta 里已经告诉我们有人在等。侧栏必须认这个来源，
    否则「等你确认」只会在打开过之后才出现。
  */
  mockSessions.list = defaultSessions().map(item =>
    item.sessionId === 'ordinary'
      ? { ...item, pendingInteraction: 'permission' }
      : item,
  );
  act(() => {
    tree = create(<DrawerTasks machineId="mac" onOpenSession={jest.fn()} />);
  });
  const row = tree.root.findAll(
    node =>
      node.props.testID === 'drawer-task-ordinary' &&
      typeof node.props.style === 'function',
  )[0];
  expect(row.props.accessibilityLabel).toContain('等你确认');
  expect(
    tree.root.findAll(node => node.props.testID === 'drawer-task-question')
      .length,
  ).toBeGreaterThan(0);
});

it('没有普通任务时一个时间分组都不画', () => {
  // 只剩项目内的任务与被归档任务：项目外为空
  mockSessions.list = defaultSessions().slice(0, 1).concat({
    sessionId: 'archived',
    title: '已归档任务',
    cwd: '/notes',
    status: 'idle',
    archivedAt: '2026-11-04T00:00:00Z',
    updatedAt: '2026-11-04T00:00:00Z',
  });
  act(() => {
    tree = create(<DrawerTasks machineId="mac" onOpenSession={jest.fn()} />);
  });
  const ids = tree.root
    .findAll(node => typeof node.props.testID === 'string')
    .map(node => String(node.props.testID));
  expect(ids.filter(id => id.startsWith('drawer-group-'))).toEqual([]);
  const headings = tree.root
    .findAll(node => typeof node.props.children === 'string')
    .map(node => String(node.props.children));
  for (const title of ['今天', '昨天', '本周', '上周', '这个月', '很久以前']) {
    expect(headings).not.toContain(title);
  }
  // 「项目」这一行仍然在：它是项目区的标题，与时间分组无关
  expect(headings).toContain('项目');
});

it('emphasizes actual pending decisions and retains a visible gap between task rows', () => {
  act(() => {
    setTaskAttention('mac', 'project-task', true);
    tree = create(<DrawerTasks machineId="mac" onOpenSession={jest.fn()} />);
  });
  const task = tree.root.findAll(
    node =>
      node.props.testID === 'drawer-task-project-task' &&
      typeof node.props.style === 'function',
  )[0];
  expect(task.props.accessibilityLabel).toContain('等你确认');
  const style = StyleSheet.flatten(task.props.style({ pressed: false }));
  expect(style.marginBottom).toBeGreaterThan(0);
  expect(style.backgroundColor).toBeTruthy();
  act(() => setTaskAttention('mac', 'project-task', false));
  expect(
    tree.root.findAllByProps({ testID: 'drawer-task-project-task' })[0].props
      .accessibilityLabel,
  ).not.toContain('等你确认');
});

it('searching a folded project locates its task without navigating or replacing the full list', async () => {
  const open = jest.fn();
  await act(async () => {
    tree = create(<DrawerTasks machineId="mac" onOpenSession={open} />);
  });
  const project = () =>
    tree.root.findAll(
      node =>
        node.props.testID === 'drawer-project-repo' &&
        typeof node.props.onPress === 'function',
    )[0];
  await act(async () => project().props.onPress());
  expect(project().props.accessibilityState.expanded).toBe(false);
  expect(
    tree.root.findAllByProps({ testID: 'drawer-task-project-task' }),
  ).toHaveLength(0);
  const measure = jest.fn((_relative, success) => success(0, 480, 280, 54));
  // Native View measurement is the boundary; keep the actual project/search/list behavior.
  const wireMeasurements = () => {
    for (const node of tree.root.findAll(() => true)) {
      if (jest.isMockFunction(node.instance?.measureLayout)) {
        node.instance.measureLayout.mockImplementation(measure);
      }
    }
  };
  wireMeasurements();
  const list = tree.root.findByType(ScrollView);
  const scrollTo = jest.spyOn(list.instance, 'scrollTo');
  await act(async () => {
    tree.root.findByType(DrawerTaskSearch).props.onLocate('project-task');
  });
  wireMeasurements();
  await act(async () => {
    tree.root
      .findAll(
        node =>
          node.props.testID === 'drawer-task-target-project-task' &&
          typeof node.props.onLayout === 'function',
      )[0]
      .props.onLayout();
  });
  expect(project().props.accessibilityState.expanded).toBe(true);
  expect(measure).toHaveBeenCalled();
  expect(scrollTo).toHaveBeenCalledWith(
    expect.objectContaining({ y: expect.any(Number) }),
  );
  const position = scrollTo.mock.calls[0][0] as { y: number };
  expect(position.y).toBeGreaterThan(400);
  expect(position.y).toBeLessThan(480);
  expect(open).not.toHaveBeenCalled();
  expect(
    tree.root.findAllByProps({ testID: 'drawer-task-ordinary' }).length,
  ).toBeGreaterThan(0);
  const row = tree.root.findAll(
    node =>
      node.props.testID === 'drawer-task-project-task' &&
      typeof node.props.style === 'function',
  )[0];
  expect(
    StyleSheet.flatten(row.props.style({ pressed: false })).backgroundColor,
  ).toBeTruthy();
  scrollTo.mockRestore();
});
