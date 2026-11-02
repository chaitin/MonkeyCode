/** 用 test renderer 检查 ChatScreen 的布局样式是否带 flexShrink。 */
import React from 'react';
import ReactTestRenderer from 'react-test-renderer';

jest.mock('../src/store/chat', () => ({
  useChat: () => ({
    phase: 'ready', sending: false, pendingInteraction: null,
    messages: [{ id: 'm1', role: 'assistant', at: 1, parts: [{ type: 'text', text: 'x' }] }],
    toolCalls: {}, title: 't', loading: false, loadingOlder: false,
    hasOlder: false, error: null, retry: jest.fn(), loadOlder: jest.fn(),
    send: jest.fn(), cancel: jest.fn(), answerPermission: jest.fn(), answerQuestion: jest.fn(),
  }),
}));

test('Composer 容器带 flexShrink:0', () => {
  const { Composer } = require('../src/components/Composer');
  let tree: any;
  ReactTestRenderer.act(() => {
    tree = ReactTestRenderer.create(<Composer sending={false} onSend={() => {}} onCancel={() => {}} />);
  });
  const host = tree.root.find((n: any) => n.props.testID === 'chat-composer' && typeof n.type === 'string');
  const flat = Array.isArray(host.props.style) ? Object.assign({}, ...host.props.style.flat()) : host.props.style;
  console.log('composer style:', JSON.stringify(flat));
  expect(flat.flexShrink).toBe(0);
});
