import { createContext } from 'react';
import { showToast } from './toast';

// 使用稳定消息 ID；前插一页历史会移动所有 index，但不应被当作整页卸载重挂。
function changes(before: Map<string, number>, after: Map<string, number>, anchor?: string, inverted = false) {
  function side(from: Map<string, number>, other: Map<string, number>) {
    const shared = [...from].filter(([id]) => other.has(id)).map(([, i]) => i).sort((a,b) => a-b);
    const pivot = (anchor && from.has(anchor)) ? from.get(anchor)! : shared[Math.floor(shared.length / 2)];
    let above = 0, below = 0, unknown = 0;
    const sampleIndices: number[] = [];
    for (const [id, index] of from) {
      if (other.has(id)) continue;
      if (sampleIndices.length < 12) sampleIndices.push(index);
      if (pivot === undefined) unknown++;
      else if (inverted ? index > pivot : index < pivot) above++;
      else below++;
    }
    return { above, below, unknown, pivot: pivot ?? null, sampleIndices };
  }
  return { removed: side(before, after), added: side(after, before) };
}
function summary({removed, added}: ReturnType<typeof changes>) {
  return [[removed,'−'],[added,'+']].flatMap(pair => {
    const [s, sign] = pair as [typeof added, string];
    return [s.above && '上方'+sign+s.above, s.below && '下方'+sign+s.below, s.unknown && '无共同锚点'+sign+s.unknown].filter(Boolean);
  }).join('、');
}
export function countChanges(before: Map<string, number>, after: Map<string, number>, anchor?: string) {
  return summary(changes(before, after, anchor));
}
function bounds(rows: Map<string, number>) {
  let first = Infinity, last = -Infinity;
  for (const i of rows.values()) { first = Math.min(first, i); last = Math.max(last, i); }
  return { count: rows.size, first: rows.size ? first : null, last: rows.size ? last : null };
}

export class ChatCountObserver {
  constructor(private readonly toastEnabled = true, private readonly audit?: (source: string, details: Record<string, unknown>) => void, private readonly inverted = false) {}
  anchor?: string;
  private cells = new Map<string, number>();
  private lastCells?: Map<string, number>;
  private lastData?: Map<string, number>;
  private dataNote = '';
  private timer?: ReturnType<typeof setTimeout>;
  cell(id: string, index?: number) {
    if (index === undefined) this.cells.delete(id);
    else this.cells.set(id, index);
    this.schedule();
  }
  data(messages: readonly {id: string; role: string}[]) {
    const next = new Map(messages.map((m, i) => [m.id, i]));
    if (this.lastData) {
      const delta = changes(this.lastData, next, this.anchor);
      const note = summary(delta);
      if (note) {
        this.audit?.('message-data', { before: bounds(this.lastData), after: bounds(next), ...delta });
        if (this.toastEnabled) {
          const turns = messages.reduce((total, m) => total + Number(m.role === 'user'), 0);
          this.dataNote += (this.dataNote ? '；' : '') + '消息数据：' + note + '（已加载 ' + turns + ' 轮）';
        }
      }
    }
    this.lastData = next;
    this.schedule();
  }
  private schedule() {
    if (this.timer !== undefined) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      const delta = this.lastCells && changes(this.lastCells, this.cells, this.anchor, this.inverted);
      const note = delta && summary(delta);
      if (this.audit && (!this.lastCells || note)) {
        this.audit('virtual-window', { baseline: !this.lastCells, batchMs: 350,
          before: this.lastCells ? bounds(this.lastCells) : null, after: bounds(this.cells),
          messageCount: this.lastData?.size, firstVisibleIndex: this.anchor ? this.lastData?.get(this.anchor) ?? null : null,
          ...delta });
      }
      this.lastCells = new Map(this.cells);
      const msg = [this.dataNote, note && '虚拟窗口：' + note].filter(Boolean).join('；');
      this.dataNote = '';
      if (msg && this.toastEnabled) showToast(msg);
    }, 350);
  }
  dispose() {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.dataNote = '';
    this.lastData = this.lastCells = undefined;
  }
}
export const ChatCountContext = createContext<ChatCountObserver | null>(null);
