import React from 'react';
import { clearNativePages, nativePageContent, nativePageSnapshot, publishNativePage, subscribeNativePages } from '../src/ui/native-page-store';

afterEach(clearNativePages);

it('原生页面独立读取路由，渲染回调更新后不再使用旧闭包', () => {
  publishNativePage('tasks', { name: 'tasks' }, route => React.createElement('page', { title: `old-${route.name}` }));
  publishNativePage('chat:1', { name: 'chat', sessionId: '1' }, route => React.createElement('page', { title: `new-${route.name}` }));
  expect((nativePageContent('tasks') as React.ReactElement<{title: string}>).props.title).toBe('new-tasks');
  expect((nativePageContent('chat:1') as React.ReactElement<{title: string}>).props.title).toBe('new-chat');
});

it('发布通知已挂载的 Surface，取消订阅后不通知', () => {
  const listener = jest.fn();
  const before = nativePageSnapshot();
  const unsubscribe = subscribeNativePages(listener);
  publishNativePage('tasks', { name: 'tasks' }, () => null);
  expect(listener).toHaveBeenCalledTimes(1);
  expect(nativePageSnapshot()).toBeGreaterThan(before);
  unsubscribe();
  publishNativePage('settings', { name: 'settings' }, () => null);
  expect(listener).toHaveBeenCalledTimes(1);
});

it('账号边界清理后不能再渲染旧页面', () => {
  publishNativePage('tasks', { name: 'tasks' }, () => 'private-page');
  clearNativePages();
  expect(nativePageContent('tasks')).toBeNull();
});
