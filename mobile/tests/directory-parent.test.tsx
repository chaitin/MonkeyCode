import React from 'react';
import Renderer, { act } from 'react-test-renderer';
import { Alert, FlatList } from 'react-native';
import { listProjects } from '../src/api/projects';
import { createNewProject } from '../src/store/projects';
import AsyncStorage from '@react-native-async-storage/async-storage';
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest'),
);
jest.mock('../src/api/projects', () => ({
  ...jest.requireActual('../src/api/projects'),
  listProjects: jest.fn(),
}));
jest.mock('../src/store/projects', () => ({ createNewProject: jest.fn() }));
import { DirectoryScreen } from '../src/screens/DirectoryScreen';
import { listDirectories, type DirectoryPage } from '../src/api/directories';

jest.mock(
  'react-native-safe-area-context',
  () => require('react-native-safe-area-context/jest/mock').default,
);
jest.mock('../src/store/devices', () => ({
  useDevices: () => ({ devices: [] }),
}));
jest.mock('../src/store/sessions', () => ({
  acquireRuntime: () => ({ client: {} }),
  releaseRuntime: jest.fn(),
  ensureConnected: async () => undefined,
}));
jest.mock('../src/api/directories', () => ({
  ...jest.requireActual('../src/api/directories'),
  listDirectories: jest.fn(),
}));
const list = listDirectories as jest.Mock;
let tree: Renderer.ReactTestRenderer;
const page = (parent: string | null): DirectoryPage => ({
  target: { serverId: '', userId: '', machineId: 'm' },
  path: parent ? '/work/project' : '/',
  parent,
  roots: [],
  entries: [],
  revision: 'r',
  nextOffset: null,
});
const parentButton = () =>
  tree.root.find(
    node =>
      node.props.testID === 'directory-parent' &&
      typeof node.props.onPress === 'function',
  );
async function mount() {
  await act(async () => {
    tree = Renderer.create(
      <DirectoryScreen machineId="m" onBack={jest.fn()} onPick={jest.fn()} />,
    );
  });
}
beforeEach(() => list.mockReset());
afterEach(async () => {
  if (tree) await act(async () => tree.unmount());
});
it('shows the parent pill even without root shortcuts and opens the reported parent at its first page', async () => {
  list.mockResolvedValue(page('/work'));
  await mount();
  expect(parentButton().props.disabled).toBe(false);
  await act(async () => parentButton().props.onPress());
  expect(list).toHaveBeenLastCalledWith(expect.anything(), {
    path: '/work',
    offset: 0,
  });
});
it('加载中和根目录均不显示返回上一层', async () => {
  let resolve!: (value: ReturnType<typeof page>) => void;
  list.mockImplementationOnce(
    () =>
      new Promise(done => {
        resolve = done;
      }),
  );
  await mount();
  expect(tree.root.findAllByProps({ testID: 'directory-parent' })).toHaveLength(
    0,
  );
  await act(async () => resolve(page(null)));
  expect(tree.root.findAllByProps({ testID: 'directory-parent' })).toHaveLength(
    0,
  );
  expect(list).toHaveBeenCalledTimes(1);
});

const entriesList = () =>
  tree.root
    .findAllByType(FlatList)
    .find(node => node.props.testID === 'directory-list')!;
const entry = (name: string) => ({ name, path: `/work/project/${name}` });
const press = (id: string) =>
  tree.root
    .find(
      node =>
        node.props.testID === id && typeof node.props.onPress === 'function',
    )
    .props.onPress();

it('从目录添加项目需确认；新项目已选中但须点底部才提交，下次从最近使用打开', async () => {
  const pick = jest.fn();
  const project = {
    id: 'p',
    name: 'demo',
    cwd: '/work/project/demo',
    missing: false,
  };
  await AsyncStorage.clear();
  list.mockResolvedValue({ ...page('/work'), entries: [entry('demo')] });
  (listProjects as jest.Mock).mockResolvedValue([project]);
  (createNewProject as jest.Mock).mockResolvedValue(project);
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  const open = async () => {
    await act(async () => {
      tree = Renderer.create(
        <DirectoryScreen
          machineId="m"
          accountKey="account"
          onBack={jest.fn()}
          onPick={pick}
        />,
      );
    });
  };
  try {
    await open();
    await act(async () => press('directory-add-/work/project/demo'));
    expect(createNewProject).not.toHaveBeenCalled();
    expect(alert.mock.calls[0][1]).toBe(project.cwd);
    await act(async () => {
      await alert.mock.calls[0][2]?.[1].onPress?.();
    });
    expect(createNewProject).toHaveBeenCalledWith('m', 'demo', project.cwd);
    expect(
      tree.root.findAllByProps({ accessibilityRole: 'radio' })[0].props
        .accessibilityState.checked,
    ).toBe(true);
    expect(pick).not.toHaveBeenCalled();
    await act(async () => press('directory-confirm'));
    expect(pick).toHaveBeenCalledWith(project.cwd, {
      id: 'p',
      name: 'demo',
      cwd: project.cwd,
    });
    await act(async () => tree.unmount());
    await open();
    expect(
      tree.root.findAllByProps({ testID: 'directory-tab-recent' })[0].props
        .accessibilityState.selected,
    ).toBe(true);
    const radio = tree.root.findAllByProps({ accessibilityRole: 'radio' })[0];
    await act(async () => radio.props.onPress());
    expect(pick).toHaveBeenCalledTimes(1);
    await act(async () => press('directory-confirm'));
    expect(pick).toHaveBeenCalledTimes(2);
  } finally {
    alert.mockRestore();
  }
});

it('appends on scroll, preserves loaded rows, and suppresses duplicate requests', async () => {
  list.mockResolvedValueOnce({
    ...page('/work'),
    entries: [entry('a')],
    nextOffset: 100,
  });
  await mount();
  expect(tree.root.findAllByProps({ testID: 'directory-next' })).toHaveLength(
    0,
  );
  expect(tree.root.findAllByProps({ testID: 'directory-prev' })).toHaveLength(
    0,
  );
  let resolve!: (value: DirectoryPage) => void;
  list.mockImplementationOnce(
    () =>
      new Promise(done => {
        resolve = done;
      }),
  );
  await act(async () => {
    entriesList().props.onEndReached();
    entriesList().props.onEndReached();
  });
  expect(list).toHaveBeenCalledTimes(2);
  expect(list).toHaveBeenLastCalledWith(expect.anything(), {
    path: '/work/project',
    offset: 100,
    revision: 'r',
  });
  expect(entriesList().props.data).toEqual([entry('a')]);
  await act(async () => resolve({ ...page('/work'), entries: [entry('b')] }));
  expect(entriesList().props.data).toEqual([entry('a'), entry('b')]);
  await act(async () => entriesList().props.onEndReached());
  expect(list).toHaveBeenCalledTimes(2);
});

it('retains entries after a continuation failure and retries the same cursor', async () => {
  list.mockResolvedValueOnce({
    ...page('/work'),
    entries: [entry('a')],
    nextOffset: 100,
  });
  await mount();
  list.mockRejectedValueOnce({ code: 'network_error' });
  await act(async () => entriesList().props.onEndReached());
  expect(entriesList().props.data).toEqual([entry('a')]);
  await act(async () => entriesList().props.onEndReached());
  expect(list).toHaveBeenCalledTimes(2);
  list.mockResolvedValueOnce({ ...page('/work'), entries: [entry('b')] });
  await act(async () => press('directory-retry-more'));
  expect(list).toHaveBeenLastCalledWith(expect.anything(), {
    path: '/work/project',
    offset: 100,
    revision: 'r',
  });
  expect(entriesList().props.data).toEqual([entry('a'), entry('b')]);
});

it('reloads a changed directory instead of mixing revisions', async () => {
  list.mockResolvedValueOnce({
    ...page('/work'),
    entries: [entry('a')],
    nextOffset: 100,
  });
  await mount();
  list.mockRejectedValueOnce({ data: { reason: 'directory_changed' } });
  await act(async () => entriesList().props.onEndReached());
  list.mockResolvedValueOnce({
    ...page('/work'),
    revision: 'r2',
    entries: [entry('new')],
  });
  await act(async () => press('directory-retry-more'));
  expect(list).toHaveBeenLastCalledWith(expect.anything(), {
    path: '/work/project',
    offset: 0,
  });
  expect(entriesList().props.data).toEqual([entry('new')]);
});

it('ignores a late continuation after navigating to the parent', async () => {
  list.mockResolvedValueOnce({
    ...page('/work'),
    entries: [entry('a')],
    nextOffset: 100,
  });
  await mount();
  let resolve!: (value: DirectoryPage) => void;
  list.mockImplementationOnce(
    () =>
      new Promise(done => {
        resolve = done;
      }),
  );
  await act(async () => entriesList().props.onEndReached());
  list.mockResolvedValueOnce({
    ...page('/'),
    path: '/work',
    entries: [{ name: 'project', path: '/work/project' }],
  });
  await act(async () => parentButton().props.onPress());
  await act(async () =>
    resolve({ ...page('/work'), entries: [entry('late')] }),
  );
  expect(entriesList().props.data).toEqual([
    { name: 'project', path: '/work/project' },
  ]);
});
