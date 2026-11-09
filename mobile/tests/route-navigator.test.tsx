import React, { useState } from 'react';
import { Text } from 'react-native';
import Renderer, { act } from 'react-test-renderer';
import { RouteNavigator } from '../src/ui/RouteNavigator';
import type { Route } from '../App';

jest.mock(
  'react-native-safe-area-context',
  () => require('react-native-safe-area-context/jest/mock').default,
);

describe('原生导航容器', () => {
  it('注册项目模式的两个页面，项目管理返回项目页', async () => {
    const renderScene = (page: Route) => (
      <Text testID={`scene-${page.name}`}>{page.name}</Text>
    );
    const view = (route: Route) => (
      <RouteNavigator
        route={route}
        onRouteChange={() => {}}
        renderScene={renderScene}
        motionReduced
        gesturesEnabled
      />
    );
    let tree!: Renderer.ReactTestRenderer;
    await act(async () => {
      tree = Renderer.create(view({ name: 'tasks' }));
    });
    await act(async () => {
      tree.update(view({ name: 'projects' }));
    });
    expect(
      tree.root.findAllByProps({ testID: 'scene-projects' }).length,
    ).toBeGreaterThan(0);
    await act(async () => {
      tree.update(view({ name: 'projectsManage' }));
    });
    expect(
      tree.root.findAllByProps({ testID: 'scene-projectsManage' }).length,
    ).toBeGreaterThan(0);
    await act(async () => {
      tree.update(view({ name: 'projects' }));
    });
    expect(
      tree.root.findAllByProps({ testID: 'scene-projects' }).length,
    ).toBeGreaterThan(0);
    await act(async () => {
      tree.unmount();
    });
  });
  it('连续选择任务和主动新建只更新主页面，不留下空白页或旧任务参数', async () => {
    let mounted = 0;
    function Scene({ page }: { page: Route }) {
      const [instance] = useState(() => ++mounted);
      return (
        <Text testID="main-content">{JSON.stringify({ instance, page })}</Text>
      );
    }
    const renderScene = (page: Route) => <Scene page={page} />;
    const view = (route: Route) => (
      <RouteNavigator
        route={route}
        onRouteChange={() => {}}
        renderScene={renderScene}
        motionReduced={false}
        gesturesEnabled
      />
    );
    let tree!: Renderer.ReactTestRenderer;
    try {
      await act(async () => {
        tree = Renderer.create(view({ name: 'tasks' }));
      });
      const instance = JSON.parse(
        tree.root.findAllByProps({ testID: 'main-content' })[0].props.children,
      ).instance;
      const choices: Route[] = [
        { name: 'chat', sessionId: 's1', cwd: '/first', title: '第一个任务' },
        { name: 'chat', sessionId: 's2' },
        { name: 'tasks' },
        { name: 'chat', sessionId: 's3', title: '第三个任务' },
      ];
      for (const next of choices) {
        await act(async () => {
          tree.update(view(next));
        });
        const content = tree.root.findAllByProps({ testID: 'main-content' });
        expect(JSON.parse(content[0].props.children)).toEqual({
          instance,
          page: next,
        });
        const nativeScreens = tree.root.findAll(
          node =>
            typeof node.type === 'string' &&
            typeof node.props?.onDismissed === 'function',
        );
        expect(nativeScreens).toHaveLength(1);
        expect(nativeScreens[0].props.gestureEnabled).toBe(false);
      }
      expect(mounted).toBe(1);
    } finally {
      await act(async () => tree?.unmount());
    }
  });
  it('返回会话时更新目标页参数，而不是更新即将弹出的工作区', async () => {
    const renderScene = (page: Route) => (
      <Text testID={`page-${page.name}`}>
        {page.name === 'chat' ? page.title : page.name}
      </Text>
    );
    const view = (route: Route) => (
      <RouteNavigator
        route={route}
        onRouteChange={() => {}}
        renderScene={renderScene}
        motionReduced
        gesturesEnabled
      />
    );
    let tree!: Renderer.ReactTestRenderer;
    await act(async () => {
      tree = Renderer.create(view({ name: 'tasks' }));
    });
    await act(async () => {
      tree.update(view({ name: 'chat', sessionId: 's1', title: '旧标题' }));
    });
    await act(async () => {
      tree.update(view({ name: 'workspace', sessionId: 's1', cwd: '/repo' }));
    });
    await act(async () => {
      tree.update(view({ name: 'chat', sessionId: 's1', title: '新标题' }));
    });
    expect(
      tree.root.findAllByProps({ testID: 'page-chat' })[0].props.children,
    ).toBe('新标题');
    await act(async () => {
      tree.unmount();
    });
  });
  it('二级工作区原生返回同步到当前任务，精简动效关闭转场', async () => {
    const changed = jest.fn();
    function Controlled() {
      const [route, setRoute] = useState<Route>({
        name: 'chat',
        sessionId: 's1',
      });
      return (
        <>
          <Text
            testID="open-workspace"
            onPress={() =>
              setRoute({ name: 'workspace', sessionId: 's1', cwd: '/repo' })
            }
          />
          <RouteNavigator
            route={route}
            onRouteChange={next => {
              changed(next);
              setRoute(next);
            }}
            renderScene={page => <Text>{page.name}</Text>}
            motionReduced
            gesturesEnabled={false}
          />
        </>
      );
    }
    let tree!: Renderer.ReactTestRenderer;
    await act(async () => {
      tree = Renderer.create(<Controlled />);
    });
    await act(async () => {
      tree.root.findByProps({ testID: 'open-workspace' }).props.onPress();
    });
    const screens = tree.root.findAll(
      node => typeof node.props.onDismissed === 'function',
    );
    expect(screens.length).toBeGreaterThan(0);
    const top = screens[screens.length - 1];
    expect(top.props.stackAnimation).toBe('none');
    expect(top.props.gestureEnabled).toBe(false);
    await act(async () => {
      top.props.onDismissed({ nativeEvent: { dismissCount: 1 } });
    });
    expect(changed).toHaveBeenLastCalledWith(
      expect.objectContaining({ name: 'chat', sessionId: 's1' }),
    );
    await act(async () => {
      tree.unmount();
    });
  });
  it('push 后返回复用原页面，参数同步不会把返回变成新 push', async () => {
    const mounts: string[] = [];
    let sequence = 0;
    function Scene({ page }: { page: Route }) {
      const [id] = useState(() => {
        mounts.push(page.name);
        return ++sequence;
      });
      return <Text testID={`scene-${page.name}`}>{id}</Text>;
    }
    const renderScene = (page: Route) => <Scene page={page} />;
    const onRouteChange = jest.fn();
    const view = (route: Route) => (
      <RouteNavigator
        route={route}
        onRouteChange={onRouteChange}
        renderScene={renderScene}
        motionReduced
        gesturesEnabled
      />
    );
    let tree!: Renderer.ReactTestRenderer;
    await act(async () => {
      tree = Renderer.create(view({ name: 'tasks' }));
    });
    const original = tree.root.findAllByProps({ testID: 'scene-tasks' })[0]
      .props.children;
    await act(async () => {
      tree.update(view({ name: 'newTask' }));
    });
    await act(async () => {
      tree.update(view({ name: 'project' }));
    });
    await act(async () => {
      tree.update(view({ name: 'newTask' }));
    });
    await act(async () => {
      tree.update(view({ name: 'tasks' }));
    });
    expect(
      tree.root.findAllByProps({ testID: 'scene-tasks' })[0].props.children,
    ).toBe(original);
    expect(mounts.filter(name => name === 'tasks')).toHaveLength(1);
    expect(mounts.filter(name => name === 'project')).toHaveLength(1);
    expect(mounts).toHaveLength(2);
    await act(async () => {
      tree.unmount();
    });
  });
});

it('设置及其子页推入独立原生卡片，逐级手势返回保留原对话实例与参数', async () => {
  const changed = jest.fn();
  const mounted: string[] = [];
  const main: Route = {
    name: 'chat',
    sessionId: 's1',
    cwd: '/repo',
    title: '正在看的任务',
  };
  function Scene({ page }: { page: Route }) {
    const [instance] = useState(() => {
      mounted.push(page.name);
      return mounted.length;
    });
    return (
      <Text testID={`settings-stack-${page.name}`}>
        {JSON.stringify({ page, instance })}
      </Text>
    );
  }
  let navigate: ((next: Route) => void) | undefined;
  function Controlled() {
    const [route, setRoute] = useState<Route>(main);
    navigate = setRoute;
    return (
      <>
        <RouteNavigator
          route={route}
          onRouteChange={next => {
            changed(next);
            setRoute(next);
          }}
          renderScene={page => <Scene page={page} />}
          motionReduced={false}
          gesturesEnabled
        />
      </>
    );
  }
  let tree!: Renderer.ReactTestRenderer;
  const top = () =>
    tree.root
      .findAll(
        node =>
          typeof node.type === 'string' &&
          typeof node.props.onDismissed === 'function',
      )
      .at(-1)!;
  const open = async (next: Route) => {
    await act(async () => navigate!(next));
    expect(top().props.stackAnimation).toBe('slide_from_right');
    expect(top().props.stackPresentation).toBe('push');
    expect(top().props.gestureEnabled).toBe(true);
  };
  const back = async (name: Route['name']) => {
    await act(async () =>
      top().props.onDismissed({ nativeEvent: { dismissCount: 1 } }),
    );
    expect(changed).toHaveBeenLastCalledWith(expect.objectContaining({ name }));
  };
  try {
    await act(async () => {
      tree = Renderer.create(<Controlled />);
    });
    await open({ name: 'settings' });
    for (const detail of [
      { name: 'appearance' },
      { name: 'roleConfig' },
    ] as Route[]) {
      await open(detail);
      await back('settings');
    }
    await open({ name: 'models' });
    await open({ name: 'modelForm', modelId: 'model-1' });
    await back('models');
    await back('settings');
    await back('chat');
    expect(changed).toHaveBeenLastCalledWith(main);
    expect(mounted.filter(name => name === 'chat')).toHaveLength(1);
    expect(mounted.filter(name => name === 'settings')).toHaveLength(1);
    await open({ name: 'accounts', returnTo: main });
    await back('chat');
    expect(changed).toHaveBeenLastCalledWith(main);
    expect(mounted.filter(name => name === 'chat')).toHaveLength(1);
  } finally {
    await act(async () => tree?.unmount());
  }
});

it('list sheets use content detents while the authorization browser retains its reading viewport', async () => {
  let tree!: Renderer.ReactTestRenderer;
  const view = (kind: 'model' | 'device' | 'webauth') => (
    <RouteNavigator
      route={{ name: 'sheet', kind }}
      onRouteChange={() => {}}
      renderScene={page => (
        <Text
          testID={`sheet-probe-${
            page.name === 'sheet' ? page.kind : page.name
          }`}
        >
          弹层内容
        </Text>
      )}
      motionReduced
      gesturesEnabled
    />
  );
  const detents = (kind: string) => {
    const values: unknown[] = [];
    let parent = tree.root.findByProps({
      testID: `sheet-probe-${kind}`,
    }).parent;
    while (parent) {
      if (parent.props.sheetAllowedDetents !== undefined)
        values.push(parent.props.sheetAllowedDetents);
      parent = parent.parent;
    }
    return values;
  };
  try {
    await act(async () => {
      tree = Renderer.create(view('model'));
    });
    expect(detents('model')).toContain('fitToContents');
    await act(async () => tree.update(view('device')));
    expect(detents('device')).toContain('fitToContents');
    await act(async () => tree.update(view('webauth')));
    expect(detents('webauth')).toContainEqual([0.92]);
  } finally {
    await act(async () => tree?.unmount());
  }
});
