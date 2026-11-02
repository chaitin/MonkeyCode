/**
 * [INPUT]: 依赖会话的 availableModes / currentModeId 与主题 token。
 * [OUTPUT]: 模式 chip 与选择弹层；免审批模式用警示色常驻显示。
 * [POS]: 输入框上方三个控件之一；模式决定「命令要不要问一句」，必须一眼可见。
 * [PROTOCOL]: 切换走 session/set_mode；服务端可能降级，以返回值回写。
 */

import React, { useCallback, useState } from 'react';
import { Modal, ScrollView, StyleSheet, Text, View } from 'react-native';
import { HapticPressable } from '../ui/HapticPressable';

import type { SessionModes } from '../types';
import { Icon } from '../ui/Icon';
import { type Theme } from '../ui/theme';
import { useBottomInset } from '../ui/keyboard';
import { useStyles, useTheme } from '../ui/ThemeProvider';

export interface ModePickerProps {
  modes: SessionModes | null;
  onSelect(modeId: string): void;
  /**
   * chip：文字胶囊（旧布局，输入框上方的控件行）。
   * icon：只有盾牌图标（原型 07 的输入框工具条），模式名放在无障碍标签里。
   */
  variant?: 'chip' | 'icon';
}

/** 已知模式的中文名。服务端给的 name 优先，这里只兜底没给名字的情况。 */
const MODE_TEXT: Record<string, { label: string; hint: string }> = {
  auto: { label: '自动', hint: '由执行设备判断是否需要确认' },
  default: { label: '默认', hint: '改动文件、执行命令前先询问' },
  plan: { label: '计划', hint: '只读分析，不修改任何文件' },
  bypassPermissions: { label: '免审批', hint: '所有操作直接执行，不再询问' },
};

function modeLabel(id: string, fallback: string): string {
  return MODE_TEXT[id]?.label ?? fallback;
}

/** 免审批是最危险的一档，需要独立的视觉提示，不能和普通模式长得一样。 */
export function isDangerousMode(id: string): boolean {
  return id === 'bypassPermissions';
}

export function ModePicker({
  modes,
  onSelect,
  variant = 'chip',
}: ModePickerProps): React.JSX.Element | null {
  const theme = useTheme();
  const styles = useStyles(makeStyles);
  // 弹层贴底，必须让出机器导航栏高度
  const bottomInset = useBottomInset();
  const [open, setOpen] = useState(false);

  const choose = useCallback(
    (modeId: string) => {
      setOpen(false);
      onSelect(modeId);
    },
    [onSelect],
  );

  // 服务端没给模式表时整块不渲染，避免出现一个点开是空的控件
  if (!modes || modes.availableModes.length === 0) return null;

  const current = modes.availableModes.find(mode => mode.id === modes.currentModeId);
  const currentLabel = modeLabel(
    modes.currentModeId,
    current?.name ?? modes.currentModeId,
  );
  const dangerous = isDangerousMode(modes.currentModeId);

  return (
    <>
      <HapticPressable
        accessibilityRole="button"
        accessibilityLabel={`当前模式 ${currentLabel}，点按切换`}
        accessibilityHint={dangerous ? '免审批模式下所有操作直接执行' : undefined}
        testID="mode-picker-trigger"
        onPress={() => setOpen(true)}
        hitSlop={6}
        style={({ pressed }) => [
          variant === 'icon' ? styles.icon : styles.chip,
          variant === 'chip' && dangerous && styles.chipDanger,
          pressed && styles.pressed,
        ]}>
        {variant === 'icon' ? (
          // 盾牌 = 权限：这个图标本身就能说明它管「要不要问你一句」
          <Icon
            name="shield"
            size={15}
            color={dangerous ? theme.color.danger : theme.color.textSecondary}
            strokeWidth={1.6}
          />
        ) : (
          <>
            <Text style={[styles.chipText, dangerous && styles.chipTextDanger]}>
              {currentLabel}
            </Text>
            <Icon
              name="chevron-down"
              size={12}
              color={dangerous ? theme.color.danger : theme.color.textSecondary}
            />
          </>
        )}
      </HapticPressable>

      <Modal
        transparent
        visible={open}
        animationType="fade"
        onRequestClose={() => setOpen(false)}>
        <HapticPressable style={styles.backdrop} onPress={() => setOpen(false)}>
          <HapticPressable
            style={[
              styles.sheet,
              { paddingBottom: theme.space.lg + bottomInset },
            ]}
            onPress={() => undefined}>
            <View style={styles.sheetHeader}>
              <Text style={styles.sheetTitle}>执行模式</Text>
            </View>
            <ScrollView keyboardShouldPersistTaps="handled">
              {modes.availableModes.map(mode => {
                const active = mode.id === modes.currentModeId;
                const label = modeLabel(mode.id, mode.name);
                const hint =
                  mode.description ?? MODE_TEXT[mode.id]?.hint ?? '';
                const warn = isDangerousMode(mode.id);
                return (
                  <HapticPressable
                    key={mode.id}
                    accessibilityRole="button"
                    accessibilityState={{ selected: active }}
                    testID={`mode-picker-item-${mode.id}`}
                    onPress={() => choose(mode.id)}
                    style={({ pressed }) => [
                      styles.row,
                      active && styles.rowActive,
                      pressed && styles.pressed,
                    ]}>
                    <View style={styles.rowBody}>
                      <Text style={[styles.rowTitle, warn && styles.rowTitleDanger]}>
                        {label}
                      </Text>
                      {hint ? <Text style={styles.rowHint}>{hint}</Text> : null}
                    </View>
                    {active ? (
                      <Icon name="check" size={18} color={theme.color.text} />
                    ) : null}
                  </HapticPressable>
                );
              })}
            </ScrollView>
          </HapticPressable>
        </HapticPressable>
      </Modal>
    </>
  );
}

const makeStyles = (theme: Theme) => StyleSheet.create({
  icon: {
    width: 32,
    height: 32,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: theme.radius.pill,
  },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.xs,
    height: 30,
    paddingHorizontal: theme.space.gap,
    borderRadius: theme.radius.pill,
    backgroundColor: theme.color.bgSubtle,
  },
  chipDanger: { backgroundColor: theme.color.dangerBg },
  chipText: {
    fontSize: theme.font.tiny,
    fontWeight: theme.weight.medium,
    color: theme.color.textSecondary,
  },
  chipTextDanger: { color: theme.color.danger },
  backdrop: {
    flex: 1,
    justifyContent: 'flex-end',
    backgroundColor: 'rgba(0,0,0,0.32)',
  },
  sheet: {
    maxHeight: '70%',
    borderTopLeftRadius: theme.radius.xl,
    borderTopRightRadius: theme.radius.xl,
    backgroundColor: theme.color.bg,
    paddingBottom: theme.space.lg,
    overflow: 'hidden',
  },
  sheetHeader: {
    paddingHorizontal: theme.space.md,
    paddingTop: theme.space.md,
    paddingBottom: theme.space.gap,
  },
  sheetTitle: {
    fontSize: theme.font.body,
    fontWeight: theme.weight.semibold,
    color: theme.color.text,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 60,
    paddingHorizontal: theme.space.md,
    borderTopWidth: theme.hairline,
    borderTopColor: theme.color.border,
  },
  rowActive: { backgroundColor: theme.color.bgSubtle },
  rowBody: { flex: 1, paddingVertical: theme.space.gap },
  rowTitle: { fontSize: theme.font.body, color: theme.color.text },
  rowTitleDanger: { color: theme.color.danger },
  rowHint: {
    marginTop: theme.space.xxs,
    fontSize: theme.font.caption,
    lineHeight: theme.lineHeight.caption,
    color: theme.color.textMuted,
  },
  pressed: { opacity: 0.75 },
});

export default ModePicker;
