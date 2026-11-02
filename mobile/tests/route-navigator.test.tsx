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
  it('原生滑动返回同步给 App，精简动效关闭原生转场', async () => {
    const changed = jest.fn();
    function Controlled() {
      const [route, setRoute] = useState<Route>({ name: 'tasks' });
      return (
        <>
          <Text
            testID="open-chat"
            onPress={() => setRoute({ name: 'chat', sessionId: 's1' })}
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
      tree.root.findByProps({ testID: 'open-chat' }).props.onPress();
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
      expect.objectContaining({ name: 'tasks' }),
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
    expect(mounts.filter(name => name === 'newTask')).toHaveLength(1);
    await act(async () => {
      tree.unmount();
    });
  });
});
