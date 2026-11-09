/** Shared geometry and motion for new-task and conversation composers. */
import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import {
  Animated as LayoutAnimated,
  StyleSheet,
  Platform,
  Text,
  View,
  useWindowDimensions,
  type TextInput,
  type TextInputProps,
  type ViewProps,
} from 'react-native';
import { SettingsInput } from './settings/controls';
import Animated, {
  cancelAnimation,
  Easing,
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withTiming,
  type SharedValue,
  type LayoutAnimationFunction,
} from 'react-native-reanimated';
import { useMotionReduced } from './motion';
import { useBottomBarInset } from './keyboard';
import { useStyles, useTheme } from './ThemeProvider';
import type { Theme } from './theme';
import { DrawerPanBoundary } from '../components/ConversationDrawer';
import { HapticPressable } from './HapticPressable';
import { holdingHandAlignment, useHoldingHand } from '../lib/holding-hand';

export {
  SettingsScope as AppUIScope,
  SettingsButton as AppButton,
} from './settings/controls';

export const COMPOSER_MAX_WIDTH = 620;
export const COMPOSER_SIDE_INSET = 12;
export const COMPOSER_EXPANDED_RADIUS = 32;
const COMPOSER_COMPACT_RADIUS = 24;
const MORPH_DURATION = 240;
const MORPH_EASING = Easing.out(Easing.cubic);

/** 键盘与宽度变化即时跟随；握姿导致的水平位移及卡片高度变化使用独立缓动。 */
export const composerPinnedLayout: LayoutAnimationFunction = values => {
  'worklet';
  const heightChanged = values.currentHeight !== values.targetHeight;
  const slideHorizontally =
    values.currentWidth === values.targetWidth &&
    values.currentOriginX !== values.targetOriginX;
  const timing = { duration: MORPH_DURATION, easing: MORPH_EASING };
  return {
    initialValues: {
      originX: slideHorizontally ? values.currentOriginX : values.targetOriginX,
      originY:
        values.targetOriginY + values.targetHeight - values.currentHeight,
      width: values.targetWidth,
      height: values.currentHeight,
    },
    animations: {
      originX: slideHorizontally
        ? withTiming(values.targetOriginX, {
            duration: MORPH_DURATION,
            easing: Easing.inOut(Easing.cubic),
          })
        : values.targetOriginX,
      originY: heightChanged
        ? withTiming(values.targetOriginY, timing)
        : values.targetOriginY,
      width: values.targetWidth,
      height: heightChanged
        ? withTiming(values.targetHeight, timing)
        : values.targetHeight,
    },
  };
};

const ComposerFocusContext = createContext<((focused: boolean) => void) | null>(
  null,
);
const ComposerCompactContext = createContext(false);
const ComposerProgressContext = createContext<SharedValue<number> | null>(null);
const ComposerRequestedCompactContext = createContext(false);
/**
 * 输入卡当前的圆角（动画中的实时值）。
 *
 * 附件卡片要跟输入框用同一档圆角（T10）：输入框在 24（收起）与 32（展开）
 * 之间插值，附件固定 10 就会被看成「另一套组件」。这里把同一个 SharedValue
 * 交给内部元素，动画期间也保持一致。
 */
const ComposerRadiusContext = createContext<SharedValue<number> | null>(null);

export function useComposerCompact(): boolean {
  return useContext(ComposerCompactContext);
}

/** 输入卡当前的圆角；不在输入卡里时返回 null，调用方用自己的默认值。 */
export function useComposerRadius(): SharedValue<number> | null {
  return useContext(ComposerRadiusContext);
}

/** Feed Yoga each intermediate height so shrinking scroll content never clamps in one jump. */
export function useComposerClearance(
  targetHeight: number,
): LayoutAnimated.Value {
  const height = useRef(new LayoutAnimated.Value(targetHeight)).current;
  const motionReduced = useMotionReduced();
  useEffect(() => {
    if (motionReduced) {
      height.setValue(targetHeight);
      return;
    }
    const animation = LayoutAnimated.timing(height, {
      toValue: targetHeight,
      duration: MORPH_DURATION,
      easing: MORPH_EASING,
      useNativeDriver: false,
      // VirtualizedList must keep measuring cells while keyboard/composer geometry changes.
      isInteraction: false,
    });
    animation.start();
    return () => animation.stop();
  }, [height, motionReduced, targetHeight]);
  return height;
}

/** Relayout blur/tint children on every frame; a parent-only layout animation leaves a bottom gap. */
export function ComposerBackdropFrame({ style, ...props }: ViewProps) {
  const targetHeight = StyleSheet.flatten(style)?.height;
  const height = useComposerClearance(
    typeof targetHeight === 'number' ? targetHeight : 0,
  );
  return <LayoutAnimated.View {...props} style={[style, { height }]} />;
}

/** Shared gutters only; animating this ancestor would move the pinned surface twice. */
export function ComposerFrame({
  style,
  onLayout,
  followHoldingHand = false,
  ...props
}: ViewProps & { followHoldingHand?: boolean }) {
  const styles = useStyles(makeStyles);
  const [width, setWidth] = useState(0);
  const hand = useHoldingHand(
    followHoldingHand && width - COMPOSER_SIDE_INSET * 2 > COMPOSER_MAX_WIDTH,
  );
  return (
    <View
      {...props}
      onLayout={event => {
        setWidth(event.nativeEvent.layout.width);
        onLayout?.(event);
      }}
      style={[
        style,
        styles.frame,
        followHoldingHand && { alignItems: holdingHandAlignment(hand) },
      ]}
    />
  );
}

type ComposerSurfaceProps = Omit<ViewProps, 'children'> & {
  compact?: boolean;
  children?: ReactNode | ((compact: boolean) => ReactNode);
  onPresentationChange?(compact: boolean): void;
};

/** Fade controls before folding; keep the text input and model picker mounted. */
export function ComposerSurface({
  style,
  onPointerEnter,
  onPointerLeave,
  onTouchStart,
  compact = false,
  children,
  onPresentationChange,
  ...props
}: ComposerSurfaceProps) {
  const [focused, setFocused] = useState(false);
  const [hovered, setHovered] = useState(false);
  const [folded, setFolded] = useState(compact);
  const requested = useRef(compact);
  requested.current = compact;
  const styles = useStyles(makeStyles);
  const motionReduced = useMotionReduced();
  const presentedCompact = compact && (motionReduced || folded);
  const progress = useSharedValue(compact ? 0 : 1);
  const radius = useSharedValue(
    compact ? COMPOSER_COMPACT_RADIUS : COMPOSER_EXPANDED_RADIUS,
  );
  const finishFold = useCallback(() => {
    if (requested.current) setFolded(true);
  }, []);

  useEffect(() => {
    cancelAnimation(progress);
    if (motionReduced) {
      progress.value = compact ? 0 : 1;
      setFolded(compact);
    } else if (compact) {
      progress.value = withTiming(
        0,
        { duration: 90, easing: MORPH_EASING },
        finished => {
          if (finished) runOnJS(finishFold)();
        },
      );
    } else {
      setFolded(false);
      progress.value = withDelay(
        80,
        withTiming(1, { duration: 160, easing: MORPH_EASING }),
      );
    }
    return () => cancelAnimation(progress);
  }, [compact, finishFold, motionReduced, progress]);

  useLayoutEffect(() => {
    onPresentationChange?.(presentedCompact);
  }, [onPresentationChange, presentedCompact]);
  useEffect(() => {
    const target = presentedCompact
      ? COMPOSER_COMPACT_RADIUS
      : COMPOSER_EXPANDED_RADIUS;
    radius.value = motionReduced
      ? target
      : withTiming(target, { duration: MORPH_DURATION, easing: MORPH_EASING });
  }, [motionReduced, presentedCompact, radius]);
  const cornerStyle = useAnimatedStyle(() => ({ borderRadius: radius.value }));

  return (
    <ComposerFocusContext.Provider value={setFocused}>
      <ComposerRequestedCompactContext.Provider value={compact}>
        <ComposerCompactContext.Provider value={presentedCompact}>
          <ComposerProgressContext.Provider value={progress}>
            <ComposerRadiusContext.Provider value={radius}>
              <DrawerPanBoundary>
                <Animated.View
                  {...props}
                  layout={motionReduced ? undefined : composerPinnedLayout}
                  onTouchStart={event => {
                    event.stopPropagation();
                    onTouchStart?.(event);
                  }}
                  style={[
                    style,
                    styles.surface,
                    presentedCompact && styles.compact,
                    cornerStyle,
                    (focused || hovered) && styles.active,
                  ]}
                  onPointerEnter={event => {
                    setHovered(true);
                    onPointerEnter?.(event);
                  }}
                  onPointerLeave={event => {
                    setHovered(false);
                    onPointerLeave?.(event);
                  }}
                >
                  {typeof children === 'function'
                    ? children(presentedCompact)
                    : children}
                </Animated.View>
              </DrawerPanBoundary>
            </ComposerRadiusContext.Provider>
          </ComposerProgressContext.Provider>
        </ComposerCompactContext.Provider>
      </ComposerRequestedCompactContext.Provider>
    </ComposerFocusContext.Provider>
  );
}

/** Crossfade the presentations in place, rather than flying the model name across the editor. */
export function ComposerModelSlot({ style, ...props }: ViewProps) {
  const compact = useComposerCompact();
  const progress = useContext(ComposerProgressContext);
  const revealStyle = useAnimatedStyle(() => ({
    opacity: compact ? 1 : progress?.value ?? 1,
  }));
  return <Animated.View {...props} style={[style, revealStyle]} />;
}

export function ComposerReveal({ style, ...props }: ViewProps) {
  const styles = useStyles(makeStyles);
  const compact = useComposerCompact();
  const requestedCompact = useContext(ComposerRequestedCompactContext);
  const progress = useContext(ComposerProgressContext);
  const motionReduced = useMotionReduced();
  const revealStyle = useAnimatedStyle(() => {
    const value = progress?.value ?? 1;
    return {
      opacity: value,
      transform: [{ translateY: motionReduced ? 0 : (1 - value) * 3 }],
    };
  });
  return (
    <Animated.View
      {...props}
      style={[style, revealStyle, compact && styles.hidden]}
      pointerEvents={requestedCompact ? 'none' : 'auto'}
    />
  );
}

export function useComposerBottomInset(): number {
  const inset = useBottomBarInset();
  return Platform.OS === 'ios' ? Math.max(0, inset - 12) : inset;
}

export const AppInput = React.forwardRef<TextInput, TextInputProps>(
  function AppInputRender(
    { onFocus, onBlur, onChangeText, style, ...props },
    ref,
  ) {
    const input = useRef<TextInput>(null);
    const [uncontrolledValue, setUncontrolledValue] = useState(
      props.defaultValue ?? '',
    );
    const value = props.value ?? uncontrolledValue;
    const setInputRef = useCallback(
      (node: TextInput | null) => {
        input.current = node;
        if (typeof ref === 'function') ref(node);
        else if (ref) ref.current = node;
      },
      [ref],
    );
    const { fontScale } = useWindowDimensions();
    const theme = useTheme();
    const expandedMinHeight =
      3 * theme.typography.input.lineHeight * (fontScale || 1) +
      theme.space.xs +
      theme.space.sm;
    const setFocused = useContext(ComposerFocusContext);
    const compact = useComposerCompact();
    const styles = useStyles(makeStyles);
    return (
      <View style={styles.inputShell}>
        <SettingsInput
          {...props}
          ref={setInputRef}
          embedded
          accessibilityElementsHidden={
            compact || props.accessibilityElementsHidden
          }
          importantForAccessibility={
            compact ? 'no-hide-descendants' : props.importantForAccessibility
          }
          textAlignVertical={compact ? 'center' : props.textAlignVertical}
          style={[
            style,
            !compact && {
              minHeight: expandedMinHeight,
              maxHeight: Math.max(120 * theme.scale, expandedMinHeight),
            },
            compact && styles.compactInput,
            compact && styles.compactNativeInput,
          ]}
          onChangeText={text => {
            if (props.value === undefined) setUncontrolledValue(text);
            onChangeText?.(text);
          }}
          onFocus={event => {
            setFocused?.(true);
            onFocus?.(event);
          }}
          onBlur={event => {
            setFocused?.(false);
            onBlur?.(event);
          }}
        />
        {compact ? (
          <HapticPressable
            testID={props.testID ? `${props.testID}-preview` : undefined}
            accessibilityRole="button"
            accessibilityLabel={value || props.placeholder || '描述任务'}
            accessibilityHint="展开输入区，编辑完整内容"
            accessibilityState={{ disabled: props.editable === false }}
            disabled={props.editable === false}
            onPress={() => input.current?.focus()}
            style={[
              styles.compactPreview,
              { opacity: StyleSheet.flatten(style)?.opacity },
            ]}
          >
            <Text
              testID={props.testID ? `${props.testID}-preview-text` : undefined}
              numberOfLines={1}
              ellipsizeMode="tail"
              style={[
                styles.compactPreviewText,
                !value && styles.placeholderText,
              ]}
            >
              {value ? value.replace(/[\r\n]+/g, ' ') : props.placeholder}
            </Text>
          </HapticPressable>
        ) : null}
      </View>
    );
  },
);

const makeStyles = (theme: Theme) =>
  StyleSheet.create({
    frame: {
      width: '100%',
      flexShrink: 0,
      alignItems: 'flex-end',
      paddingHorizontal: COMPOSER_SIDE_INSET,
    },
    surface: {
      ...theme.elevation.field,
      width: '100%',
      maxWidth: COMPOSER_MAX_WIDTH,
      borderCurve: 'continuous',
    },
    hidden: { display: 'none' },
    inputShell: { position: 'relative' },
    compactNativeInput: { opacity: 0 },
    compactPreview: {
      position: 'absolute',
      top: 0,
      bottom: 0,
      left: 44,
      right: 44,
      justifyContent: 'center',
    },
    compactPreviewText: {
      ...theme.typography.inputSingleLine,
      color: theme.color.text,
    },
    placeholderText: { color: theme.color.textFaint },
    compact: {
      height: 48,
      minHeight: 48,
      paddingTop: 0,
      paddingBottom: 0,
      paddingLeft: 4,
      paddingRight: 4,
    },
    compactInput: {
      height: 48,
      minHeight: 48,
      maxHeight: 48,
      marginLeft: 44,
      marginRight: 44,
      paddingLeft: 0,
      paddingRight: 0,
      paddingTop: Math.max(0, (48 - theme.typography.input.lineHeight) / 2),
      paddingBottom: Math.max(0, (48 - theme.typography.input.lineHeight) / 2),
      textAlignVertical: 'center',
      includeFontPadding: false,
      ...theme.typography.inputSingleLine,
    },
    active: theme.elevation.fieldFocused,
  });
