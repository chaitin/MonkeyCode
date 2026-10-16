/**
 * [INPUT]: 依赖 React 的 useSyncExternalStore 订阅外部时钟。
 * [OUTPUT]: 提供 MediaProjectClock 播放时钟与 useMediaProjectValue/useMediaProjectRevision 订阅钩子。
 * [POS]: design-canvas 媒体工程的播放时间源，把每帧推进与离散定位分开通知订阅者。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useSyncExternalStore } from 'react'

/**
 * 播放时钟不放进 React state：播放中的每帧推进只通知高频订阅者（舞台、播放头、时间读数），
 * 用户定位、选中片段、播放结束这类离散变化才通知编辑器重渲染。
 * 工作台因此不再按帧重建整条时间轴、素材库和属性面板，播放开销与工程规模无关。
 */
export class MediaProjectClock {
  value = 0
  revision = 0
  private frameListeners = new Set<() => void>()
  private commitListeners = new Set<() => void>()
  subscribeFrame = (listener: () => void) => { this.frameListeners.add(listener); return () => { this.frameListeners.delete(listener) } }
  subscribeCommit = (listener: () => void) => { this.commitListeners.add(listener); return () => { this.commitListeners.delete(listener) } }
  getSnapshot = () => this.value
  getRevision = () => this.revision
  /** 播放推进：只跟上播放头与读数，编辑器其它部分不动。 */
  tick(value: number) {
    if (value === this.value) return
    this.value = value
    for (const listener of [...this.frameListeners]) listener()
  }
  /** 离散定位：编辑器一起重渲染，分割可用性、插入位置、吸附锚点才会跟着走。 */
  commit(value: number) {
    if (value !== this.value) {
      this.value = value
      for (const listener of [...this.frameListeners]) listener()
    }
    this.revision += 1
    for (const listener of [...this.commitListeners]) listener()
  }
}

/** 跟随播放推进的高频订阅：舞台、播放头、时间读数。 */
export const useMediaProjectValue = (clock: MediaProjectClock) => useSyncExternalStore(clock.subscribeFrame, clock.getSnapshot)
/** 只在离散定位时重渲染的订阅：编辑器本体与依赖当前时间的可用性判断。 */
export const useMediaProjectRevision = (clock: MediaProjectClock) => useSyncExternalStore(clock.subscribeCommit, clock.getRevision)
