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
  it('向下钻取时 push', () => {
    expect(
      navigationOperation([{ name: 'tasks' }], {
        name: 'chat',
        sessionId: 's1',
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
      navigationOperation(
        [{ name: 'tasks' }, { name: 'newTask' }, { name: 'project' }],
        { name: 'newTask' },
      ),
    ).toEqual({ type: 'pop', count: 1 });
  });
  it('从多层返回任务列表一次性弹出', () => {
    expect(
      navigationOperation(
        [
          { name: 'tasks' },
          { name: 'chat', sessionId: 's1' },
          { name: 'workspace', sessionId: 's1', cwd: '/' },
        ],
        { name: 'tasks' },
      ),
    ).toEqual({ type: 'pop', count: 2 });
  });
  it('平级 tab 切换不累积历史', () => {
    expect(
      navigationOperation([{ name: 'tasks' }], { name: 'settings' }),
    ).toEqual({ type: 'replace' });
  });
  it('业务返回目标不在历史中时 replace，而不是向相反方向 push', () => {
    expect(
      navigationOperation([{ name: 'noDevice' }], { name: 'accounts' }),
    ).toEqual({ type: 'replace' });
  });
  it('同一会话更新标题不创建新页面，不同会话和模型不能混用状态', () => {
    expect(
      routeIdentity({ name: 'chat', sessionId: 's1', title: '新标题' }),
    ).toBe(routeIdentity({ name: 'chat', sessionId: 's1' }));
    expect(routeIdentity({ name: 'chat', sessionId: 's1' })).not.toBe(
      routeIdentity({ name: 'chat', sessionId: 's2' }),
    );
    expect(routeIdentity({ name: 'modelForm' })).not.toBe(
      routeIdentity({ name: 'modelForm', modelId: 'm1' }),
    );
  });
});
