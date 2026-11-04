/**
 * [INPUT]: 依赖 Markdown 渲染、ToolCallCard、Clipboard / showToast 与 theme token。
 * [OUTPUT]: 助手消息：名行 + 「思考与工具调用」聚合折叠行 + 正文 Markdown + 底部操作行。
 * [POS]: 聊天页助手侧的唯一渲染点；按 part 类型分派，未知类型已在归一阶段丢弃。
 * [PROTOCOL]: 聚合与折叠规则见 docs/IMPLEMENTATION-PLAN.md 13.3 的「消息渲染规则」。
 */

import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Clipboard,
  Image,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { Accordion } from 'heroui-native/accordion';
import { MessageFlow, MESSAGE_LAYOUT_TRANSITION } from '../ui/message-motion';
import { useMotionReduced } from '../ui/motion';
import { ActivityText } from './ActivityText';
import { HapticPressable } from '../ui/HapticPressable';

import { type Theme } from '../ui/theme';
import { useStyles, useTheme } from '../ui/ThemeProvider';
import { Icon } from '../ui/Icon';
import { IconGlyph } from '../ui/IconGlyph';
import { showToast } from '../ui/toast';
import { roleDisplayName, type AssistantRole } from '../store/role';
import type {
  ChatMessage,
  DeviceFileRef,
  MessagePart,
  ToolCallDetail,
} from '../types';
import { AttachmentView } from './AttachmentView';
import { Markdown } from './markdown/Render';
import ToolCallCard from './ToolCallCard';

/* ---------------- 聚合：连续的思考 + 工具调用 ---------------- */

/** 聚合块里的一条：一段思考，或一次工具调用。 */
export type ProcessEntry =
  | { kind: 'thought'; text: string }
  | { kind: 'tool'; toolCallId: string };

/** 一条消息切成若干段：聚合块（过程）或单独渲染的 part（正文等）。 */
export type AssistantSegment =
  | { kind: 'process'; key: string; entries: ProcessEntry[] }
  | { kind: 'part'; key: string; part: MessagePart };

/**
 * 把 parts 切成段。
 *
 * 规则：相邻的 thought / tool_call 归入同一组；遇到其他类型（正文、文件、压缩、错误）
 * 就切断，单独渲染。切断后新的过程组从下一条 thought / tool_call 重新开始。
 *
 * key 用「这一组的起始下标」，不能用 parts.length 或切断处：
 * 流式追加时长度每来一个 part 就变一次，尾部过程组的 key 跟着变，
 * React 会把它当成新组件卸载重建——用户展开的「思考过程」就被收起了（T24）。
 */
export function groupParts(parts: MessagePart[]): AssistantSegment[] {
  const segments: AssistantSegment[] = [];
  let current: ProcessEntry[] | null = null;
  /** 过程组的起始下标：key 用它，不能用「切断处」或 parts.length */
  let startIndex = 0;

  const flush = (): void => {
    if (current && current.length > 0) {
      segments.push({
        kind: 'process',
        key: `process-${startIndex}`,
        entries: current,
      });
    }
    current = null;
  };

  parts.forEach((part, index) => {
    if (part.type === 'thought') {
      if (!current) {
        current = [];
        startIndex = index;
      }
      current = [...current, { kind: 'thought', text: part.text }];
      return;
    }
    if (part.type === 'tool_call') {
      if (!current) {
        current = [];
        startIndex = index;
      }
      current = [...current, { kind: 'tool', toolCallId: part.toolCallId }];
      return;
    }
    flush();
    segments.push({ kind: 'part', key: `part-${index}`, part });
  });
  flush();

  return segments;
}

/** 毫秒 → 聚合行上的短耗时：38s / 2m41s。 */
export function shortDuration(ms: number): string {
  const seconds = Math.max(1, Math.round(ms / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  return rest === 0 ? `${minutes}m` : `${minutes}m${rest}s`;
}

/* ---------------- 过程折叠块 ---------------- */

interface ProcessBlockProps {
  entries: ProcessEntry[];
  toolCalls: Record<string, ToolCallDetail>;
  /** 整条消息的耗时；拿不到就不显示 */
  durationMs?: number;
}

/**
 * 连续过程折叠成一行。
 *
 * 默认收起：一行「已思考并调用 N 个工具 + 耗时」，避免过程淹没结论；
 * 展开后先列思考正文，再列工具行。
 */

/**
 * 思考正文最多显示几行，超出后内部滚动。
 *
 * 限制的原因是长思考会把整屏占满，把真正的结论挤到屏幕外：
 * 一次 66 个工具的调用下来，思考正文能有两屏，用户想看的正文反而要翻很久。
 */
export const THOUGHT_MAX_LINES = 6;

/** 思考正文的行高；样式与最大高度共用这一个值，避免两处漂移。 */
export function thoughtLineHeight(theme: Theme): number {
  return theme.typography.description.lineHeight;
}

function ProcessBlock({
  entries,
  toolCalls,
  durationMs,
}: ProcessBlockProps): React.JSX.Element {
  const motionReduced = useMotionReduced();
  const theme = useTheme();
  const styles = useStyles(makeStyles);
  const [open, setOpen] = useState(false);
  /** 思考区的滚动容器；展开与内容变化时都要滚到末尾 */
  const thoughtRef = useRef<ScrollView | null>(null);

  /**
   * 滚到思考正文的末尾。
   *
   * 默认行为应该是「看最新想到哪」而不是「从第一句重读」：
   * 思考是顺序产生的，最后一段才是当前的判断。
   * 展开时 ScrollView 才挂载，onContentSizeChange 会在这时触发一次，
   * 所以不需要额外的 effect。
   */
  const scrollThoughtToEnd = useCallback(() => {
    thoughtRef.current?.scrollToEnd({ animated: false });
  }, []);

  const thoughts = entries.filter(
    (entry): entry is { kind: 'thought'; text: string } =>
      entry.kind === 'thought',
  );
  const tools = entries.filter(
    (entry): entry is { kind: 'tool'; toolCallId: string } =>
      entry.kind === 'tool',
  );

  const label =
    tools.length === 0
      ? '已思考'
      : thoughts.length === 0
      ? `调用了 ${tools.length} 个工具`
      : `已思考并调用 ${tools.length} 个工具`;

  // 详情缺失的工具行必须常驻可见：收起时藏起来会让「工具调用」整条消失，
  // 用户只看到「调用了 N 个工具」却查不到是哪一次。
  const missing = tools.filter(entry => !toolCalls[entry.toolCallId]);

  return (
    <Accordion
      selectionMode="single"
      value={open ? 'process' : undefined}
      onValueChange={(value: string | undefined) =>
        setOpen(value === 'process')
      }
      hideSeparator
      animation={
        motionReduced
          ? 'disable-all'
          : { layout: { value: MESSAGE_LAYOUT_TRANSITION } }
      }
      style={styles.process}
      testID="process-group"
    >
      <Accordion.Item value="process" style={styles.processItem}>
        <View style={styles.processRule}>
          <Accordion.Trigger
            accessibilityRole="button"
            accessibilityState={{ expanded: open }}
            accessibilityLabel={open ? '收起执行过程' : '展开执行过程'}
            testID="process-toggle"
            style={styles.aggRow}
          >
            <Icon name="dot" size={11} color={theme.color.textMuted} />
            <Text numberOfLines={1} style={styles.aggLabel}>
              {label}
            </Text>
            {durationMs !== undefined ? (
              <Text style={styles.aggMeta}>{shortDuration(durationMs)}</Text>
            ) : null}
            <Icon
              name={open ? 'chevron-up' : 'chevron-down'}
              size={10}
              color={theme.color.textFaint}
            />
          </Accordion.Trigger>

          <Accordion.Content className="p-0" style={styles.processBody}>
            {thoughts.length > 0 ? (
              <ScrollView
                ref={thoughtRef}
                testID="process-thoughts"
                style={styles.thoughtScroll}
                // 内层滚动要在 Android 上声明，否则手势被外层列表抢走
                nestedScrollEnabled
                onContentSizeChange={scrollThoughtToEnd}
                showsVerticalScrollIndicator={thoughts.length > 0}
              >
                {thoughts.map((entry, index) => (
                  <Text
                    key={`t-${index}`}
                    style={[styles.thoughtText, index > 0 && styles.thoughtGap]}
                  >
                    {entry.text}
                  </Text>
                ))}
              </ScrollView>
            ) : null}
            {tools.map((entry, index) => {
              const detail = toolCalls[entry.toolCallId];
              // 详情还没到（或已被裁剪）时给一行占位，不能让整条消息消失
              return detail ? (
                <ToolCallCard key={`c-${index}`} detail={detail} />
              ) : (
                <Text key={`c-${index}`} style={styles.placeholder}>
                  {`工具调用 ${entry.toolCallId}`}
                </Text>
              );
            })}
          </Accordion.Content>

          {!open
            ? missing.map(entry => (
                <Text key={`m-${entry.toolCallId}`} style={styles.placeholder}>
                  {`工具调用 ${entry.toolCallId}`}
                </Text>
              ))
            : null}
        </View>
      </Accordion.Item>
    </Accordion>
  );
}

/* ---------------- 非过程 part ---------------- */

/** compaction / file 先渲染成一行灰字，M6 再设计。 */
function PlaceholderLine({ text }: { text: string }): React.JSX.Element {
  const styles = useStyles(makeStyles);
  return <Text style={styles.placeholder}>{text}</Text>;
}

/** 把一条非过程 part 转成界面元素。 */
function renderPart(
  part: MessagePart,
  styles: ReturnType<typeof makeStyles>,
  resolveLink?: (ref: DeviceFileRef) => Promise<string | null>,
  serverUrl?: string,
): React.ReactNode {
  switch (part.type) {
    case 'text':
      return <Markdown text={part.text} serverUrl={serverUrl} />;
    case 'file':
      /*
        远端附件带 fileRef（设备上的路径），本地 uri 是空的。
        交给 AttachmentView：它有 fileRef 就去换链接，是图片就内联显示，
        否则退化成一行文件名。之前这里只画「文件 · 名字」，图片永远看不到。
      */
      return (
        <AttachmentView
          source={{
            name: part.name,
            uri: part.uri || undefined,
            fileRef: part.fileRef,
          }}
          resolveLink={resolveLink}
        />
      );
    case 'compaction':
      return (
        <PlaceholderLine
          text={
            part.tokensSaved === undefined
              ? `上下文已压缩 · ${part.kind}`
              : `上下文已压缩 · ${part.kind} · 省 ${part.tokensSaved} tokens`
          }
        />
      );
    case 'error':
      return <Text style={styles.error}>{part.reason}</Text>;
    default:
      return null;
  }
}

/* ---------------- 名行 ---------------- */

/**
 * 名字左边的头像。
 *
 * 优先用助手角色里上传的图片；没设置或图片加载失败（相册里的原图被删）
 * 就回落到三竖条品牌块，不留一块空白。
 */
function WhoAvatar({ uri }: { uri?: string }): React.JSX.Element {
  const styles = useStyles(makeStyles);
  const [failed, setFailed] = useState(false);

  // 换图后要清失败标记，否则新图会被上一张的失败状态挡住
  useEffect(() => {
    setFailed(false);
  }, [uri]);

  if (uri && !failed) {
    return (
      <Image
        testID="assistant-avatar-image"
        source={{ uri }}
        style={styles.avatar}
        onError={() => setFailed(true)}
      />
    );
  }
  return (
    <View testID="assistant-avatar-brand" style={styles.avatar}>
      <View style={[styles.avatarBar, styles.avatarBarShort]} />
      <View style={[styles.avatarBar, styles.avatarBarTall]} />
      <View style={[styles.avatarBar, styles.avatarBarMid]} />
    </View>
  );
}

/** 助手名行：头像 + 名称 + 时间，对应原型 .who；名称与头像来自助手角色。 */
function WhoRow({
  at,
  role,
}: {
  at: number;
  /** 未设置时显示默认名与品牌块 */
  role?: AssistantRole | null;
}): React.JSX.Element {
  const styles = useStyles(makeStyles);
  const clock = formatClock(at);
  return (
    <View style={styles.who}>
      <WhoAvatar uri={role?.avatarUri} />
      <Text numberOfLines={1} style={styles.whoName}>
        {roleDisplayName(role ?? null)}
      </Text>
      {clock ? <Text style={styles.whoTime}>{clock}</Text> : null}
    </View>
  );
}

/** 本地时间 HH:mm；时间戳不可用时返回空串，不显示占位。 */
function formatClock(at: number): string {
  if (!at || !Number.isFinite(at)) return '';
  const date = new Date(at);
  const hours = String(date.getHours()).padStart(2, '0');
  const minutes = String(date.getMinutes()).padStart(2, '0');
  return `${hours}:${minutes}`;
}

/* ---------------- 底部操作行 ---------------- */

interface ActionRowProps {
  /** 本条消息的正文，复制时写进剪贴板 */
  text: string;
}

/**
 * 消息底部操作。
 *
 * 只保留复制：编辑与重试当时只是「待接入」占位，模型名与 token 用量
 * 也一起撤掉——这三样都在分走正文的注意力，而正文才是要读的东西。
 */
function ActionRow({ text }: ActionRowProps): React.JSX.Element {
  const styles = useStyles(makeStyles);
  const theme = useTheme();
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // 卸载时清计时器，避免测试与热重载留下悬挂句柄
  useEffect(
    () => () => {
      if (timer.current !== null) clearTimeout(timer.current);
    },
    [],
  );

  const copy = useCallback(() => {
    if (!text) {
      showToast('这条回答还没有正文');
      return;
    }
    /*
      Clipboard 已从 RN 核心标记废弃，但仍是三端唯一零依赖的实现；
      鸿蒙端 RNOH 不保证提供它，所以取不到时退回提示「手动选择文本」，
      而不是让整条消息因为一次复制崩掉。
    */
    try {
      if (!Clipboard || typeof Clipboard.setString !== 'function') {
        throw new Error('clipboard_unavailable');
      }
      Clipboard.setString(text);
    } catch {
      showToast('这台设备暂不支持一键复制，可长按选择文本');
      return;
    }
    setCopied(true);
    showToast('已复制');
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = setTimeout(() => setCopied(false), 1600);
  }, [text]);

  return (
    <View style={styles.acts} testID="assistant-actions">
      <HapticPressable
        accessibilityRole="button"
        accessibilityLabel="复制回答"
        testID="assistant-copy"
        onPress={copy}
        hitSlop={6}
        style={({ pressed }) => [styles.act, pressed && styles.pressed]}
      >
        <IconGlyph
          name="copy"
          size={13}
          color={copied ? theme.color.success : theme.color.textMuted}
        />
        <Text style={[styles.actText, copied && styles.actDone]}>
          {copied ? '已复制' : '复制'}
        </Text>
      </HapticPressable>
    </View>
  );
}

/* ---------------- 消息 ---------------- */

export interface AssistantMessageProps {
  serverUrl?: string;
  message: ChatMessage;
  toolCalls: Record<string, ToolCallDetail>;
  /** 是否最后一条助手消息：只有它显示底部操作行 */
  isLast?: boolean;
  /*
    模型短名与 token 用量已不再展示，但调用方仍在传：保留这两个可选字段
    只为不在本次改动里牵动 ChatScreen 的入参，界面不再读取它们。
  */
  modelLabel?: string;
  totalTokens?: number;
  /** 助手角色（昵称 + 头像）；未传则显示默认名与品牌块 */
  role?: AssistantRole | null;
  /** 换取远端附件链接；没有这个通道时附件只显示文件名 */
  resolveLink?: (ref: DeviceFileRef) => Promise<string | null>;
}

/** 助手消息：名行 + 过程折叠块 + 正文，段间留白；最后一条带操作行。 */
export function AssistantMessage({
  serverUrl,
  message,
  toolCalls,
  isLast = false,
  role,
  resolveLink,
}: AssistantMessageProps): React.JSX.Element {
  const styles = useStyles(makeStyles);
  const segments = groupParts(message.parts);

  // 消息级耗时：工具调用本身没有时间字段，只能按整条消息估。
  const startedAt = message.startedAt ?? message.at;
  const endedAt =
    message.endedAt ?? (message.streaming ? undefined : message.at);
  const durationMs =
    startedAt && endedAt && endedAt > startedAt
      ? endedAt - startedAt
      : undefined;

  // 复制取全部正文 part，过程与工具输出不写入剪贴板
  const plainText = message.parts
    .map(part => (part.type === 'text' ? part.text : ''))
    .filter(Boolean)
    .join('\n\n');

  return (
    <View style={styles.container} testID={`assistant-message-${message.id}`}>
      <WhoRow at={message.at} role={role} />

      {segments.map(segment => (
        <MessageFlow
          key={segment.key}
          style={styles.segment}
          testID={`assistant-segment-${message.id}-${segment.key}`}
        >
          {segment.kind === 'process' ? (
            <ProcessBlock
              entries={segment.entries}
              toolCalls={toolCalls}
              durationMs={durationMs}
            />
          ) : (
            renderPart(segment.part, styles, resolveLink, serverUrl)
          )}
        </MessageFlow>
      ))}

      {message.streaming ? (
        <MessageFlow>
          <ActivityText text={plainText ? '正在生成回复…' : '正在思考…'} />
        </MessageFlow>
      ) : null}

      {isLast ? (
        <MessageFlow>
          <ActionRow text={plainText} />
        </MessageFlow>
      ) : null}
    </View>
  );
}

const makeStyles = (theme: Theme) =>
  StyleSheet.create({
    /*
      左右留白由列表的 contentContainerStyle 统一给（ChatScreen 的 listContent）。
      这里再留一层会和用户气泡的缩进口径不一致。
    */
    container: {
      alignSelf: 'stretch',
      marginBottom: theme.space.gap,
    },

    /* 名行 */
    who: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: theme.space.sm - 1,
      marginBottom: theme.space.sm - theme.space.xxs,
    },
    avatar: {
      width: 20,
      height: 20,
      borderRadius: 6,
      backgroundColor: theme.color.bgPressed,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 1.5,
    },
    avatarBar: {
      width: 2.5,
      borderRadius: 1.5,
      backgroundColor: theme.color.textSecondary,
    },
    avatarBarShort: { height: 6 },
    avatarBarTall: { height: 11 },
    avatarBarMid: { height: 8 },
    whoName: {
      flexShrink: 1,
      ...theme.typography.caption,
      color: theme.color.textSecondary,
    },
    whoTime: {
      ...theme.typography.caption,
      color: theme.color.textFaint,
    },

    /* 过程折叠块：左侧一条细竖线，与原型 .pv 一致 */
    process: { marginBottom: theme.space.sm, backgroundColor: 'transparent' },
    processItem: { backgroundColor: 'transparent', padding: 0, borderWidth: 0 },
    processRule: {
      borderLeftWidth: 0,
      borderLeftColor: theme.color.border,
      marginLeft: 2,
      paddingLeft: 0,
    },
    aggRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: theme.space.sm - 1,
      paddingVertical: theme.space.xs + 1,
      minHeight: 40,
    },
    aggLabel: {
      flexShrink: 1,
      ...theme.typography.description,
      color: theme.color.textMuted,
    },
    aggMeta: {
      marginLeft: 'auto',
      ...theme.typography.caption,
      color: theme.color.textFaint,
    },
    processBody: {
      paddingTop: theme.space.xs + 2,
      paddingBottom: theme.space.xxs,
      gap: theme.space.sm,
    },
    /*
      最多 6 行高，超出后内部滚动。
      不加 contentContainer 的纵向 padding：那会让「6 行」实际只显示 5 行多一点。
    */
    thoughtScroll: {
      maxHeight: thoughtLineHeight(theme) * THOUGHT_MAX_LINES,
    },
    thoughtText: {
      ...theme.typography.description,
      color: theme.color.textMuted,
    },
    /** 多段思考之间的间隔（摊在行高里，不额外占可见行数） */
    thoughtGap: { marginTop: theme.space.sm },

    /* 段 */
    segment: { marginBottom: theme.space.xs },
    placeholder: {
      ...theme.typography.description,
      color: theme.color.textMuted,
      paddingVertical: theme.space.xs,
    },
    error: {
      ...theme.typography.body,
      color: theme.color.danger,
    },
    streaming: {
      ...theme.typography.body,
      color: theme.color.textMuted,
    },
    pressed: { opacity: 0.7 },

    /* 操作行 */
    /*
      只留一个复制按钮：不再有顶部分割线、编辑 / 重试、模型名。
      这三个都在抢正文的注意力，而且编辑与重试当时只是占位提示（点了只弹「待接入」）。
    */
    acts: {
      flexDirection: 'row',
      alignItems: 'center',
      marginTop: theme.space.sm,
    },
    act: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: theme.space.xs + 1,
      height: 28,
      // 左对齐到正文边缘，去掉内距避免图标比正文往右缩进
      paddingRight: theme.space.sm,
      borderRadius: 8,
    },
    actText: {
      ...theme.typography.caption,
      color: theme.color.textMuted,
    },
    actDone: { color: theme.color.success },
  });

export default AssistantMessage;
