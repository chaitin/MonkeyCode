/**
 * [INPUT]: 依赖 src/session/queue 的归一函数，样本形状取自 `_monkeyai/session/queue` 与 session/state 通知。
 * [OUTPUT]: 覆盖快照结构校验、修订号处理与附件名归一。
 * [POS]: 队列归一的协议回归；不连设备，只喂原始 JSON。
 * [PROTOCOL]: 缺 queue.messages 必须是「没看懂」而不是「队列空了」——后者会抹掉本地占位。
 */

import { normalizeQueueSnapshot } from '../src/session/queue';

describe('队列快照归一', () => {
  it('完整快照带出修订号、暂停状态与附件名', () => {
    const snapshot = normalizeQueueSnapshot({
      sessionId: 's',
      eventSeq: 12,
      queue: {
        paused: true,
        submittingId: 'q1',
        preparationId: 'prep-9',
        editingIds: ['q2', 3, null],
        messages: [
          {
            id: 'q1',
            text: '继续把日志贴上',
            attachments: [
              { name: 'server.log', path: 'uploads/server.log', isImage: false },
              { name: 'shot.png', path: 'uploads/shot.png', isImage: true },
            ],
          },
          {
            id: 'q2',
            text: '然后重启服务',
            attachments: [],
          },
        ],
      },
    });

    expect(snapshot).toEqual({
      eventSeq: 12,
      paused: true,
      submittingId: 'q1',
      preparationId: 'prep-9',
      editingIds: ['q2'],
      messages: [
        {
          id: 'q1',
          text: '继续把日志贴上',
          attachments: ['server.log', 'shot.png'],
        },
        { id: 'q2', text: '然后重启服务', attachments: [] },
      ],
    });
  });

  it('缺 queue.messages 时返回 null，不能当成空队列', () => {
    expect(normalizeQueueSnapshot({ sessionId: 's', eventSeq: 1 })).toBeNull();
    expect(
      normalizeQueueSnapshot({ sessionId: 's', queue: { paused: false } }),
    ).toBeNull();
    expect(normalizeQueueSnapshot(null)).toBeNull();
    expect(normalizeQueueSnapshot('{}')).toBeNull();
  });

  it('空 messages 是合法的「队列已空」', () => {
    expect(
      normalizeQueueSnapshot({
        eventSeq: 3,
        queue: { paused: false, messages: [] },
      }),
    ).toMatchObject({ eventSeq: 3, messages: [] });
  });

  it('没有 id 的条目丢掉，缺名字的附件给占位', () => {
    const snapshot = normalizeQueueSnapshot({
      eventSeq: 4,
      queue: {
        messages: [
          { text: '没有 id，没法撤销' },
          { id: 'q1', text: '有附件', attachments: [{ path: 'uploads/a.txt' }] },
        ],
      },
    });

    expect(snapshot?.messages).toEqual([
      { id: 'q1', text: '有附件', attachments: ['附件'] },
    ]);
  });

  it('修订号缺失或不是非负整数时留 null，交由调用方决定是否去重', () => {
    const base = { queue: { paused: false, messages: [] } };
    expect(normalizeQueueSnapshot(base)?.eventSeq).toBeNull();
    expect(normalizeQueueSnapshot({ ...base, eventSeq: -1 })?.eventSeq).toBeNull();
    expect(normalizeQueueSnapshot({ ...base, eventSeq: 1.5 })?.eventSeq).toBeNull();
    expect(normalizeQueueSnapshot({ ...base, eventSeq: '9' })?.eventSeq).toBeNull();
    expect(normalizeQueueSnapshot({ ...base, eventSeq: 0 })?.eventSeq).toBe(0);
  });
});
