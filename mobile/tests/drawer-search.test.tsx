import React from 'react';
import Renderer, { act } from 'react-test-renderer';
import { DrawerTaskSearch } from '../src/components/DrawerTaskSearch';
import { SettingsScope } from '../src/ui/settings/controls';

jest.mock(
  'react-native-safe-area-context',
  () => require('react-native-safe-area-context/jest/mock').default,
);
let tree: Renderer.ReactTestRenderer;
afterEach(() => act(() => tree?.unmount()));
const tasks = [
  { id: 'project', title: 'React Native 动画', group: '手机端项目' },
  { id: 'ordinary', title: '整理会议记录', group: '普通任务' },
];
function host(id: string) {
  return tree.root.find(
    node => node.props.testID === id && typeof node.type === 'string',
  );
}
async function mount(
  overrides: {
    loading?: boolean;
    error?: string;
    onLocate?: (id: string) => void;
  } = {},
) {
  await act(async () => {
    tree = Renderer.create(
      <SettingsScope>
        <DrawerTaskSearch
          tasks={tasks}
          loading={false}
          onLocate={jest.fn()}
          {...overrides}
        />
      </SettingsScope>,
      {
        createNodeMock: () => ({
          measure: (callback: (...args: number[]) => void) =>
            callback(0, 0, 300, 46, 16, 120),
        }),
      },
    );
  });
  for (const node of tree.root.findAll(() => true)) {
    if (jest.isMockFunction(node.instance?.measure)) {
      node.instance.measure.mockImplementation(
        (callback: (...args: number[]) => void) =>
          callback(0, 0, 300, 46, 16, 120),
      );
    }
  }
}
async function search(query: string) {
  await act(async () => {
    host('drawer-task-search').props.onFocus({});
    host('drawer-task-search').props.onChangeText(query);
  });
}
async function press(id: string) {
  const target = tree.root.findAll(
    node =>
      node.props.testID === id && typeof node.props.onPress === 'function',
  )[0];
  await act(async () => target.props.onPress());
}
it('shows title matches in its own popup, ignores casing and whitespace, and locates the chosen task', async () => {
  const locate = jest.fn();
  await mount({ onLocate: locate });
  await search('  REACT  ');
  expect(host('drawer-search-result-project')).toBeTruthy();
  expect(
    tree.root.findAllByProps({ testID: 'drawer-search-result-ordinary' }),
  ).toHaveLength(0);
  expect(
    tree.root.findAllByProps({ children: '手机端项目' }).length,
  ).toBeGreaterThan(0);
  await press('drawer-search-result-project');
  expect(locate).toHaveBeenCalledWith('project');
  expect(host('drawer-task-search').props.value).toBe('');
  expect(
    tree.root.findAllByProps({ testID: 'drawer-search-result-project' }),
  ).toHaveLength(0);
});
it('searches task titles rather than project names and can clear an empty result', async () => {
  await mount();
  await search('手机端项目');
  expect(
    tree.root.findAllByProps({ children: '未找到匹配的任务' }).length,
  ).toBeGreaterThan(0);
  await press('drawer-search-clear');
  expect(host('drawer-task-search').props.value).toBe('');
  expect(
    tree.root.findAllByProps({ children: '未找到匹配的任务' }),
  ).toHaveLength(0);
});
