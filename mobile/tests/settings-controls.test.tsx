/** Exercise real HeroUI compound components, including context and native input refs. */
import React, { useState } from 'react';
import { TextInput, Text } from 'react-native';
import Renderer, { act } from 'react-test-renderer';
import { Switch } from 'heroui-native/switch';
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest'),
);
import {
  SettingsScope,
  SettingsField,
  SettingsInput,
  SettingsControlField,
} from '../src/ui/settings/controls';

const trees = new Set<Renderer.ReactTestRenderer>();
afterEach(async () => {
  await act(async () => trees.forEach(tree => tree.unmount()));
  trees.clear();
});
async function mount(
  element: React.ReactElement,
  options?: Renderer.TestRendererOptions,
) {
  let tree!: Renderer.ReactTestRenderer;
  await act(async () => {
    tree = Renderer.create(<SettingsScope>{element}</SettingsScope>, options);
  });
  trees.add(tree);
  return tree;
}

it('the row and switch indicator update the same controlled value once per press', async () => {
  const changed = jest.fn();
  function Control({ disabled = false }: { disabled?: boolean }) {
    const [value, setValue] = useState(false);
    return (
      <SettingsControlField
        testID="toggle"
        label="精简动效"
        description="减少页面动画"
        disabled={disabled}
        value={value}
        onValueChange={next => {
          changed(next);
          setValue(next);
        }}
      />
    );
  }
  const tree = await mount(<Control />);
  const row = () =>
    tree.root
      .findAll(
        node =>
          node.props.testID === 'toggle' &&
          typeof node.props.onPress === 'function',
      )
      .slice(-1)[0];
  await act(async () => row().props.onPress({ nativeEvent: {} }));
  expect(changed.mock.calls).toEqual([[true]]);
  expect(row().props.accessibilityState.checked).toBe(true);
  await act(async () =>
    tree.root
      .findByType(Switch)
      .findAll(node => typeof node.props.onPress === 'function')
      .slice(-1)[0]
      .props.onPress({ nativeEvent: {} }),
  );
  expect(changed.mock.calls).toEqual([[true], [false]]);
  expect(row().props.accessibilityState.checked).toBe(false);
  await act(async () =>
    tree.update(
      <SettingsScope>
        <Control disabled />
      </SettingsScope>,
    ),
  );
  await act(async () => row().props.onPress({ nativeEvent: {} }));
  expect(changed).toHaveBeenCalledTimes(2);
  expect(row().props.accessibilityState.disabled).toBe(true);
});

it('a field label focuses the native input while preserving an external ref', async () => {
  const inputRef = React.createRef<TextInput>();
  const tree = await mount(
    <SettingsField label="昵称" description="对话中显示的名称">
      <SettingsInput ref={inputRef} testID="nickname" />
    </SettingsField>,
  );
  expect(inputRef.current).not.toBeNull();
  const focus = jest.spyOn(inputRef.current!, 'focus');
  const input = tree.root.findByType(TextInput);
  expect(input.props.accessibilityLabel).toBe('昵称');
  expect(input.props.accessibilityHint).toBe('对话中显示的名称');
  const label = tree.root
    .findAll(
      node => node.props.nativeID === input.props.accessibilityLabelledBy,
    )
    .slice(-1)[0];
  expect(input.props.accessibilityLabelledBy).toBe(label.props.nativeID);
  await act(async () =>
    tree.root
      .findAll(node => typeof node.props.onPress === 'function')
      .slice(-1)[0]
      .props.onPress({ nativeEvent: {} }),
  );
  expect(focus).toHaveBeenCalledTimes(1);
  expect(inputRef.current?.focus).toBe(focus);
});

it('field context disables editing and exposes its validation message', async () => {
  const tree = await mount(
    <SettingsField label="上游地址" isDisabled error="上游地址格式不正确">
      <SettingsInput testID="endpoint" />
    </SettingsField>,
  );
  expect(tree.root.findByType(TextInput).props.editable).toBe(false);
  expect(
    tree.root
      .findAllByType(Text)
      .some(node => node.props.children === '上游地址格式不正确'),
  ).toBe(true);
});
