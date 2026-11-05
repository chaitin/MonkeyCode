/**
 * [INPUT]: Stable process IDs for a task and native message-cell measurements.
 * [OUTPUT]: Latest-group expansion, delayed folding, bulk folding and scroll anchors.
 * [POS]: Task-local disclosure state; timers never redraw the transcript itself.
 * [PROTOCOL]: See docs/UI-COMPOSITION.md, conversation turns and execution cards.
 */
export interface ProcessGroupRef {
  id: string;
  messageId: string;
  kind?: 'process' | 'tools';
  parentId?: string;
}
export interface MessageLayout {
  index: number;
  y: number;
  height: number;
}
export const PROCESS_COLLAPSE_DURATION_MS = 320;

export class ProcessDisclosure {
  constructor(readonly scope = '') {}
  private groups = new Set<string>();
  private references = new Map<string, ProcessGroupRef>();
  private active = new Set<string>();
  private latest: string | undefined;
  private focused: string | undefined;
  private open = new Set<string>();
  private timers = new Map<string, ReturnType<typeof setTimeout>>();
  private listeners = new Set<() => void>();
  private bulk = false;
  readonly layouts = new Map<string, MessageLayout>();
  private layoutListeners = new Set<() => void>();

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  isOpen = (id: string) => this.open.has(id);
  openCount = () => this.open.size;
  bulkClosing = () => this.bulk;
  private emit() {
    this.listeners.forEach(listener => listener());
  }
  private cancel(id: string) {
    const timer = this.timers.get(id);
    if (timer !== undefined) clearTimeout(timer);
    this.timers.delete(id);
  }

  sync(groups: ProcessGroupRef[], activeIds: string[]) {
    const references = new Map(groups.map(group => [group.id, group]));
    const nextGroups = new Set(groups.map(group => group.id));
    const nextActive = new Set(activeIds);
    activeIds.forEach(id => {
      let parent = references.get(id)?.parentId;
      while (parent) {
        nextActive.add(parent);
        parent = references.get(parent)?.parentId;
      }
    });
    let changed = false;
    for (const id of this.open) {
      if (!nextGroups.has(id) || (this.active.has(id) && !nextActive.has(id))) {
        this.open.delete(id);
        changed = true;
      }
    }
    for (const id of this.timers.keys())
      if (!nextGroups.has(id) || !nextActive.has(id)) this.cancel(id);
    this.groups = nextGroups;
    this.references = references;
    this.active = nextActive;
    const latest = activeIds.at(-1);
    if (latest && latest !== this.latest && !this.bulk) {
      this.focused = latest;
      this.open.add(latest);
      let parent = references.get(latest)?.parentId;
      while (parent) {
        this.open.add(parent);
        parent = references.get(parent)?.parentId;
      }
      this.cancel(latest);
      changed = true;
      const previous = this.latest;
      if (
        previous &&
        references.get(previous)?.kind !== 'process' &&
        this.open.has(previous) &&
        nextActive.has(previous)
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
    this.open.clear();
    this.bulk = true;
    this.emit();
  }
  finishBulkClose() {
    if (this.bulk) {
      this.bulk = false;
      this.emit();
    }
  }
  recordLayout(id: string, layout: MessageLayout) {
    this.layouts.set(id, layout);
    this.layoutListeners.forEach(listener => listener());
  }
  forgetLayout(id: string) {
    this.layouts.delete(id);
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
    this.layouts.clear();
    this.groups.clear();
    this.references.clear();
    this.active.clear();
    this.open.clear();
    this.latest = undefined;
    this.focused = undefined;
    this.bulk = false;
  }
}

export const processGroupId = (messageId: string, segmentKey: string) =>
  JSON.stringify([messageId, segmentKey]);
