/**
 * [INPUT]: 无外部依赖。
 * [OUTPUT]: 「再按一次退出」的判定逻辑：第一次拦截并提示，窗口内第二次放行。
 * [POS]: App 物理返回键的最后一层；只有无可回退的页面才走这里。
 * [PROTOCOL]: 窗口内放行后不再重置状态——真正退出由系统进程结束，不需要善后。
 */

import { t } from '../i18n';

/** 提示文案。 */
export const EXIT_HINT = t('c7.pressAgainToExit');

/**
 * 两次按键的间隔上限。
 *
 * 2 秒是 Android 平台自己的惯例（Toast 的 LENGTH_SHORT 也是 2 秒），
 * 用户对这个节奏有肌肉记忆。超过 3 秒会让人以为第一次没生效。
 */
export const EXIT_WINDOW_MS = 2000;

export interface BackExitGuardOptions {
  /** 弹提示；只在第一次按键（或超时后重按）时调用 */
  onHint(): void;
  /** 判定窗口，测试里可注入 */
  windowMs?: number;
  /** 当前时刻，测试里可注入 */
  now?(): number;
}

export interface BackExitGuard {
  /**
   * 收到一次返回键。
   *
   * @returns true = 已拦下（不要退出）；false = 放行给系统退出
   */
  handle(): boolean;
  /** 重置状态；从后台回到前台后调用，避免很久以前的那次按键仍然算数 */
  reset(): void;
}

/**
 * 创建「再按一次退出」守卫。
 *
 * 只处理「没有可回退页面」的那一次按键：有上一页时由路由自己返回，
 * 不该弹提示——用户明显是在往回走，不是在退出。
 */
export function createBackExitGuard(options: BackExitGuardOptions): BackExitGuard {
  const windowMs = options.windowMs ?? EXIT_WINDOW_MS;
  const now = options.now ?? Date.now;
  /** 上次被拦下的时刻；null 表示当前不在窗口内 */
  let lastHintAt: number | null = null;

  return {
    handle(): boolean {
      const at = now();
      if (lastHintAt !== null && at - lastHintAt <= windowMs) {
        // 窗口内的第二次：放行。清空状态不影响结果——系统随即结束进程。
        lastHintAt = null;
        return false;
      }
      lastHintAt = at;
      options.onHint();
      return true;
    },
    reset(): void {
      lastHintAt = null;
    },
  };
}
