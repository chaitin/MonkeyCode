import { normalizeDeliveries, normalizeMessage } from '../src/session/normalize';
import { deliveryCardsByMessage, mergeDeliveries } from '../src/lib/deliveries';
import { toolRowLabel } from '../src/lib/tool-presentation';

it('交付早于结束通知时先隐藏；历史旧修订不覆盖新回执，且一轮只显示一次', () => {
  const [record] = normalizeDeliveries([{id: 'd', turnId: 't', messageId: 'a1', toolCallId: 'c', revision: 2, items: [{id: 'f', title: '报告', target: '/report.md', kind: 'file'}]}]);
  const first = normalizeMessage({id: 'a1', role: 'assistant', turnId: 't', endedAt: 10, parts: [{type:'text',text:'处理中'}]})!;
  const last = {...first, id: 'a2', endedAt: undefined};
  const records = mergeDeliveries([record], [{...record, revision: 1, items: []}, record]);
  expect(deliveryCardsByMessage([first, last], records).size).toBe(0);
  expect([...deliveryCardsByMessage([first, {...last, endedAt: 20}], records)]).toEqual([['a2', record.items]]);
});

it('记忆摘要只展示范围和主题，不把记忆正文带进执行过程', () => {
  const label = toolRowLabel({id:'x', name:'MemoryWrite', title:'MemoryWrite', kind:'other', status:'completed', input:{scope:'project', id:'style', body:'不应显示'}});
  expect(label).toContain('项目记忆');
  expect(label).toContain('style');
  expect(label).not.toContain('不应显示');
});
