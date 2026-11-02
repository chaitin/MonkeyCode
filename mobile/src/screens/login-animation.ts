/**
 * [INPUT]: 依赖主题 token 与 rn 的 Animated/Easing。
 * [OUTPUT]: 登录页入场动画的时序常量与缓动曲线。
 * [POS]: 动画参数的唯一来源；页面只读，不自己写毫秒数。
 * [PROTOCOL]: 改时序先看下方注释的节奏说明，不要单独改某一项的时长。
 */

import { Easing } from 'react-native';

/**
 * 入场时序（毫秒，从登录页挂载算起）。
 *
 * 0 ──────── 200 ──────── 460 ────────────── 720
 * │ 淡出       │ 上方淡入    │ 表单上浮
 * │ 居中图标    │ 顶栏 + 欢迎 │ 卡片从下方 24px 推上来
 *              ↑ 与淡出有重叠，避免画面出现「全空」的一帧
 *
 * 关键取舍：
 * - 淡出 200 比淡入 220 短：人眼对「消失」比对「出现」更敏感，
 *   等长的淡出会显得拖沓。
 * - 上方淡入与表单上浮同样重叠。两段完全串行会让总时长接近 1 秒，
 *   而这屏用户已经等完了整个启动过程，再等一秒就开始不耐烦。
 * - 表单用位移 + 透明度组合，不用缩放：缩放会让文字在动画中发虚。
 */
export const ENTRANCE = {
  /** 居中图标与名字淡出的时长 */
  fadeOutMs: 200,
  /** 淡出结束后多久开始上方淡入；比 fadeOut 短即为重叠 */
  brandDelayMs: 140,
  brandFadeMs: 220,
  /** 表单上浮的延迟与时长 */
  formDelayMs: 300,
  formMs: 420,
  /** 表单上浮的起始位移（向下为正，往上浮就是从这个值走到 0） */
  formOffset: 24,
} as const;

/** 入场动画全部结束的时刻；外部的「可以交互了」判断用它。 */
export const ENTRANCE_TOTAL_MS = Math.max(
  ENTRANCE.brandDelayMs + ENTRANCE.brandFadeMs,
  ENTRANCE.formDelayMs + ENTRANCE.formMs,
);

/** 减速曲线：起点快、收尾慢，观感比线性自然。RN 要的是函数不是字符串。 */
export const ENTRANCE_EASING = Easing.out(Easing.cubic);

/**
 * 场景切换：list ↔ add。
 *
 * 淡出比淡入短，理由同入场动画：消失拖长了会显得卡。
 * 淡入要从 SCENE_IN_OFFSET 的位置往上走，幅度比入场动画（24）小，
 * 因为这时页面已经有了内容，动作过大像整页在跳。
 */
export const SCENE_OUT_MS = 170;
export const SCENE_IN_MS = 300;
export const SCENE_IN_OFFSET = 16;

/**
 * 键盘弹起时轮播与弹性间隔的收起时长。
 *
 * 比键盘自身的弹出动画（约 250ms）略长一点，让布局在键盘停稳后再落定；
 * 太短会出现「键盘还没到位、表单已经贴顶」的错位感。
 */
export const COLLAPSE_MS = 260;

/**
 * 表单上下换位的总时长。
 *
 * 位移与淡出淡入是同一个动画，所以只有一个时长：340ms。
 * 比键盘弹出动画（约 250ms）略长，让卡片在键盘落定后才到位；
 * 两段加起来再短会显得急，再长会让人觉得界面在犹豫。
 */
export const FORM_SWAP_MS = 340;

/**
 * 卡片最多占屏幕高度的比例。
 *
 * 账号多时卡片不再长高、改为内部滚动。55% 是实测的手感上限：
 * 再高会把品牌区压得只剩一行，用户失去「这是一页、还能往下看」的空间感；
 * 再低则三四个账号就要滚动，太早。
 */
export const CARD_MAX_RATIO = 0.55;
