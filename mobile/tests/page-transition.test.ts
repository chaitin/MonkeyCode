/**
 * [INPUT]: 依赖 src/ui/page-transition 的纯函数与常量。
 * [OUTPUT]: 覆盖方向判定与层级表完整性；不再断言已删除的 JS 动画曲线。
 * [POS]: 页面切换动效的回归；方向判错会表现为「往反方向滑」。
 * [PROTOCOL]: 新增路由必须同步 ROUTE_DEPTH，本文件会拦住遗漏。
 */

import { ROUTE_DEPTH, transitionKind } from '../src/ui/page-transition';

/** 与 App.tsx 的 Route 联合类型保持一致；新增路由时同步这里。 */
const ALL_ROUTES = [
  'boot',
  'intro',
  'accounts',
  'pairing',
  'noDevice',
  'tasks',
  'projects',
  'projectsManage',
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
  // 底部弹层（模型选择 / 设备切换）走原生 formSheet
  'sheet',
] as const;

describe('ROUTE_DEPTH', () => {
  it('每个路由都有层级', () => {
    for (const name of ALL_ROUTES) {
      expect(typeof ROUTE_DEPTH[name]).toBe('number');
    }
  });

  it('没有多余的键（删路由后忘了清理）', () => {
    expect(Object.keys(ROUTE_DEPTH).sort()).toEqual([...ALL_ROUTES].sort());
  });

  it('层级满足「越深越靠里」的顺序', () => {
    // 登录与首启在最外层，空白新建与任务对话共用主页面。
    expect(ROUTE_DEPTH.accounts).toBeLessThan(ROUTE_DEPTH.tasks);
    expect(ROUTE_DEPTH.intro).toBeLessThan(ROUTE_DEPTH.tasks);
    expect(ROUTE_DEPTH.tasks).toBe(ROUTE_DEPTH.chat);
    // 设置现在是主页面的下钻。
    expect(ROUTE_DEPTH.settings).toBeGreaterThan(ROUTE_DEPTH.tasks);
  });

  it('新建任务与主页面同层，项目/目录选择才下钻', () => {
    expect(ROUTE_DEPTH.tasks).toBe(ROUTE_DEPTH.newTask);
    expect(ROUTE_DEPTH.newTask).toBeLessThan(ROUTE_DEPTH.project);
    expect(ROUTE_DEPTH.newTask).toBeLessThan(ROUTE_DEPTH.directory);
  });

  it('对话页的下钻比对话更深', () => {
    expect(ROUTE_DEPTH.chat).toBeLessThan(ROUTE_DEPTH.workspace);
  });

  it('设置的下钻比设置更深', () => {
    expect(ROUTE_DEPTH.settings).toBeLessThan(ROUTE_DEPTH.models);
    expect(ROUTE_DEPTH.settings).toBeLessThan(ROUTE_DEPTH.appearance);
  });
});

describe('transitionKind', () => {
  it('层级变深是前进', () => {
    expect(transitionKind('accounts', 'tasks')).toBe('push');
    expect(transitionKind('newTask', 'project')).toBe('push');
    expect(transitionKind('chat', 'workspace')).toBe('push');
    expect(transitionKind('settings', 'models')).toBe('push');
  });

  it('层级变浅是后退', () => {
    expect(transitionKind('project', 'newTask')).toBe('pop');
    expect(transitionKind('workspace', 'chat')).toBe('pop');
    expect(transitionKind('appearance', 'settings')).toBe('pop');
  });

  it('主页面内切换无位移，设置使用前进和返回', () => {
    expect(transitionKind('tasks', 'chat')).toBe('fade');
    expect(transitionKind('tasks', 'newTask')).toBe('fade');
    expect(transitionKind('chat', 'tasks')).toBe('fade');
    expect(transitionKind('tasks', 'settings')).toBe('push');
    expect(transitionKind('settings', 'tasks')).toBe('pop');
  });

  it('无设备引导页与任务页同级：淡入淡出，不做位移动画', () => {
    expect(ROUTE_DEPTH.noDevice).toBe(ROUTE_DEPTH.tasks);
    expect(transitionKind('tasks', 'noDevice')).toBe('fade');
    expect(transitionKind('noDevice', 'tasks')).toBe('fade');
  });

  it('同一层的页面互相切换不做位移', () => {
    expect(transitionKind('project', 'directory')).toBe('fade');
    expect(transitionKind('models', 'appearance')).toBe('fade');
  });

  it('未知路由按同级处理，不抛错', () => {
    expect(transitionKind('nope', 'tasks')).toBe('fade');
    expect(transitionKind('tasks', 'nope')).toBe('fade');
  });
});
