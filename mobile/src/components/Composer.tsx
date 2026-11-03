/**
 * [INPUT]: 依赖主题 token、Icon 与调用方注入的模型 / 权限模式控件。
 * [OUTPUT]: 底部输入区：输入框在上，工具条在下（附件、引用文件、模型、模式、发送/停止）。
 * [POS]: 聊天页唯一的输入点；模型与模式的弹层由外部控件自带，本组件只负责摆位。
 * [PROTOCOL]: 槽位为空时不占位；发送键在空白、断开、上传中三种情况禁用。
 */

import React, { useCallback, useState } from 'react';
import {
  Platform,
  StyleSheet,
  TextInput,
  useWindowDimensions,
  View,
} from 'react-native';
import { HapticPressable } from '../ui/HapticPressable';

import { Icon } from '../ui/Icon';
import { IconGlyph } from '../ui/IconGlyph';
import { type Theme } from '../ui/theme';
import { useStyles, useTheme } from '../ui/ThemeProvider';
import { floatingBottomGap } from '../ui/dock-spacing';

import type { ReactNode } from 'react';

/**
 * 宽屏阈值（dp）。
 *
 * 600 是平铺平板竖屏与折叠屏展开后的常见宽度下界；手机横屏也在这个区间内，
 * 同样需要限宽，否则输入框会横贯整屏。
 */
export const WIDE_SCREEN_MIN_WIDTH = 600;

/**
 * 宽屏下的输入卡片最大宽度（dp）。
 *
 * 620 与正文阅读宽度的上限对齐：再宽一行字就太长，眼球回扫成本变高。
 */
export const COMFORT_WIDTH = 620;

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
  onSend,
  onCancel,
}: ComposerProps): React.JSX.Element {
  const theme = useTheme();
  const styles = useStyles(makeStyles);
  /*
    宽屏（平板、横屏、折叠展开）时输入卡片靠右下角，宽度收到 COMFORT_WIDTH。

    手机竖屏铺满整行是对的；到了宽屏，一行的长度远超舒适阅读宽度，
    输入框被拉成一条长带，光标与发送键隔着一整个屏幕。
    限宽之后它落回拇指与视线的右下角，正文区也不会被一条横贯的框切断。
  */
  const { width } = useWindowDimensions();
  const wide = width >= WIDE_SCREEN_MIN_WIDTH;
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
      style={styles.composer}
      testID="chat-composer">
      {/*
        浮动卡片：四周留白、圆角、阴影，不再通栏贴底。
        卡片是最外层可见边界，输入框与工具条都在它内部。
      */}
      <View
        style={[styles.card, wide && styles.cardWide]}
        testID="chat-composer-card">
        {attachments}

        <TextInput
          value={text}
          onChangeText={setText}
          editable={!disabled}
          multiline
          placeholder={placeholder}
          placeholderTextColor={theme.color.textFaint}
          style={[styles.input, disabled && styles.composerDisabled]}
          testID="chat-composer-input"
          onSubmitEditing={submit}
          blurOnSubmit={false}
          returnKeyType="default"
        />

        <View style={[styles.toolbar, disabled && styles.composerDisabled]}>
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

          {modelControl ? (
            <View style={styles.modelSlot} testID="composer-model-slot">
              {modelControl}
            </View>
          ) : null}

          {/* 把右侧的权限与发送推到边上：模型项本身不再撑满剩余宽度 */}
          <View style={styles.spacer} />

          {/* 权限模式常驻在发送键左侧：它决定「要不要先问你一句」，比模型更该一眼看到 */}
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
                  <IconGlyph
                    name="arrow-up"
                    size={17}
                    color={theme.color.primaryForeground}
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
                {/* 方块要够大才看得出来是「停」：14 号下只有 6dp，几乎看不见 */}
                <Icon name="stop" size={20} color={theme.color.text} />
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
              <IconGlyph
                name="arrow-up"
                size={17}
                color={canSend ? theme.color.primaryForeground : theme.color.textFaint}
              />
            </HapticPressable>
          )}
        </View>
      </View>
    </View>
  );
}

const makeStyles = (theme: Theme) =>
  StyleSheet.create({
    /*
      浮动输入区：整块离屏幕左右与底部都留出空白，不再通栏贴底。

      为什么改回浮动卡片：通栏面板与页面底色只差几个色阶，边界靠一条 hairline
      撑住，视觉上更像「页面被截断」而不是「一个可以输入的地方」。卡片 + 阴影
      把它从内容里抬起来，底部留白也把系统手势区让得更自然。
    */
    composer: {
      // 实测：只给 flexShrink:0 不够。父级是 flex 列，上面那条 flex:1 的 FlatList
      // 会把自己撑到可用高度，Composer 被压到只剩边框，输入框点不到。
      flexShrink: 0,
      // 宽屏限宽后靠右：卡片右边距由下面的 paddingHorizontal 统一给
      alignItems: 'flex-end',
      paddingHorizontal: theme.space.md - 1,
      /*
        上下留白按「内容一两行时也要离键盘一位」取，不再贴着底边。

        卡片高度按三行保底，内容只有一两行时下面本来就是空的；
        底部再只留 10dp，整块就贴在键盘或手势条上，读起来像被截断。
      */
      paddingTop: theme.space.md,
      // 鸿蒙与 dock 共用浮动间距；导航安全区由 ChatScreen 外层单独让出。
      paddingBottom: (Platform.OS as string) === 'harmony'
        ? floatingBottomGap(theme.dock)
        : theme.space.md + theme.space.xs,
    },
    composerDisabled: { opacity: 0.7 },
    /*
      卡片本体。

      阴影与圆角分在同一层是可以的：这里没有 overflow: hidden，
      附件条与输入框都靠内距让开边缘，不会溢出圆角。
    */
    /*
      窄屏铺满，宽屏收窄：width 100% + maxWidth，再配合外层的 flex-end 靠右。
      只写 maxWidth 不够——不声明 width 时卡片会收缩到内容宽度。
    */
    cardWide: { maxWidth: COMFORT_WIDTH },
    card: {
      width: '100%',
      borderRadius: theme.radius.xl,
      backgroundColor: theme.color.card,
      borderWidth: theme.hairline,
      borderColor: theme.color.border,
      paddingHorizontal: theme.space.gap,
      paddingTop: theme.space.gap,
      paddingBottom: theme.space.sm - 2,
      shadowColor: '#000',
      shadowOpacity: 0.16,
      shadowRadius: 16,
      shadowOffset: { width: 0, height: 6 },
      elevation: 10,
    },
    input: {
      /*
        默认三行高（原两行 × 1.5）：一行像一条细缝，两行仍然偏矮；
        三行既有明确的输入区体积，也能容下两三句追问不被立刻截断。
      */
      minHeight: theme.lineHeight.body * 3,
      maxHeight: theme.lineHeight.body * 6,
      textAlignVertical: 'top',
      paddingTop: 0,
      paddingBottom: theme.space.sm,
      fontSize: theme.font.rowTitle,
      lineHeight: theme.lineHeight.body,
      color: theme.color.text,
    },
    toolbar: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 1,
    },
    tool: {
      height: 30,
      minWidth: 30,
      paddingHorizontal: theme.space.sm - 1,
      borderRadius: theme.radius.xl / 2,
      alignItems: 'center',
      justifyContent: 'center',
    },
    toolPressed: { backgroundColor: theme.color.bgPressed },
    /*
      模型项只占内容宽度：热区与可见文字一致，点右侧空白不会误开模型列表。
      撑开剩余空间交给下面的 spacer。
    */
    modelSlot: { flexShrink: 1, minWidth: 0, paddingLeft: theme.space.xxs },
    spacer: { flex: 1 },
    modeSlot: { flexShrink: 0, marginRight: theme.space.xxs },
    /*
       内层按钮圆角取输入卡片的一半，保持嵌套轮廓协调。
      方形圆角在主色实底上更像「一块按键」，圆形会显得悬浮、与卡片脱开。
    */
    send: {
      width: 34,
      height: 34,
      borderRadius: theme.radius.xl / 2,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: theme.color.primary,
    },
    sendOff: { backgroundColor: theme.color.bgPressed },
    /*
      停止键：与发送键同尺寸，但走「surface + 粗描边 + 实心方块」。
      之前用 bgPressed 打底、hairline 描边、6dp 的小方块，
      在深色主题下几乎与卡片同色，看起来像一个空按钮——用户以为按钮坏了。
    */
    stop: {
      backgroundColor: theme.color.card,
      borderWidth: 1.5,
      borderColor: theme.color.borderStrong,
    },
    pressed: { opacity: 0.85 },
  });

export default Composer;
