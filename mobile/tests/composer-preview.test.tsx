import React from 'react';
import { TextInput } from 'react-native';
import ReactTestRenderer, { act } from 'react-test-renderer';
import { AppInput, ComposerSurface } from '../src/ui/app-design';
import { SettingsScope } from '../src/ui/settings/controls';

jest.mock('../src/ui/motion', () => ({ useMotionReduced: () => true }));

it('收起时以单行尾部省略预览草稿，展开和再次收起不重挂载或截断原生输入内容', async () => {
  const draft =
    '第一行的完整任务描述，需要保留所有内容。\n第二行补充要求。\n第三行说明。';
  const inputRef = React.createRef<TextInput>();
  function Harness() {
    const [expanded, setExpanded] = React.useState(false);
    return (
      <ComposerSurface compact={!expanded}>
        <AppInput
          ref={inputRef}
          testID="preview-input"
          value={draft}
          multiline
          onFocus={() => setExpanded(true)}
          onBlur={() => setExpanded(false)}
        />
      </ComposerSurface>
    );
  }
  let tree!: ReactTestRenderer.ReactTestRenderer;
  await act(async () => {
    tree = ReactTestRenderer.create(
      <SettingsScope>
        <Harness />
      </SettingsScope>,
    );
  });
  const native = inputRef.current!;
  const focus = jest.spyOn(native, 'focus');
  const preview = () =>
    tree.root.findByProps({ testID: 'preview-input-preview-text' });
  expect(preview().props.numberOfLines).toBe(1);
  expect(preview().props.ellipsizeMode).toBe('tail');
  expect(preview().props.children).not.toMatch(/[\r\n]/);
  expect(tree.root.findByType(TextInput).props.value).toBe(draft);
  await act(async () =>
    tree.root
      .findAll(
        node =>
          node.props.testID === 'preview-input-preview' &&
          typeof node.props.onPress === 'function',
      )[0]
      .props.onPress(),
  );
  expect(focus).toHaveBeenCalledTimes(1);
  await act(async () =>
    tree.root.findByType(TextInput).props.onFocus({ nativeEvent: {} }),
  );
  expect(
    tree.root.findAllByProps({ testID: 'preview-input-preview-text' }),
  ).toHaveLength(0);
  expect(inputRef.current).toBe(native);
  expect(tree.root.findByType(TextInput).props.value).toBe(draft);
  await act(async () =>
    tree.root.findByType(TextInput).props.onBlur({ nativeEvent: {} }),
  );
  expect(preview().props.ellipsizeMode).toBe('tail');
  expect(inputRef.current).toBe(native);
  expect(tree.root.findByType(TextInput).props.value).toBe(draft);
  await act(async () => tree.unmount());
});
