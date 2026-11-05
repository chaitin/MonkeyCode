import React from 'react';
import { ScrollView, StyleSheet } from 'react-native';
import Renderer, { act } from 'react-test-renderer';
import AssistantMessage from '../src/components/AssistantMessage';
import {
  ProcessDisclosure,
  ProcessDisclosureProvider,
  processGroupId,
} from '../src/ui/process-disclosure';
import { SettingsScope } from '../src/ui/settings/controls';
import type { ChatMessage, ToolCallDetail } from '../src/types';

it('caps each inner tool card at six rows and follows new calls, while leaving manual browsing alone', () => {
  jest.useFakeTimers();
  const store = new ProcessDisclosure();
  const id = processGroupId('reply', 'process');
  const batch = processGroupId(id, 'tools-call-0');
  store.sync(
    [
      { id, messageId: 'reply', kind: 'process' },
      { id: batch, messageId: 'reply', parentId: id, kind: 'tools' },
    ],
    [batch],
  );
  const calls: Record<string, ToolCallDetail> = {};
  const message: ChatMessage = {
    id: 'reply',
    at: 1,
    role: 'assistant',
    parts: [],
  };
  const add = () => {
    const key = `call-${message.parts.length}`;
    calls[key] = {
      id: key,
      name: 'Read',
      title: 'Read',
      status: 'completed',
      kind: 'read',
      input: { path: `${key}.ts` },
    };
    message.parts.push({ type: 'tool_call', toolCallId: key });
  };
  for (let i = 0; i < 8; i++) add();
  const element = () => (
    <SettingsScope>
      <ProcessDisclosureProvider value={store}>
        <AssistantMessage message={{ ...message }} toolCalls={{ ...calls }} />
      </ProcessDisclosureProvider>
    </SettingsScope>
  );
  let tree!: Renderer.ReactTestRenderer;
  try {
    act(() => {
      tree = Renderer.create(element());
    });
    const body = () => tree.root.findByType(ScrollView);
    const scroll = jest.spyOn(body().instance, 'scrollToEnd');
    act(() => {
      body().props.onContentSizeChange(300, 224);
      jest.advanceTimersByTime(20);
    });
    const capped = StyleSheet.flatten(body().props.style).height;
    expect(capped).toBeLessThanOrEqual(6 * 28);
    expect(scroll).toHaveBeenCalledWith({ animated: false });
    scroll.mockClear();
    act(() => {
      body().props.onScrollBeginDrag();
      body().props.onContentSizeChange(300, 250);
      jest.advanceTimersByTime(20);
    });
    expect(scroll).not.toHaveBeenCalled();
    act(() => {
      add();
      tree.update(element());
    });
    act(() => {
      body().props.onContentSizeChange(300, 280);
      jest.advanceTimersByTime(20);
    });
    expect(StyleSheet.flatten(body().props.style).height).toBe(capped);
    expect(scroll).toHaveBeenCalledWith({ animated: false });
  } finally {
    act(() => tree?.unmount());
    store.dispose();
    jest.restoreAllMocks();
    jest.useRealTimers();
  }
});
