/**
 * [INPUT]: 依赖 ChatScreen 与 mock 的 chat store。
 * [OUTPUT]: 锁定加载态容器占满剩余空间并居中。
 * [POS]: 加载态布局回归；真机上加载一闪而过，只能靠测试防止退回旧样式。
 * [PROTOCOL]: 见 docs/IMPLEMENTATION-PLAN.md 13.4 通用状态。
 */

/** 验证加载态容器占满剩余空间并居中（真机上加载一闪而过，用测试锁住布局）。 */
import React from 'react';
import ReactTestRenderer from 'react-test-renderer';

jest.mock('../src/store/chat', () => ({
  useChat: () => ({
    phase: 'ready', sending: false, pendingInteraction: null,
    messages: [], toolCalls: {}, modes: null, title: 't', status: 'idle',
    loading: true, loadingOlder: false, hasOlder: false, error: null,
    plan: [], tasks: [], cwd: null, branch: null, syncing: false, queued: [], usage: null, compaction: null,
    modelId: null, models: [], loadingModels: false,
    retry: jest.fn(), loadOlder: jest.fn(), send: jest.fn(), cancel: jest.fn(),
    answerPermission: jest.fn(), answerQuestion: jest.fn(),
    loadModels: jest.fn(async () => undefined),
    selectModel: jest.fn(async () => undefined),
  }),
}));

test('loading 容器 flex:1 且居中', async () => {
  const { ChatScreen } = require('../src/screens/ChatScreen');
  let tree: any;
  await ReactTestRenderer.act(async () => {
    tree = ReactTestRenderer.create(
      <ChatScreen machineId="m" sessionId="s" onBack={() => {}} />,
    );
  });
  const node = tree.root.find(
    (n: any) => n.props.testID === 'chat-loading' && typeof n.type === 'string',
  );
  const flat = Array.isArray(node.props.style)
    ? Object.assign({}, ...node.props.style.flat())
    : node.props.style;
  console.log('loading style:', JSON.stringify(flat));
  expect(flat.flex).toBe(1);
  expect(flat.justifyContent).toBe('center');
  await ReactTestRenderer.act(async () => tree.unmount());
});
