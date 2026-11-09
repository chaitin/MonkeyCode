/**
 * [INPUT]: 依赖主题 token 与 PanResponder。
 * [OUTPUT]: 吸附式离散滑块：给定若干档位，拖动/点按都只落在档位上。
 * [POS]: 模型表单「最大输出」的取值控件；档位是离散的，所以不用连续滑块。
 * [PROTOCOL]: 只用 RN 内置能力（PanResponder + onLayout），不引原生 Slider 模块——
 *             三端（Android / iOS / 鸿蒙）行为一致，也不会因为 RNOH 缺模块而崩。
 */

import React, { useCallback, useMemo, useRef, useState } from 'react';
import {
  PanResponder,
  StyleSheet,
  Text,
  View,
  type LayoutChangeEvent,
} from 'react-native';

import { type Theme } from '../ui/theme';
import { useStyles } from '../ui/ThemeProvider';

/** 轨道的粗细；拇指高度按它居中 */
const TRACK_HEIGHT = 4;
/** 拇指直径 */
const THUMB = 22;

export interface StepSliderProps {
  /** 档位（升序）；索引就是滑块的「步」 */
  steps: number[];
  /** 当前值；不在 steps 里时按最近一档显示，但不会擅自改值 */
  value: number;
  /** 选中某一档；拖动过程中会连续触发，调用方按需要节流 */
  onChange(index: number): void;
  /** 每个档位下方的文字 */
  formatStep?(step: number): string;
  disabled?: boolean;
  testID?: string;
}

/**
 * 档位滑块的实现要点。
 *
 * 两条都必须有：
 * - 点按轨道任意位置直接跳档（用户不想精确拖）；
 * - 拖到两档之间时吸附到最近一档（档位离散，停在中间没有意义）。
 *
 * 用 PanResponder 而不是 Pressable + 手势：需要在一次手势里同时处理
 * 「按下即跳档」和「按住滑动连续跳档」，Pressable 的 onPress 只在抬手时给一次。
 */
export function StepSlider({
  steps,
  value,
  onChange,
  formatStep,
  disabled = false,
  testID,
}: StepSliderProps): React.JSX.Element {
  const styles = useStyles(makeStyles);

  /** 轨道可用的宽度（不含拇指半径的两侧留白） */
  const [width, setWidth] = useState(0);
  /** 上一次上报的档位，避免同一档重复回调 */
  const lastReported = useRef<number | null>(null);
  /** 手指按下时的轨道宽度快照：手势期间不随渲染变化 */
  const widthRef = useRef(0);

  const lastIndex = Math.max(0, steps.length - 1);

  /** 当前应落在哪一档：优先精确匹配，否则取最近的一档 */
  const activeIndex = useMemo(() => {
    const exact = steps.indexOf(value);
    if (exact >= 0) return exact;
    let best = 0;
    let bestDistance = Number.POSITIVE_INFINITY;
    steps.forEach((step, index) => {
      const distance = Math.abs(step - value);
      if (distance < bestDistance) {
        bestDistance = distance;
        best = index;
      }
    });
    return best;
  }, [steps, value]);

  const onLayout = useCallback((event: LayoutChangeEvent) => {
    const next = event.nativeEvent.layout.width;
    setWidth(next);
    widthRef.current = next;
  }, []);

  /**
   * 把 x 坐标换算成档位。
   *
   * 轨道两端各让出拇指半径，换算区间才是「拇指中心能到的范围」；
   * 不做这个补偿时，滑到最左/最右会有一部分手势被吃掉，末端档位很难选到。
   */
  const indexAt = useCallback(
    (x: number): number => {
      const usable = widthRef.current - THUMB;
      if (usable <= 0 || lastIndex === 0) return 0;
      const ratio = Math.min(1, Math.max(0, (x - THUMB / 2) / usable));
      return Math.round(ratio * lastIndex);
    },
    [lastIndex],
  );

  const report = useCallback(
    (index: number) => {
      if (lastReported.current === index) return;
      lastReported.current = index;
      onChange(index);
    },
    [onChange],
  );

  const responder = useMemo(
    () =>
      PanResponder.create({
        // 停下时不抢手势：滑块常放在可滚动表单里，抢了就没法上下滚
        onStartShouldSetPanResponder: () => !disabled,
        onMoveShouldSetPanResponder: (_event, gesture) =>
          !disabled && Math.abs(gesture.dx) > 2,
        onPanResponderGrant: event => {
          report(indexAt(event.nativeEvent.locationX));
        },
        onPanResponderMove: event => {
          report(indexAt(event.nativeEvent.locationX));
        },
        onPanResponderRelease: () => {
          // 松手后允许同一档再次上报（下次手势重新开始）
          lastReported.current = null;
        },
        onPanResponderTerminate: () => {
          lastReported.current = null;
        },
      }),
    [disabled, indexAt, report],
  );

  /** 拇指左边距：按档位比例铺满可用宽度 */
  const usable = Math.max(0, width - THUMB);
  const thumbLeft = lastIndex === 0 ? 0 : (usable * activeIndex) / lastIndex;

  return (
    <View testID={testID} style={styles.wrap}>
      <View
        {...(disabled ? {} : responder.panHandlers)}
        onLayout={onLayout}
        style={styles.touchable}
        accessibilityRole="adjustable"
        accessibilityValue={{
          min: steps[0] ?? 0,
          max: steps[lastIndex] ?? 0,
          now: steps[activeIndex] ?? 0,
          text: formatStep ? formatStep(steps[activeIndex] ?? 0) : undefined,
        }}
        accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
        onAccessibilityAction={event => {
          if (disabled) return;
          const next =
            event.nativeEvent.actionName === 'increment'
              ? Math.min(lastIndex, activeIndex + 1)
              : Math.max(0, activeIndex - 1);
          if (next !== activeIndex) onChange(next);
        }}
      >
        <View style={styles.track} pointerEvents="none">
          {/* 宽度是运行时算出的百分比，只能内联 */}
          <View
            style={[
              styles.trackFill,
              // eslint-disable-next-line react-native/no-inline-styles
              {
                width:
                  lastIndex === 0 ? 0 : `${(activeIndex / lastIndex) * 100}%`,
              },
            ]}
          />
        </View>

        {/* 刻度点：让「离散」这件事可见，用户知道只有这几档 */}
        {steps.map((step, index) => {
          const left = lastIndex === 0 ? 0 : (usable * index) / lastIndex;
          return (
            <View
              key={step}
              pointerEvents="none"
              style={[
                styles.tick,
                { left: left + THUMB / 2 - 2 },
                index <= activeIndex && styles.tickDone,
              ]}
            />
          );
        })}

        <View
          pointerEvents="none"
          style={[styles.thumb, { left: thumbLeft }]}
        />
      </View>

      {formatStep ? (
        <View style={styles.labels} pointerEvents="none">
          <Text style={styles.edgeLabel}>{formatStep(steps[0] ?? 0)}</Text>
          <Text style={styles.edgeLabel}>
            {formatStep(steps[lastIndex] ?? 0)}
          </Text>
        </View>
      ) : null}
    </View>
  );
}

const makeStyles = (theme: Theme) =>
  StyleSheet.create({
    wrap: { gap: theme.space.sm },
    /** 手势区比轨道高：拇指 22，上下各再留 9，手指更容易按住 */
    touchable: {
      height: THUMB + 18,
      justifyContent: 'center',
    },
    track: {
      height: TRACK_HEIGHT,
      marginHorizontal: THUMB / 2,
      borderRadius: TRACK_HEIGHT / 2,
      backgroundColor: theme.color.borderStrong,
      overflow: 'hidden',
    },
    trackFill: {
      height: TRACK_HEIGHT,
      borderRadius: TRACK_HEIGHT / 2,
      backgroundColor: theme.color.primary,
    },
    tick: {
      position: 'absolute',
      width: 4,
      height: 4,
      borderRadius: 2,
      backgroundColor: theme.color.borderStrong,
    },
    tickDone: { backgroundColor: theme.color.primary },
    thumb: {
      position: 'absolute',
      width: THUMB,
      height: THUMB,
      borderRadius: THUMB / 2,
      backgroundColor: theme.color.primary,
      borderWidth: 2,
      borderColor: theme.color.bg,
    },
    labels: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      paddingHorizontal: 2,
    },
    edgeLabel: {
      ...theme.typography.caption,
      color: theme.color.textFaint,
    },

    pressed: { opacity: 0.7 },
  });

export default StepSlider;
