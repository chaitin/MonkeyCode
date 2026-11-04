import type { Route } from '../App';
import {
  navigationOperation,
  routeIdentity,
} from '../src/ui/native-navigation';

describe('原生栈导航策略', () => {
  it('项目页与任务平级，项目管理下钻后能返回原项目页', () => {
    expect(
      navigationOperation([{ name: 'tasks' }], { name: 'projects' }),
    ).toEqual({ type: 'replace' });
    expect(
      navigationOperation([{ name: 'projects' }], { name: 'projectsManage' }),
    ).toEqual({ type: 'push' });
    expect(
      navigationOperation([{ name: 'projects' }, { name: 'projectsManage' }], {
        name: 'projects',
      }),
    ).toEqual({ type: 'pop', count: 1 });
  });
  it('启动后清除占位页，不允许返回启动页', () => {
    expect(navigationOperation([{ name: 'boot' }], { name: 'tasks' })).toEqual({
      type: 'reset',
    });
  });
  it('从欢迎页关掉授权弹层回来时保留该页，不重挂载', () => {
    /*
      重挂载会把用户刚填的服务器地址重置回默认值。
      返回已有页面应该走 pop，只有栈里还没有欢迎页时才 reset。
    */
    expect(
      navigationOperation([{ name: 'intro' }, { name: 'sheet' }], {
        name: 'intro',
      }),
    ).toEqual({ type: 'pop', count: 1 });
    expect(navigationOperation([{ name: 'boot' }], { name: 'intro' })).toEqual({
      type: 'reset',
    });
  });
  it('选择任务复用主页面，进入工作区才 push', () => {
    expect(
      navigationOperation([{ name: 'tasks' }], {
        name: 'chat',
        sessionId: 's1',
      }),
    ).toEqual({ type: 'params' });
    expect(
      navigationOperation([{ name: 'chat', sessionId: 's1' }], {
        name: 'workspace',
        sessionId: 's1',
        cwd: '/repo',
      }),
    ).toEqual({ type: 'push' });
  });
  it('登录后清空账号页历史，更新同页参数不重挂载', () => {
    expect(
      navigationOperation([{ name: 'accounts' }], { name: 'tasks' }),
    ).toEqual({ type: 'reset' });
    expect(
      navigationOperation([{ name: 'chat', sessionId: 's1' }], {
        name: 'chat',
        sessionId: 's1',
        title: '新标题',
      }),
    ).toEqual({ type: 'params' });
  });
  it('选择项目后 pop 到已有新建页，保留草稿与页面 key', () => {
    expect(
      navigationOperation([{ name: 'newTask' }, { name: 'project' }], {
        name: 'newTask',
      }),
    ).toEqual({ type: 'pop', count: 1 });
  });
  it('从多层返回任务列表一次性弹出', () => {
    expect(
      navigationOperation(
        [
          { name: 'chat', sessionId: 's1' },
          { name: 'workspace', sessionId: 's1', cwd: '/' },
        ],
        { name: 'tasks' },
      ),
    ).toEqual({ type: 'pop', count: 1 });
  });
  it('设置推进为独立页面', () => {
    expect(
      navigationOperation([{ name: 'tasks' }], { name: 'settings' }),
    ).toEqual({ type: 'push' });
  });
  it('业务返回目标不在历史中时 replace，而不是向相反方向 push', () => {
    expect(
      navigationOperation([{ name: 'noDevice' }], { name: 'accounts' }),
    ).toEqual({ type: 'replace' });
  });
  it('任务切换共用主页面，工作区和模型表单仍按内容隔离', () => {
    expect(
      routeIdentity({ name: 'chat', sessionId: 's1', title: '新标题' }),
    ).toBe(routeIdentity({ name: 'chat', sessionId: 's1' }));
    expect(routeIdentity({ name: 'chat', sessionId: 's1' })).toBe(
      routeIdentity({ name: 'chat', sessionId: 's2' }),
    );
    expect(routeIdentity({ name: 'chat', sessionId: 's1' })).toBe(
      routeIdentity({ name: 'tasks' }),
    );
    expect(routeIdentity({ name: 'newTask' })).toBe(
      routeIdentity({ name: 'tasks' }),
    );
    expect(
      routeIdentity({ name: 'workspace', sessionId: 's1', cwd: '/' }),
    ).not.toBe(routeIdentity({ name: 'workspace', sessionId: 's2', cwd: '/' }));
    expect(routeIdentity({ name: 'modelForm' })).not.toBe(
      routeIdentity({ name: 'modelForm', modelId: 'm1' }),
    );
  });
});

it('设置的各层依次 push/pop，登录完成仍 reset', () => {
  const main: Route = {
    name: 'chat',
    sessionId: 's1',
    cwd: '/repo',
    title: '当前任务',
  };
  const settings: Route = { name: 'settings' };
  for (const detail of [
    { name: 'appearance' },
    { name: 'models' },
    { name: 'roleConfig' },
  ] as Route[]) {
    expect(navigationOperation([main, settings], detail)).toEqual({
      type: 'push',
    });
    expect(navigationOperation([main, settings, detail], settings)).toEqual({
      type: 'pop',
      count: 1,
    });
  }
  expect(
    navigationOperation([main, settings, { name: 'models' }], {
      name: 'modelForm',
    }),
  ).toEqual({ type: 'push' });
  expect(navigationOperation([main, settings], main)).toEqual({
    type: 'pop',
    count: 1,
  });
  expect(
    navigationOperation([{ name: 'accounts' }], { name: 'tasks' }),
  ).toEqual({ type: 'reset' });
});

it('独立账号管理从对话推进，返回复用主页面，退出登录清空任务历史', () => {
  const main: Route = {
    name: 'chat',
    sessionId: 'task-1',
    cwd: '/work',
    title: '当前任务',
  };
  const management: Route = { name: 'accounts', returnTo: main };
  expect(navigationOperation([main], management)).toEqual({ type: 'push' });
  expect(navigationOperation([main, management], main)).toEqual({
    type: 'pop',
    count: 1,
  });
  expect(
    navigationOperation(
      [{ name: 'tasks' }, { name: 'accounts', returnTo: { name: 'tasks' } }],
      { name: 'tasks' },
    ),
  ).toEqual({ type: 'pop', count: 1 });
  expect(navigationOperation([main, management], { name: 'accounts' })).toEqual(
    { type: 'reset' },
  );
});

it('serialized sheet kinds retain their identity after the live request is cleared', () => {
  expect(routeIdentity({ name: 'sheet', kind: 'model' })).toBe('sheet:model');
  expect(routeIdentity({ name: 'sheet', kind: 'webauth' })).toBe(
    'sheet:webauth',
  );
});

it('pairing pushes above its entry, cancels back to that same entry, and resets after success', () => {
  const payload = {
    serverUrl: 'https://work.test',
    pairingId: 'id',
    secret: 'secret',
  };
  const main: Route = { name: 'chat', sessionId: 'existing-task' };
  for (const origin of [
    { name: 'intro' },
    { name: 'accounts' },
    { name: 'accounts', returnTo: main },
  ] as const) {
    const pairing: Route = { name: 'pairing', payload, returnTo: origin };
    expect(navigationOperation([origin], pairing)).toEqual({ type: 'push' });
    expect(navigationOperation([origin, pairing], origin)).toEqual({
      type: 'pop',
      count: 1,
    });
    expect(navigationOperation([origin, pairing], { name: 'tasks' })).toEqual({
      type: 'reset',
    });
  }
});
