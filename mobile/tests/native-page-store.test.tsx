import React from 'react';
import { clearNativePages, nativePageContent, nativePageRevision, publishNativePage, subscribeNativePage } from '../src/ui/native-page-store';

afterEach(clearNativePages);

it('原生页面独立读取路由，渲染回调更新后不再使用旧闭包', () => {
  publishNativePage('tasks', { name: 'tasks' }, route => React.createElement('page', { title: `old-${route.name}` }));
  publishNativePage('chat:1', { name: 'chat', sessionId: '1' }, route => React.createElement('page', { title: `new-${route.name}` }));
  expect((nativePageContent('tasks') as React.ReactElement<{title: string}>).props.title).toBe('new-tasks');
  expect((nativePageContent('chat:1') as React.ReactElement<{title: string}>).props.title).toBe('new-chat');
});

it('发布只通知本页，其它已挂载页面不连带重渲染', () => {
  const tasksListener = jest.fn();
  const settingsListener = jest.fn();
  const unsubscribeTasks = subscribeNativePage('tasks', tasksListener);
  const unsubscribeSettings = subscribeNativePage('settings', settingsListener);
  const before = nativePageRevision('tasks');

  publishNativePage('settings', { name: 'settings' }, () => null);
  expect(settingsListener).toHaveBeenCalledTimes(1);
  expect(tasksListener).not.toHaveBeenCalled();
  expect(nativePageRevision('tasks')).toBe(before);

  publishNativePage('tasks', { name: 'tasks' }, () => null);
  expect(tasksListener).toHaveBeenCalledTimes(1);
  expect(nativePageRevision('tasks')).toBeGreaterThan(before);

  unsubscribeTasks();
  unsubscribeSettings();
  publishNativePage('tasks', { name: 'tasks' }, () => null);
  expect(tasksListener).toHaveBeenCalledTimes(1);
});

it('常驻页面在其它页面发布时仍跟随最新的渲染闭包', () => {
  const liveListener = jest.fn();
  const unsubscribe = subscribeNativePage('tasks', liveListener);
  publishNativePage('tasks', { name: 'tasks' }, () => null, { live: true });
  expect(liveListener).toHaveBeenCalledTimes(1);

  publishNativePage('settings', { name: 'settings' }, () => null);
  expect(liveListener).toHaveBeenCalledTimes(2);
  unsubscribe();
});

it('账号边界清理后不能再渲染旧页面', () => {
  publishNativePage('tasks', { name: 'tasks' }, () => 'private-page');
  clearNativePages();
  expect(nativePageContent('tasks')).toBeNull();
});
