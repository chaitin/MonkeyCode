import React from 'react';
import Renderer, { act } from 'react-test-renderer';
import { DeviceEventEmitter, NativeModules, Text } from 'react-native';
import { useNativePageReady } from '../src/ui/NativePage';

function Probe({ pageKey }: { pageKey: string }) {
  return <Text>{useNativePageReady(pageKey) ? 'content' : 'spinner'}</Text>;
}

beforeEach(() => {
  NativeModules.NativePageTrial = { isPageReady: jest.fn(async () => false) };
});

it('对话等本页原生动画结束后才允许挂载，忽略其它页的回执', async () => {
  let tree!: Renderer.ReactTestRenderer;
  await act(async () => { tree = Renderer.create(<Probe pageKey="chat:1" />); });
  expect(tree.root.findByType(Text).props.children).toBe('spinner');
  await act(async () => { DeviceEventEmitter.emit('MonkeyNativePageReady', 'chat:2'); });
  expect(tree.root.findByType(Text).props.children).toBe('spinner');
  await act(async () => { DeviceEventEmitter.emit('MonkeyNativePageReady', 'chat:1'); });
  expect(tree.root.findByType(Text).props.children).toBe('content');
  await act(async () => tree.unmount());
});

it('错过动画结束事件时读取原生快照，避免永久 spinner', async () => {
  NativeModules.NativePageTrial.isPageReady.mockResolvedValue(true);
  let tree!: Renderer.ReactTestRenderer;
  await act(async () => { tree = Renderer.create(<Probe pageKey="chat:1" />); });
  expect(tree.root.findByType(Text).props.children).toBe('content');
  await act(async () => tree.unmount());
});

it('非对话页不等待，对话换 key 后重新等待', async () => {
  let tree!: Renderer.ReactTestRenderer;
  await act(async () => { tree = Renderer.create(<Probe pageKey="settings" />); });
  expect(tree.root.findByType(Text).props.children).toBe('content');
  expect(NativeModules.NativePageTrial.isPageReady).not.toHaveBeenCalled();
  await act(async () => { tree.update(<Probe pageKey="chat:1" />); DeviceEventEmitter.emit('MonkeyNativePageReady', 'chat:1'); });
  await act(async () => { tree.update(<Probe pageKey="chat:2" />); });
  expect(tree.root.findByType(Text).props.children).toBe('spinner');
  await act(async () => tree.unmount());
});
