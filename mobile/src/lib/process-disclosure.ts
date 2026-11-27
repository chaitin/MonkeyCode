/**
 * [INPUT]: Stable process IDs for a task and native message-cell measurements.
 * [OUTPUT]: Latest-group and visit-entry expansion, delayed folding, bulk folding and scroll anchors.
 * [POS]: Task-local disclosure state; timers never redraw the transcript itself.
 * [PROTOCOL]: See docs/UI-COMPOSITION.md, conversation turns and execution cards.
 *            Locked groups（本轮还没跑完的最新过程）既不计入 openCount，
 *            也不被 collapseAll 关闭：正在执行的过程不给「收起」（T31）。
 */
export interface ProcessGroupRef {
  id: string;
  messageId: string;
  kind?: 'process' | 'tools';
  parentId?: string;
}
export interface MessageCellView {
  getBoundingClientRect(): { top: number; bottom: number };
}
export interface MessageLayout {
  index: number;
  y: number;
  height: number;
}
export class ProcessDisclosure {
  constructor(readonly scope = '') {}
  private groups = new Set<string>();
  private references = new Map<string, ProcessGroupRef>();
  private eligible = new Set<string>();
  private locked = new Set<string>();
  private latest: string | undefined;
  private focused: string | undefined;
  private open = new Set<string>();
  private timers = new Map<string, ReturnType<typeof setTimeout>>();
  private listeners = new Set<() => void>();
  private bulk = false;
  private revealOnEntry = false;
  readonly cellViews = new Map<string, MessageCellView>();
  readonly layouts = new Map<string, MessageLayout>();
  private layoutListeners = new Set<() => void>();
  private manualListeners = new Set<() => void>();

  subscribeManual = (listener: () => void) => {
    this.manualListeners.add(listener);
    return () => {
      this.manualListeners.delete(listener);
    };
  };
  beforeManualChange = () => {
    this.manualListeners.forEach(listener => listener());
  };

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  isOpen = (id: string) => this.open.has(id);
  isLocked = (id: string) => this.locked.has(id);
  /** 可收起的分组数量：锁定中的最新过程不算，避免只因为它就冒出收起入口。 */
  openCount = () => {
    let count = 0;
    for (const id of this.open) if (!this.locked.has(id)) count += 1;
    return count;
  };
  bulkClosing = () => this.bulk;
  private emit() {
    this.listeners.forEach(listener => listener());
  }
  private cancel(id: string) {
    const timer = this.timers.get(id);
    if (timer !== undefined) clearTimeout(timer);
    this.timers.delete(id);
  }

  /** Consume once eligible groups have arrived; repeated snapshots preserve subsequent manual choices. */
  enter() {
    this.revealOnEntry = true;
  }

  private reveal(id: string): boolean {
    this.focused = id;
    let changed = false;
    let current: string | undefined = id;
    while (current) {
      if (!this.open.has(current)) {
        this.open.add(current);
        changed = true;
      }
      this.cancel(current);
      current = this.references.get(current)?.parentId;
    }
    return changed;
  }

  /**
   * Eligible IDs drive disclosure only: running turns and abnormal stops may expand.
   *
   * lockedIds 是本轮还没执行完的最新过程：展开后没有收起入口，
   * 批量收起也跳着它们走（T31）。
   */
  sync(
    groups: ProcessGroupRef[],
    eligibleIds: string[],
    lockedIds: string[] = [],
  ) {
    const references = new Map(groups.map(group => [group.id, group]));
    const nextGroups = new Set(groups.map(group => group.id));
    const nextEligible = new Set(eligibleIds);
    this.locked = new Set(lockedIds.filter(id => nextGroups.has(id)));
    eligibleIds.forEach(id => {
      let parent = references.get(id)?.parentId;
      while (parent) {
        nextEligible.add(parent);
        parent = references.get(parent)?.parentId;
      }
    });
    let changed = false;
    for (const id of this.open) {
      if (
        !nextGroups.has(id) ||
        (this.eligible.has(id) && !nextEligible.has(id))
      ) {
        this.open.delete(id);
        changed = true;
      }
    }
    for (const id of this.timers.keys())
      if (!nextGroups.has(id) || !nextEligible.has(id)) this.cancel(id);
    this.groups = nextGroups;
    this.references = references;
    this.eligible = nextEligible;
    const latest = eligibleIds.at(-1);
    if (
      latest &&
      (latest !== this.latest || this.revealOnEntry) &&
      !this.bulk
    ) {
      this.revealOnEntry = false;
      changed = this.reveal(latest) || changed;
      const previous = this.latest;
      if (
        previous &&
        previous !== latest &&
        references.get(previous)?.kind !== 'process' &&
        this.open.has(previous) &&
        nextEligible.has(previous)
      ) {
        this.cancel(previous);
        this.timers.set(
          previous,
          setTimeout(() => {
            this.timers.delete(previous);
            if (this.open.delete(previous)) this.emit();
          }, 3000),
        );
      }
    }
    this.latest = latest;
    if (changed) this.emit();
  }

  toggle(id: string, value: boolean) {
    if (!this.groups.has(id)) return;
    // 执行中的最新过程不允许收起：入口本来就不显示，这里再兜一层
    if (!value && this.locked.has(id)) return;
    this.beforeManualChange();
    this.cancel(id);
    if (value) {
      this.focused = id;
      this.open.add(id);
      // Opening a completed process reveals its latest card without a second tap.
      const children = [...this.references.values()].filter(
        group => group.parentId === id,
      );
      if (children.length && !children.some(child => this.open.has(child.id)))
        this.open.add(children.at(-1)!.id);
    } else {
      this.open.delete(id);
      for (const group of this.references.values()) {
        if (group.parentId !== id) continue;
        this.open.delete(group.id);
        this.cancel(group.id);
      }
    }
    this.emit();
  }
  /** Prefer the expanded response currently being read, then the last opened process. */
  collapseTarget(visibleY?: number): string | undefined {
    const owners = [
      ...new Set(
        [...this.open]
          .filter(id => !this.locked.has(id))
          .map(id => this.references.get(id)?.messageId)
          .filter((id): id is string => Boolean(id)),
      ),
    ];
    if (visibleY !== undefined) {
      const visible = owners.find(id => {
        const layout = this.layouts.get(id);
        return (
          layout && layout.y <= visibleY && layout.y + layout.height > visibleY
        );
      });
      if (visible) return visible;
    }
    const focused = this.focused
      ? this.references.get(this.focused)?.messageId
      : undefined;
    return focused && owners.includes(focused) ? focused : owners.at(-1);
  }
  collapseAll() {
    this.timers.forEach(timer => clearTimeout(timer));
    this.timers.clear();
    // 锁定中的过程保持展开：它们正在执行，收起只会让人看不到当前进度
    for (const id of [...this.open])
      if (!this.locked.has(id)) this.open.delete(id);
    this.bulk = true;
    this.emit();
  }
  finishBulkClose() {
    if (this.bulk) {
      this.bulk = false;
      if (this.revealOnEntry && this.latest && this.eligible.has(this.latest)) {
        this.revealOnEntry = false;
        this.reveal(this.latest);
      }
      this.emit();
    }
  }
  recordLayout(id: string, layout: MessageLayout) {
    const previous = this.layouts.get(id);
    if (
      previous?.index === layout.index &&
      previous.y === layout.y &&
      previous.height === layout.height
    )
      return;
    this.layouts.set(id, layout);
    this.layoutListeners.forEach(listener => listener());
  }
  forgetLayout(id: string) {
    this.cellViews.delete(id);
    this.layouts.delete(id);
    this.layoutListeners.forEach(listener => listener());
  }
  subscribeLayouts(listener: () => void) {
    this.layoutListeners.add(listener);
    return () => {
      this.layoutListeners.delete(listener);
    };
  }
  dispose() {
    this.timers.forEach(timer => clearTimeout(timer));
    this.timers.clear();
    this.listeners.clear();
    this.layoutListeners.clear();
    this.manualListeners.clear();
    this.layouts.clear();
    this.cellViews.clear();
    this.groups.clear();
    this.references.clear();
    this.eligible.clear();
    this.locked.clear();
    this.open.clear();
    this.latest = undefined;
    this.focused = undefined;
    this.bulk = false;
    this.revealOnEntry = false;
  }
}

export const processGroupId = (messageId: string, segmentKey: string) =>
  JSON.stringify([messageId, segmentKey]);
