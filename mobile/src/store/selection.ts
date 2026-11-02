/**
 * [INPUT]: 依赖 react 的 useState/useEffect；不依赖任何 UI 或网络。
 * [OUTPUT]: 任务列表的多选状态：是否在多选、选中了哪些、当前「全选」的范围，
 *           以及进入 / 切换 / 全选 / 退出的动作与订阅钩子。
 * [POS]: 多选的唯一状态源。列表页（行与选择圈）与 App 层（标题、底栏）分属两棵
 *        子树，靠这里共享；不放进 store/ui 是因为它不该持久化——退出应用时
 *        还留着「已选择 3 项」没有任何意义，且 ids 属于某台设备的会话。
 * [PROTOCOL]: 选中集合按插入顺序保存，界面上的「N 项已选」直接就这个长度。
 *             范围（scope）由列表页登记：全选按钮只作用于「今天」这一组，
 *             与原型 05L 一致；但选中的 id 可以来自任何组。
 *             列表变化时必须重新登记，否则删掉的行会留在选中集合里，
 *             下次批量操作会带上已经不存在的会话。
 */

import { useEffect, useState } from 'react';

export interface SelectionSnapshot {
  /** 是否处于多选态；false 时行内显示状态图标 */
  active: boolean;
  /** 选中的会话 id，按点选顺序 */
  ids: string[];
  /** 选中数量（= ids.length，界面直接用） */
  count: number;
  /** 「全选」范围里的 id：原型里是「今天」这一组的任务 */
  scope: string[];
  /** 范围内是否已经全选；全选按钮据此显示「全选 / 取消全选」 */
  allSelected: boolean;
}

interface SelectionState extends SelectionSnapshot {
  /** 列表里当前所有可见会话 id，用来剔除已经消失的行 */
  known: string[];
}

const EMPTY: SelectionState = {
  active: false,
  ids: [],
  count: 0,
  scope: [],
  allSelected: false,
  known: [],
};

let state: SelectionState = { ...EMPTY };
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of [...listeners]) listener();
}

function snapshot(): SelectionSnapshot {
  const { active, ids, scope } = state;
  return {
    active,
    ids,
    count: ids.length,
    scope,
    allSelected: scope.length > 0 && scope.every(id => ids.includes(id)),
  };
}

/**
 * 登记当前列表与全选范围。
 *
 * 每次列表刷新都要调：被删掉或归档掉的会话要从选中集合里剔除，
 * 否则编辑条会显示「3 项已选」而实际只剩 2 行，批量操作会去删一个不存在的会话。
 */
export function syncSelectionTargets(all: string[], scope: string[]): void {
  const same =
    all.length === state.known.length &&
    scope.length === state.scope.length &&
    all.every((id, index) => state.known[index] === id) &&
    scope.every((id, index) => state.scope[index] === id);
  if (same) return;

  const alive = new Set(all);
  const ids = state.ids.filter(id => alive.has(id));
  state = {
    ...state,
    known: all,
    scope,
    ids,
    count: ids.length,
  };
  emit();
}

/** 进入多选并选中这一行（长按触发）。 */
export function enterSelection(sessionId: string): void {
  if (state.ids.includes(sessionId)) {
    if (!state.active) {
      state = { ...state, active: true };
      emit();
    }
    return;
  }
  const ids = [...state.ids, sessionId];
  state = { ...state, active: true, ids, count: ids.length };
  emit();
}

/** 多选态下点一行：切换选中。 */
export function toggleSelection(sessionId: string): void {
  if (!state.active) return;
  const ids = state.ids.includes(sessionId)
    ? state.ids.filter(id => id !== sessionId)
    : [...state.ids, sessionId];
  state = { ...state, ids, count: ids.length };
  emit();
}

/**
 * 全选 / 取消全选。
 *
 * 只动「全选范围」里的 id：用户在别的组里手动点选的那些保持不动，
 * 否则点一下全选会把昨天的选择悄悄清掉。
 */
export function toggleSelectAll(): void {
  if (!state.active) return;
  const allSelected = snapshot().allSelected;
  const ids = allSelected
    ? state.ids.filter(id => !state.scope.includes(id))
    : [...state.ids, ...state.scope.filter(id => !state.ids.includes(id))];
  state = { ...state, ids, count: ids.length };
  emit();
}

/** 退出多选并清空选择。 */
export function exitSelection(): void {
  if (!state.active && state.ids.length === 0) return;
  state = { ...state, active: false, ids: [], count: 0 };
  emit();
}

/** 批量操作成功后清空选择（通常紧接着退出多选）。 */
export function clearSelection(): void {
  exitSelection();
}

/** 订阅多选状态。 */
export function useSessionSelection(): SelectionSnapshot {
  const [current, setCurrent] = useState<SelectionSnapshot>(() => snapshot());
  useEffect(() => {
    const listener = () => setCurrent(snapshot());
    listeners.add(listener);
    listener();
    return () => {
      listeners.delete(listener);
    };
  }, []);
  return current;
}

/** 测试用：回到初始状态。 */
export function resetSelectionForTests(): void {
  state = { ...EMPTY };
  listeners.clear();
}

/** 测试与调试用：读一份当前快照，不必挂组件。 */
export function selectionSnapshotForTests(): SelectionSnapshot {
  return snapshot();
}
