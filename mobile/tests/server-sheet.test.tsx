import React from 'react';
import Renderer, { act } from 'react-test-renderer';
import { ServerSheet } from '../src/components/ServerSheet';
import { SheetContent } from '../src/components/SheetContent';
jest.mock(
  'react-native-safe-area-context',
  () => require('react-native-safe-area-context/jest/mock').default,
);
it('uses the common sheet, omits the hint/cancel row, and submits a normalized address once', async () => {
  const submit = jest.fn(),
    close = jest.fn();
  let tree!: Renderer.ReactTestRenderer;
  await act(async () => {
    tree = Renderer.create(
      <ServerSheet serverUrl="example.com" onSubmit={submit} onClose={close} />,
    );
  });
  expect(tree.root.findByType(SheetContent).props.onClose).toBe(close);
  expect(JSON.stringify(tree.toJSON())).not.toMatch(/会自动补|只填域名|取消/);
  const button = tree.root.find(
    node =>
      node.props.testID === 'login-submit' &&
      typeof node.props.onPress === 'function',
  );
  await act(async () => {
    button.props.onPress();
    button.props.onPress();
  });
  expect(submit).toHaveBeenCalledTimes(1);
  expect(submit).toHaveBeenCalledWith('https://example.com');
  await act(async () => tree.unmount());
});
