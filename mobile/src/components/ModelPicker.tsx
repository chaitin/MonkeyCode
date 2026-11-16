/**
 * [INPUT]: 依赖可选模型列表、当前模型与主题 token。
 * [OUTPUT]: 模型选择器：标题旁显示当前模型，点开列出全部可选模型。
 * [POS]: 会话级模型切换入口；与会话绑定，不影响账号默认模型。
 * [PROTOCOL]: 目录来自 _monkeyai/config/get，切换走 _monkeyai/session/model/set。
 */

import React, { useCallback, useEffect, useRef } from 'react';
import { StyleSheet, Text } from 'react-native';
import { HapticPressable } from '../ui/HapticPressable';

import type { ModelOption } from '../session/models';
import { openSheet } from '../store/sheets';
import { Icon } from '../ui/Icon';
import { useComposerCompact } from '../ui/app-design';
import { ModelIcon } from './ModelIcon';
import { type Theme } from '../ui/theme';
import { useStyles, useTheme } from '../ui/ThemeProvider';
import { t } from '../i18n';

export interface ModelPickerProps {
  /** 当前会话的模型 id */
  current: string | null;
  models: ModelOption[];
  loading: boolean;
  /** 打开时拉目录 */
  onLoad(): void;
  onSelect(modelId: string): void;
  /**
   * inline：标题旁的一行小字（旧布局）。
   * chip：输入框上方的可选控件，带底色，与思考深度、模式并排。
   * bar：输入框工具条里的一项（原型 07）：模型图标 + 短名 + 箭头，无底色。
   */
  variant?: 'inline' | 'chip' | 'bar' | 'icon';
}

/**
 * 工具条里可以省掉的厂商前缀。
 *
 * 只认白名单：`Qwen3-Coder 480B` 不能被砍成 `480B`，
 * 那既不是模型名也认不出是谁。白名单之外一律原样显示。
 */
const VENDOR_PREFIXES = new Set([
  'claude',
  'anthropic',
  'gpt',
  'openai',
  'gemini',
  'google',
  'llama',
  'meta',
  'qwen',
  'alibaba',
  'deepseek',
  'kimi',
  'moonshot',
  'glm',
  'zhipu',
  'mistral',
  'doubao',
]);

/**
 * 工具条里的短名。
 *
 * 原型显示 `Sonnet 4.5`：工具条只有 30dp 高，完整名（`Claude Sonnet 4.5`）
 * 会把发送按钮挤到第二行。只在首词是已知厂商且后面还有内容时才砍。
 */
export function shortModelName(name: string): string {
  const parts = name.trim().split(/\s+/);
  if (parts.length < 2) return name.trim();
  return VENDOR_PREFIXES.has(parts[0].toLowerCase())
    ? parts.slice(1).join(' ')
    : name.trim();
}

export function ModelPicker({
  current,
  models,
  loading,
  onLoad,
  onSelect,
  variant: preferredVariant = 'inline',
}: ModelPickerProps): React.JSX.Element {
  const theme = useTheme();
  const styles = useStyles(makeStyles);
  const compact = useComposerCompact();
  const variant = compact ? 'icon' : preferredVariant;

  /**
   * 首次挂载拉一次目录。
   *
   * 用 ref 记「已经拉过」而不是看 models.length：
   * 拉取失败时 models 仍为空，只看长度会在 loading 变化时无限重拉
   * （实测会让整个聊天页一直转不出来）。
   */
  const requested = useRef(false);
  useEffect(() => {
    if (requested.current) return;
    requested.current = true;
    onLoad();
  }, [onLoad]);

  const shown = models.find(model => model.id === current);

  /*
    打开的是原生栈里的 `sheet` 路由（T27）。

    这里只把「当前值 / 目录 / 选中回调」交给 store：路由由 App 渲染，
    页面自己的闭包传不进路由参数，而 onSelect 必须回到这里的会话。
    每次打开都刷新一次目录：账号可能刚加过模型。
  */
  const toggle = useCallback(() => {
    onLoad();
    openSheet({ kind: 'model', current, models, loading, onLoad, onSelect });
  }, [current, loading, models, onLoad, onSelect]);

  const display = shown
    ? variant === 'bar'
      ? shortModelName(shown.displayName)
      : shown.displayName
    : loading
    ? t('c3.loadingModel')
    : t('c3.chooseModel');

  return (
    <>
      <HapticPressable
        accessibilityRole="button"
        accessibilityLabel={t('c7.currentModelA11y', {
          name: shown?.displayName ?? t('c7.unknown'),
        })}
        testID="model-picker-trigger"
        onPress={toggle}
        hitSlop={6}
        style={({ pressed }) => [
          variant === 'icon'
            ? styles.iconTrigger
            : variant === 'chip'
            ? styles.chip
            : variant === 'bar'
            ? styles.bar
            : styles.trigger,
          pressed && styles.pressed,
        ]}
      >
        {variant === 'icon' ? (
          shown ? (
            <ModelIcon
              modelId={shown.upstreamModelId}
              displayName={shown.displayName}
              size={30}
            />
          ) : (
            <Icon name="sparkle" size={20} color={theme.color.textMuted} />
          )
        ) : (
          <>
            {variant === 'bar' ? (
              shown ? (
                <ModelIcon
                  modelId={shown.upstreamModelId}
                  displayName={shown.displayName}
                  size={22}
                />
              ) : (
                <Icon name="sparkle" size={14} color={theme.color.textMuted} />
              )
            ) : null}
            <Text
              numberOfLines={1}
              style={[
                variant === 'chip'
                  ? styles.chipText
                  : variant === 'bar'
                  ? styles.barText
                  : styles.triggerText,
                variant === 'bar' ? styles.barTextGrow : null,
              ]}
            >
              {display}
            </Text>
            <Icon
              name="chevron-down"
              size={variant === 'bar' ? 8 : 12}
              color={
                variant === 'chip'
                  ? theme.color.textSecondary
                  : theme.color.textMuted
              }
            />
          </>
        )}
      </HapticPressable>
    </>
  );
}

const makeStyles = (theme: Theme) =>
  StyleSheet.create({
    iconTrigger: {
      width: 44,
      height: 44,
      alignItems: 'center',
      justifyContent: 'center',
      borderRadius: 12,
    },
    trigger: {
      flexDirection: 'row',
      alignItems: 'center',
      alignSelf: 'center',
      maxWidth: '100%',
    },
    triggerText: {
      ...theme.typography.description,
      color: theme.color.textMuted,
      flexShrink: 1,
    },
    /*
    工具条里的模型项，对照原型 07 的 .ct：
    高 30、圆角 9、内容左对齐、文字 11.5 号。

    **宽度跟着内容（fit-content）**：之前用 flex: 1 撑满整行，热区一路铺到
    权限模式旁边——点在模型名右边的空白处也会打开模型列表，看着像误触。
    现在只包住「图标 + 名字 + 箭头」，右侧空白交给 Composer 的 spacer。
  */
    bar: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 4,
      flexShrink: 1,
      height: 30,
      paddingHorizontal: 7,
      borderRadius: theme.radius.xl / 2,
    },
    barText: {
      flexShrink: 1,
      ...theme.typography.description,
      color: theme.color.textMuted,
    },
    /**
     * 工具条形态下文字允许收缩（名字过长时省略），但不主动撑宽。
     * 用 flex: 1 会把箭头推到单元格右缘，热区也跟着变宽；
     * 现在箭头紧跟在文字后面，热区与可见内容一致。
     */
    barTextGrow: { flexShrink: 1 },
    chip: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: theme.space.xs,
      maxWidth: 190,
      height: 30,
      paddingHorizontal: theme.space.gap,
      borderRadius: theme.radius.pill,
      backgroundColor: theme.color.bgSubtle,
    },
    chipText: {
      flexShrink: 1,
      ...theme.typography.description,
      color: theme.color.textSecondary,
    },
    pressed: { opacity: 0.7 },
  });
