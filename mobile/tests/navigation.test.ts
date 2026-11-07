/**
 * [INPUT]: 依赖 App 导出的 Route 与 backRoute。
 * [OUTPUT]: 验证每一层的返回目标都指向存在的路由，且不会产生空白页。
 * [POS]: 导航回归；设备不再进路由后，返回路径必须仍然能回到有内容的页面。
 * [PROTOCOL]: 路由集合见 App.tsx 的 Route 联合类型。新增路由时必须同步这里。
 */

import { backRoute, type Route } from '../App';

/** 当前实际存在的路由名。 */
const EXISTING_ROUTES = new Set<Route['name']>([
  'boot',
  'intro',
  'accounts',
  'noDevice',
  'tasks',
  'newTask',
  'project',
  'directory',
  'chat',
  'workspace',
  'settings',
  'settingsDetail',
  'models',
  'modelForm',
  'appearance',
  'roleConfig',
]);

const SAMPLES: Route[] = [
  { name: 'chat', sessionId: 's1' },
  { name: 'workspace', sessionId: 's1', cwd: '/repo' },
  { name: 'newTask' },
  { name: 'project' },
  { name: 'directory' },
  { name: 'settings' },
  { name: 'models' },
  { name: 'modelForm' },
  { name: 'appearance' },
  { name: 'roleConfig' },
  { name: 'accounts' },
  { name: 'noDevice' },
];

describe('backRoute', () => {
  it.each<[string, Route, Route['name']]>([
    [
      '工作区返回同一会话',
      { name: 'workspace', sessionId: 's1', cwd: '/repo' },
      'chat',
    ],
    ['选择项目返回新建任务', { name: 'project' }, 'newTask'],
    ['选择目录返回新建任务', { name: 'directory' }, 'newTask'],
    ['设置返回任务页', { name: 'settings' }, 'tasks'],
    ['模型配置返回设置', { name: 'models' }, 'settings'],
    ['模型表单返回模型配置', { name: 'modelForm' }, 'models'],
    ['外观与主题返回设置', { name: 'appearance' }, 'settings'],
    ['角色配置返回设置', { name: 'roleConfig' }, 'settings'],
    ['账号页返回对话主页面', { name: 'accounts' }, 'tasks'],
    ['无设备引导返回账号', { name: 'noDevice' }, 'accounts'],
  ])('%s', (_label, from, expected) => {
    const to = backRoute(from);
    expect(to).not.toBeNull();
    expect(to!.name).toBe(expected);
  });

  it('从项目页进新建任务，返回回项目页而不是任务页', () => {
    expect(backRoute({ name: 'newTask', from: 'projects' })).toEqual({
      name: 'projects',
    });
    // 选择项目 / 目录时也要把这个来源带下去，否则选完一次返回就丢了
    expect(backRoute({ name: 'project', from: 'projects' })).toEqual({
      name: 'newTask',
      from: 'projects',
    });
    expect(backRoute({ name: 'directory', from: 'projects' })).toEqual({
      name: 'newTask',
      from: 'projects',
    });
  });

  it('主界面选择项目或目录后返回主界面，保留同一份新建草稿', () => {
    expect(backRoute({ name: 'project', from: 'tasks' })).toEqual({
      name: 'tasks',
    });
    expect(backRoute({ name: 'directory', from: 'tasks' })).toEqual({
      name: 'tasks',
    });
  });

  it('返回目标必须都是存在的路由', () => {
    for (const from of SAMPLES) {
      const to = backRoute(from);
      if (!to) continue;
      expect(EXISTING_ROUTES.has(to.name)).toBe(true);
    }
  });

  it('独立账号管理回到进入前的任务，保留会话参数', () => {
    const origin = {
      name: 'chat' as const,
      sessionId: 'task-1',
      cwd: '/work',
      title: '当前任务',
    };
    expect(backRoute({ name: 'accounts', returnTo: origin })).toEqual(origin);
  });

  it('工作区返回时带回 sessionId 与 cwd，不丢上下文', () => {
    expect(
      backRoute({ name: 'workspace', sessionId: 's1', cwd: '/repo' }),
    ).toEqual({
      name: 'chat',
      sessionId: 's1',
      cwd: '/repo',
    });
  });

  it('对话页按返回落到新建对话页，并带回刚才那个任务（T13）', () => {
    expect(
      backRoute({
        name: 'chat',
        sessionId: 's1',
        cwd: '/repo',
        title: '改个 bug',
      }),
    ).toEqual({
      name: 'newTask',
      resume: { sessionId: 's1', cwd: '/repo', title: '改个 bug' },
    });
    // 没有 cwd / title 时不编造，只带 sessionId
    expect(backRoute({ name: 'chat', sessionId: 's1' })).toEqual({
      name: 'newTask',
      resume: { sessionId: 's1' },
    });
  });

  it('顶层页面不拦截返回（交给系统退出）', () => {
    expect(backRoute({ name: 'tasks' })).toBeNull();
    expect(backRoute({ name: 'newTask' })).toBeNull();
    expect(backRoute({ name: 'intro' })).toBeNull();
    expect(backRoute({ name: 'boot' })).toBeNull();
  });
});

it('cancelling pairing returns to onboarding or the original account-management page', () => {
  const payload = {
    serverUrl: 'https://work.test',
    pairingId: 'id',
    secret: 'secret',
  };
  for (const returnTo of [
    { name: 'intro' },
    { name: 'accounts' },
    { name: 'accounts', returnTo: { name: 'chat', sessionId: 'same-task' } },
  ] as const) {
    expect(backRoute({ name: 'pairing', payload, returnTo })).toEqual(returnTo);
  }
});
