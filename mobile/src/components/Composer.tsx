/**
 * [INPUT]: 依赖主题 token、Icon 与调用方注入的模型 / 权限模式控件。
 * [OUTPUT]: 底部输入区：输入框在上，工具条在下（附件、引用文件、模型、模式、发送/停止）。
 * [POS]: 聊天页唯一的输入点；模型与模式的弹层由外部控件自带，本组件只负责摆位。
 * [PROTOCOL]: 槽位为空时不占位；发送键在空白、断开、上传中三种情况禁用。
 */

import React, { useCallback, useState } from 'react';
import {
  StyleSheet,
  TextInput,
  View,
} from 'react-native';
import { HapticPressable } from '../ui/HapticPressable';

import { Icon } from '../ui/Icon';
import { type Theme } from '../ui/theme';
import { useStyles, useTheme } from '../ui/ThemeProvider';

import type { ReactNode } from 'react';

export interface ComposerProps {
  /** 正在等本轮结束；此时按钮变成「停止」 */
  sending: boolean;
  /** 连接不可用时禁止发送 */
  disabled?: boolean;
  disabledHint?: string;
  /**
   * 额外禁用条件，例如附件还在上传。
   * 与 disabled 分开是因为文案不同：一个说「连不上」，一个说「还在传」。
   */
  blocked?: boolean;
  blockedHint?: string;
  /** 工具条里的模型控件（现有 ModelPicker，自带弹层） */
  modelControl?: ReactNode;
  /** 工具条里的权限模式控件（现有 ModePicker，自带弹层） */
  modeControl?: ReactNode;
  /** 输入框上方的附件缩略图条 */
  attachments?: ReactNode;
  /** 「＋」的点击；不传则不显示该按钮 */
  onOpenActions?(): void;
  /** 「引用工作区文件」的点击；不传则不显示该按钮 */
  onReferenceFile?(): void;
  onSend(text: string): void | Promise<void>;
  onCancel(): void | Promise<void>;
}

export function Composer({
  sending,
  disabled = false,
  disabledHint = '当前不可发送',
  blocked = false,
  blockedHint = '请稍候',
  modelControl,
  modeControl,
  attachments,
  onOpenActions,
  onReferenceFile,
  onSend,
  onCancel,
}: ComposerProps): React.JSX.Element {
  const theme = useTheme();
  const styles = useStyles(makeStyles);
  const [text, setText] = useState('');
  const trimmed = text.trim();
  /*
    本轮进行中也能发：那不是打断，而是排进队列，由服务端在轮次结束后
    按顺序发出（T23）。所以「空白 / 断开 / 上传中」禁用之外，不再因
    sending 而禁用整个发送通道——只有「立即发送」退化成「排队发送」。
  */
  const canSend = !disabled && !blocked && !sending && trimmed.length > 0;
  const canQueue = !disabled && !blocked && sending && trimmed.length > 0;
  const placeholder = disabled
    ? disabledHint
    : blocked
      ? blockedHint
      : sending
        ? '本轮进行中，输入的内容会排队发送'
        : '继续追问，或让 Agent 接着做…';

  const submit = useCallback(() => {
    if (!canSend && !canQueue) return;
    setText('');
    // 不 await：服务端整轮结束才返回，界面靠通知渲染
    Promise.resolve(onSend(trimmed)).catch(() => undefined);
  }, [canQueue, canSend, onSend, trimmed]);

  return (
    <View
      style={[styles.composer, disabled && styles.composerDisabled]}
      testID="chat-composer">
      {attachments}

      <TextInput
        value={text}
        onChangeText={setText}
        editable={!disabled}
        multiline
        placeholder={placeholder}
        placeholderTextColor={theme.color.textFaint}
        style={styles.input}
        testID="chat-composer-input"
        onSubmitEditing={submit}
        blurOnSubmit={false}
        returnKeyType="default"
      />

      <View style={styles.toolbar}>
        {onOpenActions ? (
          <HapticPressable
            accessibilityRole="button"
            accessibilityLabel="添加附件"
            testID="chat-actions"
            onPress={onOpenActions}
            hitSlop={4}
            style={({ pressed }) => [styles.tool, pressed && styles.toolPressed]}>
            <Icon name="plus" size={16} color={theme.color.textMuted} strokeWidth={1.7} />
          </HapticPressable>
        ) : null}

        {onReferenceFile ? (
          <HapticPressable
            accessibilityRole="button"
            accessibilityLabel="引用工作区文件"
            testID="chat-reference"
            onPress={onReferenceFile}
            hitSlop={4}
            style={({ pressed }) => [styles.tool, pressed && styles.toolPressed]}>
            <LinkGlyph color={theme.color.textMuted} />
          </HapticPressable>
        ) : null}

        {modelControl ? (
          <View style={styles.modelSlot} testID="composer-model-slot">
            {modelControl}
          </View>
        ) : null}

        {modeControl ? (
          <View style={styles.modeSlot} testID="composer-mode-slot">
            {modeControl}
          </View>
        ) : null}

        {sending ? (
          <>
            {canQueue ? (
              <HapticPressable
                accessibilityRole="button"
                accessibilityLabel="排队发送"
                testID="chat-queue"
                // 发送本身在 sendMessage 里给 medium，这里不重复震
                feedback="none"
                onPress={submit}
                hitSlop={4}
                style={({ pressed }) => [styles.send, pressed && styles.pressed]}>
                <Icon
                  name="arrow-up"
                  size={16}
                  color={theme.color.primaryForeground}
                  strokeWidth={2}
                />
              </HapticPressable>
            ) : null}
            <HapticPressable
              accessibilityRole="button"
              accessibilityLabel="停止"
              testID="chat-stop"
              // 取消由调用方给 light
              feedback="none"
              onPress={() => {
                Promise.resolve(onCancel()).catch(() => undefined);
              }}
              hitSlop={4}
              style={({ pressed }) => [styles.send, styles.stop, pressed && styles.pressed]}>
              <Icon name="stop" size={14} color={theme.color.textSecondary} />
            </HapticPressable>
          </>
        ) : (
          <HapticPressable
            accessibilityRole="button"
            accessibilityLabel="发送"
            accessibilityState={{ disabled: !canSend }}
            testID="chat-send"
            disabled={!canSend}
            // 发送本身在 sendMessage 里给 medium，这里不重复震
            feedback="none"
            onPress={submit}
            hitSlop={4}
            style={({ pressed }) => [
              styles.send,
              !canSend && styles.sendOff,
              pressed && styles.pressed,
            ]}>
            <Icon
              name="arrow-up"
              size={16}
              color={canSend ? theme.color.primaryForeground : theme.color.textFaint}
              strokeWidth={2}
            />
          </HapticPressable>
        )}
      </View>
    </View>
  );
}

/** 引用文件图标：两段斜置的圆角框，构成链条的最小可识别形状。 */
function LinkGlyph({ color }: { color: string }): React.JSX.Element {
  const styles = useStyles(makeStyles);
  return (
    <View style={styles.link}>
      <View style={[styles.linkLoop, styles.linkLoopFirst, { borderColor: color }]} />
      <View style={[styles.linkLoop, styles.linkLoopSecond, { borderColor: color }]} />
    </View>
  );
}

const makeStyles = (theme: Theme) =>
  StyleSheet.create({
    /*
      输入区就是屏幕底部这一整块，不再是一张浮在页面上的圆角卡片。

      之前是一个外面留 12、带 1px 描边、圆角 24 的框：左右两道缝让输入区
      看起来像一张卡贴在页面里，而它其实是这一屏唯一要长期停留的区域，
      越宽越好按。现在去掉描边与左右留白，改成通栏面板 + 顶部圆角，
      文本靠 padding 让开边缘。

      顶部那条 hairline 与顶部圆角配套：浅色主题下 bgSubtle 与页面底色只差
      5/255，去掉这条线面板边界就看不见了（palettes.ts 里 card 那一段有同样的记录）。
    */
    composer: {
      // 实测：只给 flexShrink:0 不够。父级是 flex 列，上面那条 flex:1 的 FlatList
      // 会把自己撑到可用高度，Composer 被压到只剩边框，输入框点不到。
      flexShrink: 0,
      paddingHorizontal: theme.space.md - 1,
      paddingTop: theme.space.gap + 1,
      paddingBottom: theme.space.gap - 1,
      backgroundColor: theme.color.bgSubtle,
      borderTopLeftRadius: theme.radius.card,
      borderTopRightRadius: theme.radius.card,
      /*
        四条边同宽、只把底边设成 0。

        Android 上只给 borderTopWidth 时，边框层会退化成「画一条直线」——
        圆角弧线上没有描边，看起来像一条横线把两个角切掉（真机截图确认过）。
        四边同宽才走带圆角的路径绘制；左右两条贴在屏幕边缘、底边为 0，
        视觉上仍然只有顶部一条线，但两个角是连着画的。
      */
      borderWidth: theme.hairline,
      borderBottomWidth: 0,
      borderColor: theme.color.border,
    },
    composerDisabled: { opacity: 0.7 },
    input: {
      minHeight: 22,
      maxHeight: 96,
      paddingTop: 2,
      paddingBottom: theme.space.sm - 2,
      fontSize: theme.font.rowTitle,
      lineHeight: theme.lineHeight.body,
      color: theme.color.text,
    },
    toolbar: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 1,
      marginTop: 2,
    },
    tool: {
      height: 30,
      minWidth: 30,
      paddingHorizontal: theme.space.sm - 1,
      borderRadius: 9,
      alignItems: 'center',
      justifyContent: 'center',
    },
    toolPressed: { backgroundColor: theme.color.bgPressed },
    modelSlot: { flex: 1, minWidth: 0, paddingLeft: theme.space.xxs },
    modeSlot: { flexShrink: 0 },
    link: { width: 18, height: 18 },
    linkLoop: {
      position: 'absolute',
      width: 9,
      height: 14,
      borderWidth: 1.5,
      borderRadius: 5,
      transform: [{ rotate: '-42deg' }],
    },
    linkLoopFirst: { left: 0, top: 4 },
    linkLoopSecond: { left: 4, top: 0 },
    send: {
      width: 32,
      height: 32,
      borderRadius: theme.radius.pill,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: theme.color.primary,
    },
    sendOff: { backgroundColor: theme.color.bgPressed },
    stop: {
      backgroundColor: theme.color.bgPressed,
      borderWidth: theme.hairline,
      borderColor: theme.color.borderStrong,
    },
    pressed: { opacity: 0.85 },
  });

export default Composer;
