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
   * trust：发送键左侧的信任等级，展开仍是同一个模式弹层。
   * toggle：发送键左侧的开关，点一下就在「自动」与「完全信任」之间切换，不弹层。
   */
  variant?: 'chip' | 'icon' | 'trust' | 'toggle';
}

/** 已知模式的中文名。服务端给的 name 优先，这里只兜底没给名字的情况。 */
const MODE_TEXT: Record<string, { label: string; hint: string }> = {
  auto: { label: '自动审批', hint: '由执行设备判断是否需要确认' },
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

/**
 * 信任等级：把多个执行模式压成用户能一眼分清的两种态度。
 *
 * 服务端给的是 auto / default / plan / bypassPermissions 四档，但它们对用户
 * 只有一件事要判断——「会不会先问我」。免审批之外全部算部分信任：会问、
 * 或者干脆只读。显示层用两档，弹层里仍保留每个模式的完整说明。
 */
export function trustLabel(id: string): { label: string; dangerous: boolean } {
  return isDangerousMode(id)
    ? { label: '完全信任', dangerous: true }
    : { label: '部分信任', dangerous: false };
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

  const current = modes.availableModes.find(
    mode => mode.id === modes.currentModeId,
  );
  const currentLabel = modeLabel(
    modes.currentModeId,
    current?.name ?? modes.currentModeId,
  );
  const dangerous = isDangerousMode(modes.currentModeId);
  const trust = trustLabel(modes.currentModeId);

  /*
    toggle：发送键左侧的两档开关。

    用户只需要回答一件事——「会不会先问我」。所以面板只留两个落点：
    当前危险就切回安全档，否则切到完全信任。安全档优先回到「自动」，
    服务端没给 auto 时退到第一个非免审批的模式，避免切出一个不存在的档。
  */
  if (variant === 'toggle') {
    const safeMode =
      modes.availableModes.find(mode => mode.id === 'auto') ??
      modes.availableModes.find(mode => !isDangerousMode(mode.id));
    // 服务端根本没有免审批档时这个开关无事可做，整块不渲染
    if (!safeMode) return null;

    return (
      <HapticPressable
        accessibilityRole="switch"
        accessibilityLabel="完全信任"
        accessibilityHint={
          dangerous
            ? '当前所有操作直接执行，点按改回自动审批'
            : '点按后所有操作直接执行，不再询问'
        }
        accessibilityState={{ checked: dangerous }}
        testID="mode-picker-trigger"
        onPress={() => onSelect(dangerous ? safeMode.id : 'bypassPermissions')}
        hitSlop={6}
        style={({ pressed }) => [
          styles.toggle,
          dangerous && styles.toggleDanger,
          pressed && styles.pressed,
        ]}
      >
        <Text style={[styles.toggleText, dangerous && styles.toggleTextDanger]}>
          {dangerous ? '完全信任' : '自动审批'}
        </Text>
      </HapticPressable>
    );
  }

  return (
    <>
      <HapticPressable
        accessibilityRole="button"
        accessibilityLabel={`当前权限 ${trust.label}，点按切换`}
        accessibilityHint={dangerous ? '完全信任下所有操作直接执行' : undefined}
        testID="mode-picker-trigger"
        onPress={() => setOpen(true)}
        hitSlop={6}
        style={({ pressed }) => [
          variant === 'icon'
            ? styles.icon
            : variant === 'trust'
            ? styles.trust
            : styles.chip,
          variant === 'chip' && dangerous && styles.chipDanger,
          variant === 'trust' && dangerous && styles.trustDanger,
          pressed && styles.pressed,
        ]}
      >
        {variant === 'icon' ? (
          // 盾牌 = 权限：这个图标本身就能说明它管「要不要问你一句」
          <Icon
            name="shield"
            size={15}
            color={dangerous ? theme.color.danger : theme.color.textSecondary}
            strokeWidth={1.6}
          />
        ) : variant === 'trust' ? (
          <>
            <Icon
              name="shield"
              size={13}
              color={dangerous ? theme.color.danger : theme.color.textMuted}
              strokeWidth={1.6}
            />
            <Text
              style={[styles.trustText, dangerous && styles.chipTextDanger]}
            >
              {trust.label}
            </Text>
            <Icon
              name="chevron-down"
              size={10}
              color={dangerous ? theme.color.danger : theme.color.textMuted}
            />
          </>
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
        onRequestClose={() => setOpen(false)}
      >
        <HapticPressable style={styles.backdrop} onPress={() => setOpen(false)}>
          <HapticPressable
            style={[
              styles.sheet,
              { paddingBottom: theme.space.lg + bottomInset },
            ]}
            onPress={() => undefined}
          >
            <View style={styles.sheetHeader}>
              <Text style={styles.sheetTitle}>执行模式</Text>
            </View>
            <ScrollView keyboardShouldPersistTaps="handled">
              {modes.availableModes.map(mode => {
                const active = mode.id === modes.currentModeId;
                const label = modeLabel(mode.id, mode.name);
                const hint = mode.description ?? MODE_TEXT[mode.id]?.hint ?? '';
                const warn = isDangerousMode(mode.id);
                const tag = trustLabel(mode.id);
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
                    ]}
                  >
                    <View style={styles.rowBody}>
                      <View style={styles.rowHead}>
                        <Text
                          style={[
                            styles.rowTitle,
                            warn && styles.rowTitleDanger,
                          ]}
                        >
                          {label}
                        </Text>
                        <Text
                          style={[styles.rowTag, warn && styles.rowTagDanger]}
                        >
                          {tag.label}
                        </Text>
                      </View>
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

const makeStyles = (theme: Theme) =>
  StyleSheet.create({
    icon: {
      width: 32,
      height: 32,
      alignItems: 'center',
      justifyContent: 'center',
      borderRadius: theme.radius.xl / 2,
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
    /*
    trust：发送键左侧的信任等级。
    没有底色，只靠文字与一个盾牌——它挨着主色发送键，再铺一层胶囊会抢掉发送的注意力。
  */
    trust: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 3,
      height: 30,
      paddingHorizontal: theme.space.xs + 1,
      borderRadius: theme.radius.xl / 2,
    },
    trustDanger: { backgroundColor: theme.color.dangerBg },
    /*
    toggle：两档开关。
    没有图标，只留一行字——盾牌和箭头在小屏上与发送键抢位置，
    而「自动 / 完全信任」两个词本身已经说清了状态。
  */
    toggle: {
      alignItems: 'center',
      justifyContent: 'center',
      height: 30,
      paddingHorizontal: theme.space.sm,
      borderRadius: theme.radius.xl / 2,
    },
    toggleDanger: { backgroundColor: theme.color.dangerBg },
    toggleText: {
      ...theme.typography.description,
      color: theme.color.textMuted,
    },
    toggleTextDanger: { color: theme.color.danger },
    trustText: {
      ...theme.typography.description,
      color: theme.color.textMuted,
    },
    chipText: {
      ...theme.typography.description,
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
      ...theme.typography.title,
      color: theme.color.text,
    },
    row: {
      flexDirection: 'row',
      alignItems: 'center',
      minHeight: 60,
      paddingHorizontal: theme.space.md,
      borderTopWidth: 0,
      borderTopColor: theme.color.border,
    },
    rowActive: { backgroundColor: theme.color.bgSubtle },
    rowBody: { flex: 1, paddingVertical: theme.space.gap },
    rowHead: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: theme.space.sm,
    },
    /** 每行的信任等级：说明这一档属于「会问你」还是「直接做」 */
    rowTag: {
      ...theme.typography.caption,
      color: theme.color.textFaint,
      borderWidth: theme.hairline,
      borderColor: theme.color.border,
      borderRadius: theme.radius.pill,
      paddingHorizontal: theme.space.sm - 2,
      paddingVertical: 1,
    },
    rowTagDanger: {
      color: theme.color.danger,
      borderColor: theme.color.danger,
    },
    rowTitle: {
      ...theme.typography.listTitle,
      color: theme.color.text,
    },
    rowTitleDanger: { color: theme.color.danger },
    rowHint: {
      marginTop: theme.space.xxs,
      ...theme.typography.description,
      color: theme.color.textMuted,
    },
    pressed: { opacity: 0.75 },
  });

export default ModePicker;
