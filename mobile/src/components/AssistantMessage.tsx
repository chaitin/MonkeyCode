/**
 * [INPUT]: 依赖 Markdown 渲染、ToolCallCard、src/lib/clipboard 的 copyText / showToast 与 theme token。
 * [OUTPUT]: 助手消息：正文始终按源顺序保留在主层，工具可折叠；首个工具、完成和错误不重挂已有正文；隐藏 thought，无可展示内容不生成空壳，无正文不显示复制；名行只留头像与名称，轮次结束后操作行右侧显示「结束于 X · 用时 Y」。
 * [POS]: 聊天页助手侧的唯一渲染点；按 part 类型分派，未知类型已在归一阶段丢弃。
 * [PROTOCOL]: 稳定分段见 docs/UI-COMPOSITION.md「对话轮次与执行过程」，不推断 commentary / final。
 */

import React, { memo, useCallback, useEffect, useRef, useState } from 'react';
import { Image, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Accordion } from 'heroui-native/accordion';
import { MessageFlow } from '../ui/message-motion';
import type { FileTarget } from '../api/file-target';
import { processGroupId, useProcessGroup } from '../ui/process-disclosure';
import { HapticPressable } from '../ui/HapticPressable';

import { type Theme } from '../ui/theme';
import { useStyles, useTheme } from '../ui/ThemeProvider';
import { Icon } from '../ui/Icon';
import { showToast } from '../ui/toast';
import { copyText } from '../lib/clipboard';
import { roleDisplayName, type AssistantRole } from '../store/role';
import type {
  ChatMessage,
  DeviceFileRef,
  MessagePart,
  ToolCallDetail,
} from '../types';
import { AttachmentView } from './AttachmentView';
import { DeliveryCards } from './DeliveryCards';
import type { SessionDeliverable } from '@monkeyai/protocol';
import { ErrorNotice } from './ErrorNotice';
import { Markdown } from './markdown/Render';
import ToolCallCard from './ToolCallCard';
import { sameToolActivity, toolBatchLabel } from '../lib/tool-presentation';
import { finishedClock } from '../lib/time';
import { formatActivityDuration } from '../lib/reply-activity';
import { t } from '../i18n';

/* ---------------- 稳定分段：正文 + 连续工具调用 ---------------- */

/** 聚合块里的一条：中途正文或工具调用；thought 不进入展示分段。 */
export type ProcessEntry =
  | { kind: 'message'; text: string }
  | { kind: 'tool'; toolCallId: string };

/** 一条消息切成若干段：聚合块（过程）或单独渲染的 part（正文等）。 */
export type AssistantSegment =
  | { kind: 'process'; key: string; entries: ProcessEntry[] }
  | { kind: 'part'; key: string; part: MessagePart };

/**
 * 把 parts 切成段。
 *
 * thought 与压缩记录始终隐藏。每段正文、文件和错误按源位置单独显示；
 * 仅相邻工具聚合为过程。后续追加不会重新分类或搬移已显示正文。
 *
 * key 用「这一组的起始下标」，不能用 parts.length 或切断处：
 * 流式追加时长度每来一个 part 就变一次，尾部过程组的 key 跟着变，
 * React 会把它当成新组件卸载重建——用户展开的「执行过程」就被收起了（T24）。
 */
const segmentCache = new WeakMap<readonly MessagePart[], AssistantSegment[]>();

export function groupParts(parts: readonly MessagePart[]): AssistantSegment[] {
  const cached = segmentCache.get(parts);
  if (cached) return cached;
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
    // XXX: thought 仅保留在原始消息中；运行中、收起和展开后都不显示思考内容。
    if (part.type === 'thought' || part.type === 'compaction') return;
    // 空白分片不单独生成一个没有内容的「执行过程」。
    if (part.type === 'text' && !part.text.trim()) {
      return;
    }
    if (part.type === 'tool_call') {
      if (!current) {
        current = [];
        startIndex = index;
      }
      current.push({ kind: 'tool', toolCallId: part.toolCallId });
      return;
    }
    flush();
    segments.push({ kind: 'part', key: `part-${index}`, part });
  });
  flush();

  segmentCache.set(parts, segments);
  return segments;
}

export { shortToolDuration as shortDuration } from '../lib/tool-presentation';

type ToolEntry = Extract<ProcessEntry, { kind: 'tool' }>;
export type ProcessContent =
  | { kind: 'message'; key: string; text: string }
  | { kind: 'tools'; key: string; entries: ToolEntry[] };

/** Only adjacent calls share a card. Prose stays between cards in the outer process. */
export function splitProcessEntries(entries: ProcessEntry[]): ProcessContent[] {
  const blocks: ProcessContent[] = [];
  entries.forEach((entry, index) => {
    if (entry.kind === 'message') {
      blocks.push({ ...entry, key: `message-${index}` });
      return;
    }
    const last = blocks.at(-1);
    if (last?.kind === 'tools') last.entries.push(entry);
    else
      blocks.push({
        kind: 'tools',
        key: `tools-${entry.toolCallId}`,
        entries: [entry],
      });
  });
  return blocks;
}

type ProcessRow =
  | { kind: 'message'; key: string; text: string }
  | {
      kind: 'tools';
      key: string;
      calls: ToolCallDetail[];
      /** 两个以上的内层调用：挂在发起它的 ExecuteCode 行下，缩进展示 */
      children?: ToolCallDetail[];
      /**
       * 自己的父调用不在这块里（翻页切开、或父调用不是 ExecuteCode）：
       * 只缩进一档表示层级，不补一个父行。
       */
      nested?: boolean;
    }
  | { kind: 'missing'; key: string; toolCallId: string };

/** 代码模式的执行外壳：它的内层调用要收进这一行，不再平铺。 */
function isProgramCall(call: ToolCallDetail): boolean {
  return call.name === 'ExecuteCode' || call.name === 'execute_code';
}

/**
 * Merge adjacent activity only; prose, missing details and status changes remain boundaries.
 *
 * 内层调用（parentToolCallId 指向本块里已有的 ExecuteCode）不单独成行，
 * 而是挂到父行下。桌面端同样先过滤掉这些 part，再按父调用取 children。
 */
export function groupProcessEntries(
  entries: ProcessEntry[],
  toolCalls: Record<string, ToolCallDetail>,
): ProcessRow[] {
  const rows: ProcessRow[] = [];
  const present = new Set<string>();
  for (const entry of entries) {
    if (entry.kind === 'tool' && toolCalls[entry.toolCallId])
      present.add(entry.toolCallId);
  }
  /** 父调用是同块里的 ExecuteCode：这一条要收进父行，不占顶层 */
  const attached = new Set<string>();
  /** 有父调用、但父调用不在本块的代码模式调用：只缩进，不补父行 */
  const orphanNested = new Set<string>();
  for (const entry of entries) {
    if (entry.kind !== 'tool') continue;
    const detail = toolCalls[entry.toolCallId];
    const parent = detail?.parentToolCallId;
    if (!detail || !parent || parent === detail.id) continue;
    const owner = toolCalls[parent];
    if (owner && present.has(parent) && isProgramCall(owner)) {
      attached.add(detail.id);
      continue;
    }
    // 父调用不是 ExecuteCode，或父调用在本块里找不到：保留缩进，不补父行
    orphanNested.add(detail.id);
  }
  const childrenOf = (id: string): ToolCallDetail[] => {
    const children: ToolCallDetail[] = [];
    for (const entry of entries) {
      if (entry.kind !== 'tool') continue;
      const child = toolCalls[entry.toolCallId];
      if (child && child.parentToolCallId === id && attached.has(child.id))
        children.push(child);
    }
    return children;
  };

  entries.forEach((entry, index) => {
    if (entry.kind === 'message') {
      rows.push({ ...entry, key: `entry-${index}` });
      return;
    }
    const detail = toolCalls[entry.toolCallId];
    if (!detail) {
      rows.push({
        kind: 'missing',
        key: entry.toolCallId,
        toolCallId: entry.toolCallId,
      });
      return;
    }
    // 内层调用由父行带出，不占顶层行
    if (attached.has(detail.id)) return;
    const children = isProgramCall(detail) ? childrenOf(detail.id) : [];
    /*
      只有一个内层调用时不铺「批量执行 + 一行子项」两级：
      直接把这次调用显示成一行，标题和展开详情都取自它。
      桌面端同样把 singleChild 提上来（ToolStep 里只保留它的详情）。
    */
    if (children.length === 1) {
      rows.push({ kind: 'tools', key: detail.id, calls: [children[0]] });
      return;
    }
    const orphan = orphanNested.has(detail.id);
    const last = rows[rows.length - 1];
    /*
      有内层调用的行必须独占：合并会把两组父子关系挤进同一行，
      子行也没有确定的归属。缩进行同理，不跟相邻行合并。
    */
    if (
      children.length === 0 &&
      !orphan &&
      last?.kind === 'tools' &&
      !last.children?.length &&
      !last.nested &&
      sameToolActivity(last.calls[0], detail)
    )
      last.calls.push(detail);
    else
      rows.push({
        kind: 'tools',
        key: detail.id,
        calls: [detail],
        ...(children.length ? { children } : {}),
        ...(orphan ? { nested: true } : {}),
      });
  });
  return rows;
}

/* ---------------- 过程折叠块 ---------------- */

interface ProcessBlockProps {
  groupId: string;
  entries: ProcessEntry[];
  toolCalls: Record<string, ToolCallDetail>;
  collapseIntermediate: boolean;
  serverUrl?: string;
  latestBatch?: string;
  /** 外层过程正在执行且不可收起：最新那张工具卡片同步不给收起入口（T31） */
  locked?: boolean;
}

/** The outer process has natural height. Only its nested tool cards are bounded. */
function ProcessBlock({
  groupId,
  entries,
  toolCalls,
  collapseIntermediate,
  serverUrl,
  latestBatch,
  locked = false,
}: ProcessBlockProps): React.JSX.Element {
  const styles = useStyles(makeStyles);
  const blocks = splitProcessEntries(entries);
  return (
    <Accordion.Content
      className="p-0"
      testID="process-body"
      style={styles.processBody}
    >
      {blocks.map(block => (
        <MessageFlow key={block.key} style={styles.processEntry}>
          {block.kind === 'message' ? (
            <Markdown text={block.text} serverUrl={serverUrl} />
          ) : (
            <ToolBatchCard
              groupId={processGroupId(groupId, block.key)}
              entries={block.entries}
              toolCalls={toolCalls}
              collapseIntermediate={collapseIntermediate}
              latest={block.key === latestBatch}
              locked={locked}
            />
          )}
        </MessageFlow>
      ))}
    </Accordion.Content>
  );
}

/** 执行过程里的一步：竖向虚线与上一行相连，内层调用缩进一档。 */
function ToolStep({
  children,
  nested = false,
  last = false,
}: {
  children: React.ReactNode;
  nested?: boolean;
  last?: boolean;
}): React.JSX.Element {
  const styles = useStyles(makeStyles);
  return (
    <View
      testID={nested ? 'tool-step-nested' : 'tool-step'}
      style={[styles.step, nested && styles.stepNested]}
    >
      {last ? null : <StepRail />}
      {children}
    </View>
  );
}

/**
 * 图标列中心的竖向虚线。
 *
 * 按实测高度铺 2pt 短线、间隔 4pt，不用 borderStyle: 'dashed'——Android 上
 * 虚线边框在不等宽或圆角下会退化成实线，干脆不画。最后一步不画线，
 * 所以线只出现在节点之间，首尾都不冒头。
 */
function StepRail(): React.JSX.Element {
  const styles = useStyles(makeStyles);
  const [height, setHeight] = useState(0);
  return (
    <View
      pointerEvents="none"
      style={styles.rail}
      onLayout={event => setHeight(event.nativeEvent.layout.height)}
    >
      {Array.from({ length: Math.floor(height / 6) }, (_, index) => (
        <View key={index} style={styles.railDash} />
      ))}
    </View>
  );
}

/** A single contiguous batch: at most six tool rows, following its newest calls. */
function ToolBatchCard({
  groupId,
  entries,
  toolCalls,
  collapseIntermediate,
  latest,
  locked = false,
}: Omit<ProcessBlockProps, 'entries' | 'serverUrl'> & {
  entries: ToolEntry[];
  latest: boolean;
  locked?: boolean;
}): React.JSX.Element {
  const theme = useTheme();
  const styles = useStyles(makeStyles);
  const { open, setOpen, controlled } = useProcessGroup(groupId, latest);
  /*
    本轮还没执行完的最新卡片：展开后不给收起入口（T31）。
    只锁「已展开」这一态：收起时仍要能点开看进度，
    展开后用户在中途折起来就只能看「执行了 N 次操作」这行字，
    正在跑的东西反而不见了；等这一轮结束，收起入口自己回来。
  */
  const live = latest && locked && open;
  useEffect(() => {
    if (controlled || latest) return;
    const timer = setTimeout(() => setOpen(false), 3000);
    return () => clearTimeout(timer);
  }, [controlled, latest, setOpen]);
  const tools = entries;

  const label = tools.length
    ? t('chat.toolOperations', { count: tools.length })
    : t('chat.process');
  const rows = groupProcessEntries(entries, toolCalls);
  const rowHeight =
    theme.typography.description.lineHeight + theme.space.xs * 2;
  const maxHeight = rowHeight * 6;
  const [bodyHeight, setBodyHeight] = useState<number | undefined>(undefined);
  const scroll = useRef<ScrollView>(null);
  const frame = useRef<number | null>(null);
  const following = useRef(true);
  const followLatest = useCallback(() => {
    if (!open || !following.current) return;
    if (frame.current !== null) cancelAnimationFrame(frame.current);
    frame.current = requestAnimationFrame(() => {
      frame.current = null;
      scroll.current?.scrollToEnd({ animated: false });
    });
  }, [open]);
  const lastToolId = tools.at(-1)?.toolCallId;
  useEffect(() => {
    following.current = true;
    followLatest();
  }, [open, followLatest]);
  useEffect(() => {
    followLatest();
  }, [tools.length, lastToolId, followLatest]);
  useEffect(
    () => () => {
      if (frame.current !== null) cancelAnimationFrame(frame.current);
    },
    [],
  );

  return (
    <Accordion
      selectionMode="single"
      value={open ? 'tools' : undefined}
      onValueChange={(value: string | undefined) => setOpen(value === 'tools')}
      hideSeparator
      animation="disable-all"
      style={styles.toolBatch}
      testID="tool-batch"
    >
      <Accordion.Item value="tools" style={styles.processItem}>
        <View>
          <Accordion.Trigger
            accessibilityRole="button"
            accessibilityState={{ expanded: open, disabled: live }}
            accessibilityLabel={
              live
                ? t('chat.processRunning')
                : open
                ? t('chat.collapseToolCalls')
                : t('chat.expandToolCalls')
            }
            isDisabled={live}
            testID="tool-batch-toggle"
            style={styles.aggRow}
          >
            <Icon name="layers" size={14} color={theme.color.textMuted} />
            <Text numberOfLines={1} style={styles.aggLabel}>
              {label}
            </Text>
            {/* 进行中不给「收起」箭头：这一轮结束前没有可收起的东西 */}
            {live ? null : (
              <Icon
                name={open ? 'chevron-up' : 'chevron-down'}
                size={10}
                color={theme.color.textFaint}
              />
            )}
          </Accordion.Trigger>

          <Accordion.Content className="p-0" style={styles.toolBatchBody}>
            <ScrollView
              ref={scroll}
              testID="process-scroll"
              nestedScrollEnabled
              keyboardShouldPersistTaps="handled"
              style={[
                styles.processScroll,
                {
                  height: Math.min(
                    bodyHeight ?? rows.length * rowHeight,
                    maxHeight,
                  ),
                },
              ]}
              onTouchStart={() => {
                following.current = false;
              }}
              onScrollBeginDrag={() => {
                following.current = false;
              }}
              onContentSizeChange={(_width, height) => {
                setBodyHeight(height);
                followLatest();
              }}
            >
              {rows.map((entry, index) => {
                if (entry.kind === 'message') return null;
                if (entry.kind === 'missing') {
                  return (
                    <ToolStep key={entry.key} last={index === rows.length - 1}>
                      <Text style={styles.placeholder} numberOfLines={1}>
                        {t('chat.toolCallId', { id: entry.toolCallId })}
                      </Text>
                    </ToolStep>
                  );
                }
                const children = entry.children ?? [];
                return (
                  <ToolStep
                    key={entry.key}
                    nested={entry.nested}
                    // 带内层调用时连线要穿过子行，只有最后一个叶子步骤才不画
                    last={index === rows.length - 1 && children.length === 0}
                  >
                    <ToolCallCard
                      detail={entry.calls[0]}
                      groupedCalls={entry.calls}
                      isLive={!collapseIntermediate}
                      labelOverride={
                        children.length
                          ? toolBatchLabel(entry.calls[0])
                          : undefined
                      }
                    />
                    {children.map((child, childIndex) => (
                      <ToolStep
                        key={child.id}
                        nested
                        last={childIndex === children.length - 1}
                      >
                        <ToolCallCard
                          detail={child}
                          isLive={!collapseIntermediate}
                        />
                      </ToolStep>
                    ))}
                  </ToolStep>
                );
              })}
            </ScrollView>
          </Accordion.Content>
        </View>
      </Accordion.Item>
    </Accordion>
  );
}

/* ---------------- 非过程 part ---------------- */

/** 把一条非过程 part 转成界面元素。 */
function renderPart(
  part: MessagePart,
  styles: ReturnType<typeof makeStyles>,
  resolveLink?: (ref: DeviceFileRef) => Promise<FileTarget | null>,
  serverUrl?: string,
  streaming = false,
): React.ReactNode {
  switch (part.type) {
    case 'text':
      return (
        <Markdown
          text={part.text}
          serverUrl={serverUrl}
          streaming={streaming}
        />
      );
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
      return null;
    case 'error':
      // 原始码在这里翻成一句人话；引擎原文留在「详情」里，报障时能复制
      return <ErrorNotice reason={part.reason} rawError={part.rawError} />;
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

/**
 * 助手名行：头像 + 名称，对应原型 .who；名称与头像来自助手角色。
 *
 * 不在这里放时间：结束时刻和用时都归操作行右侧的「结束于 X · 用时 Y」，
 * 一行只留一个时间口径，也避免同一个时刻在上下两处各写一遍。
 */
function WhoRow({
  role,
  processControl,
}: {
  /** 未设置时显示默认名与品牌块 */
  role?: AssistantRole | null;
  processControl?: React.ReactNode;
}): React.JSX.Element {
  const styles = useStyles(makeStyles);
  return (
    <View style={styles.who} testID="assistant-header">
      <WhoAvatar uri={role?.avatarUri} />
      <Text numberOfLines={1} style={styles.whoName}>
        {roleDisplayName(role ?? null)}
      </Text>
      {processControl ? (
        <View style={styles.processControl}>{processControl}</View>
      ) : null}
    </View>
  );
}

/* ---------------- 底部操作行 ---------------- */

interface ActionRowProps {
  /** 本条消息的正文，复制时写进剪贴板 */
  text: string;
  /** runtime 记录的结束时刻；旧记录没有就不显示右侧元信息 */
  endedAt?: number;
  /** runtime 记录的回复用时；起止缺一端时不传 */
  durationMs?: number;
}

/**
 * 消息底部操作。
 *
 * 左侧只保留复制，右侧是「结束于 X · 用时 Y」：编辑与重试当时只是「待接入」占位，
 * 模型名与 token 用量也一起撤掉——它们都在分走正文的注意力，而正文才是要读的东西。
 */
function ActionRow({
  text,
  endedAt,
  durationMs,
}: ActionRowProps): React.JSX.Element {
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
      showToast(t('chat.noBody'));
      return;
    }
    /*
      走 src/lib/clipboard 的统一入口而不是 RN 的 Clipboard：
      RNOH 没有实现 Clipboard TurboModule，直接调它不报错也不生效，
      界面还会弹「已复制」——用户粘贴出来是空的。
      统一入口在鸿蒙上走原生 MonkeyClipboard，真的失败会抛错。
    */
    try {
      copyText(text);
    } catch {
      showToast(t('common.copyUnsupported'));
      return;
    }
    setCopied(true);
    showToast(t('common.copied'));
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = setTimeout(() => setCopied(false), 1600);
  }, [text]);

  const ended = endedAt === undefined ? '' : finishedClock(endedAt);
  const meta = ended
    ? durationMs === undefined
      ? t('c6.endedAt', { time: ended })
      : t('c6.endedAtUsed', {
          time: ended,
          duration: formatActivityDuration(durationMs),
        })
    : '';

  return (
    <View style={styles.acts} testID="assistant-actions">
      <HapticPressable
        accessibilityRole="button"
        accessibilityLabel={t('chat.copyOriginal')}
        accessibilityHint={t('chat.copyOriginalHint')}
        accessibilityState={{ disabled: !text.trim() }}
        disabled={!text.trim()}
        testID="assistant-copy"
        onPress={copy}
        hitSlop={6}
        style={({ pressed }) => [styles.act, pressed && styles.pressed]}
      >
        <Icon
          name="copy"
          size={13}
          color={copied ? theme.color.success : theme.color.textMuted}
        />
        <Text style={[styles.actText, copied && styles.actDone]}>
          {copied ? t('common.copied') : t('chat.copyOriginal')}
        </Text>
      </HapticPressable>
      {meta ? (
        <Text
          testID="assistant-meta"
          numberOfLines={1}
          style={styles.actMeta}
        >
          {meta}
        </Text>
      ) : null}
    </View>
  );
}

/* ---------------- 消息 ---------------- */

export interface AssistantMessageProps {
  deliveredItems?: SessionDeliverable[];
  onOpenDeliveredFile?: (path: string) => void;
  readToolDetail?: (id: string, signal: AbortSignal) => Promise<{input?: unknown; output?: string}>;
  serverUrl?: string;
  message: ChatMessage;
  toolCalls: Record<string, ToolCallDetail>;
  /** @deprecated 已结束轮次的每条响应均可复制；保留旧调用方的参数兼容。 */
  isLast?: boolean;
  /** 已结束或被后续输入接替的轮次：中途正文与工具调用默认收起。 */
  collapseIntermediate?: boolean;
  /** All responses after the current user message wait for the turn to finish before showing copy. */
  turnRunning?: boolean;
  /**
   * 本条响应的执行过程是本轮最新、且还没执行完：展开后不给收起入口（T31）。
   * 不传时按 turnRunning 推断，保持旧调用方的行为。
   */
  lockProcess?: boolean;
  /*
    模型短名与 token 用量已不再展示，但调用方仍在传：保留这两个可选字段
    只为不在本次改动里牵动 ChatScreen 的入参，界面不再读取它们。
  */
  modelLabel?: string;
  totalTokens?: number;
  /** 助手角色（昵称 + 头像）；未传则显示默认名与品牌块 */
  role?: AssistantRole | null;
  /** 换取远端附件链接；没有这个通道时附件只显示文件名 */
  resolveLink?: (ref: DeviceFileRef) => Promise<FileTarget | null>;
}

/** 助手消息：名行、过程与正文；当前 turn 结束后提供本条响应的复制原文操作。 */
function AssistantMessageContent({
  deliveredItems,
  onOpenDeliveredFile,
  readToolDetail,
  serverUrl,
  message,
  toolCalls,
  collapseIntermediate = false,
  turnRunning = Boolean(
    message.streaming && !message.endedAt && !collapseIntermediate,
  ),
  lockProcess,
  role,
  resolveLink,
}: AssistantMessageProps): React.JSX.Element | null {
  const styles = useStyles(makeStyles);
  const theme = useTheme();
  const segments = groupParts(message.parts);
  const processId = processGroupId(message.id, 'process');
  const { open, setOpen, controlled } = useProcessGroup(processId);
  const [requested, setRequested] = useState(false);
  const [localDetails, setLocalDetails] = useState<Record<string, Partial<ToolCallDetail>>>({});
  const detailIds = JSON.stringify([...new Set(message.parts.flatMap(p =>
    p.type === 'tool_call' && (collapseIntermediate || toolCalls[p.toolCallId]?.deferredDetail) ? [p.toolCallId] : []))]);
  useEffect(() => {
    if (!open) setRequested(false);
    if (!open || !requested || !readToolDetail) return;
    const controller = new AbortController();
    void (async () => {
      for (const id of JSON.parse(detailIds) as string[]) {
        if (controller.signal.aborted) break;
        try {
          const result = await readToolDetail(id, controller.signal);
          if (!controller.signal.aborted) setLocalDetails(old => ({ ...old, [id]: result }));
        } catch {
          if (!controller.signal.aborted) showToast('工具详情读取失败，可收起后重试');
          break;
        }
      }
    })();
    return () => { controller.abort(); setLocalDetails({}); };
  }, [open, requested, readToolDetail, detailIds]);
  const visibleTools = Object.keys(localDetails).length ? { ...toolCalls } : toolCalls;
  for (const [id, fields] of Object.entries(localDetails)) {
    visibleTools[id] = { ...toolCalls[id], ...fields };
  }
  /**
   * 最新执行过程还在跑且已展开：不再提供「收起执行过程」（T31）。
   * 只藏收起，不藏展开：收起状态下仍要能点开看进度，
   * 也不主动折叠——把正在进行的过程藏起来对用户没有好处。
   */
  const running = lockProcess ?? turnRunning;
  const locked = running && open;
  useEffect(() => {
    if (!controlled && collapseIntermediate) setOpen(false);
  }, [collapseIntermediate, controlled, setOpen]);
  const processBlocks = segments.flatMap(segment =>
    segment.kind === 'process' ? splitProcessEntries(segment.entries) : [],
  );
  const hasProcess = processBlocks.length > 0;
  const latestBatch = processBlocks.reduce<string | undefined>(
    (key, block) => (block.kind === 'tools' ? block.key : key),
    undefined,
  );

  /*
    没有任何可展示的内容（空 parts、只有 thought / compaction、空白正文）时，
    不生成名行、空白行或复制动作。
    移动端隐藏 thought，若这里只拦 compaction，历史里那种「turn 已建立但只写了
    思考或什么都没写」的 assistant 记录就会留下一个空的 MonkeyAI 块。
  */
  const showDeliveries = !turnRunning && !!message.endedAt && !!deliveredItems?.length;
  if (segments.length === 0 && !showDeliveries) return null;

  // 复制保留全部正文，不包含思考和工具输出。
  const plainText = message.parts
    .map(part => (part.type === 'text' ? part.text : ''))
    .filter(Boolean)
    .join('\n\n');

  /*
    结束时刻与用时都只取 runtime 落盘的值。本机时钟与服务端可能不同步，
    用 Date.now() 补算会随每次渲染漂移；旧记录没有 endedAt 就不显示右侧元信息，
    不拿消息的 at 冒充「结束于」，也不把首条记录的 at 当成结束时间。
  */
  const endedAt =
    typeof message.endedAt === 'number' && message.endedAt > 0
      ? message.endedAt
      : undefined;
  const durationMs =
    endedAt !== undefined && typeof message.startedAt === 'number'
      ? Math.max(0, endedAt - message.startedAt)
      : undefined;

  const transcript = (
    <>
      <WhoRow
        role={role}
        processControl={
          hasProcess ? (
            <Accordion.Trigger
              testID="process-toggle"
              accessibilityRole="button"
              accessibilityState={{ expanded: open, disabled: locked }}
              accessibilityLabel={
                locked
                  ? t('chat.processRunning')
                  : open
                  ? t('chat.collapseProcess')
                  : t('chat.expandProcess')
              }
              isDisabled={locked}
              hitSlop={10}
              style={styles.processToggle}
            >
              <Text style={styles.processToggleText}>{t('c6.process')}</Text>
              {locked ? null : (
                <Icon
                  name={open ? 'chevron-up' : 'chevron-down'}
                  size={10}
                  color={theme.color.textFaint}
                />
              )}
            </Accordion.Trigger>
          ) : undefined
        }
      />
      {segments.map(segment => (
        <MessageFlow
          key={segment.key}
          style={
            segment.kind === 'process'
              ? [styles.segment, styles.processClip]
              : styles.segment
          }
          testID={`assistant-segment-${message.id}-${segment.key}`}
        >
          {segment.kind === 'process' ? (
            <ProcessBlock
              groupId={processId}
              entries={segment.entries}
              toolCalls={visibleTools}
              collapseIntermediate={collapseIntermediate}
              serverUrl={serverUrl}
              latestBatch={latestBatch}
              locked={locked}
            />
          ) : (
            renderPart(
              segment.part,
              styles,
              resolveLink,
              serverUrl,
              turnRunning &&
                Boolean(message.streaming) &&
                segment.part === message.parts.at(-1),
            )
          )}
        </MessageFlow>
      ))}
    </>
  );

  return (
    <View style={styles.container} testID={`assistant-message-${message.id}`}>
      {/* 容器不随首个工具到来切换，已有正文保持同一父链。纯文字时不显示过程入口。 */}
      <Accordion
        selectionMode="single"
        value={open ? 'process' : undefined}
        onValueChange={(value: string | undefined) => {
          setRequested(value === 'process');
          setOpen(value === 'process');
        }}
        hideSeparator
        animation="disable-all"
        style={styles.process}
        testID={hasProcess ? 'process-group' : undefined}
      >
        <Accordion.Item value="process" style={styles.processItem}>
          {transcript}
        </Accordion.Item>
      </Accordion>

      {showDeliveries && <DeliveryCards items={deliveredItems!} onOpenFile={onOpenDeliveredFile} />}

      {!turnRunning && plainText.trim() ? (
        <MessageFlow>
          <ActionRow
            text={plainText}
            endedAt={endedAt}
            durationMs={durationMs}
          />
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

    process: {
      backgroundColor: 'transparent',
    },
    processControl: { marginLeft: 'auto', flexShrink: 0 },
    processToggle: {
      flexGrow: 0,
      flexShrink: 0,
      minHeight: 24,
      paddingHorizontal: 0,
      paddingVertical: 0,
      gap: theme.space.xs,
      flexDirection: 'row',
      alignItems: 'center',
    },
    processToggleText: {
      ...theme.typography.caption,
      color: theme.color.textMuted,
    },
    toolBatch: {
      paddingHorizontal: theme.space.gap,
      backgroundColor: theme.color.processCardBg,
      borderRadius: theme.radius.card,
      overflow: 'hidden',
    },
    processItem: { backgroundColor: 'transparent', padding: 0, borderWidth: 0 },
    aggRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: theme.space.sm - 1,
      paddingVertical: theme.space.xs + 1,
      paddingHorizontal: 0,
      minHeight: 44,
    },
    aggLabel: {
      flex: 1,
      textAlign: 'left',
      ...theme.typography.description,
      color: theme.color.textMuted,
    },
    processBody: {
      paddingTop: theme.space.xs,
    },
    processEntry: { marginBottom: theme.space.sm },
    toolBatchBody: {
      paddingBottom: theme.space.sm,
    },
    processScroll: { flexGrow: 0 },
    /* 执行步骤：节点之间一条虚线，内层调用缩进一档 */
    step: { position: 'relative' },
    stepNested: { marginLeft: theme.space.md },
    rail: {
      position: 'absolute',
      left: 6,
      top: theme.space.xs + theme.typography.description.lineHeight / 2,
      bottom: 0,
      width: 1,
    },
    railDash: {
      width: 1,
      height: 2,
      marginBottom: 4,
      backgroundColor: theme.color.textFaint,
      opacity: 0.7,
    },
    /* 段 */
    segment: { marginBottom: theme.space.xs },
    // Layout transitions animate this existing zero-height host. Clip the newly
    // mounted content to its in-between height so expansion cannot appear instant.
    processClip: { overflow: 'hidden' },
    placeholder: {
      ...theme.typography.description,
      color: theme.color.textMuted,
      paddingVertical: theme.space.xs,
    },
    error: {
      ...theme.typography.messageBody,
      color: theme.color.danger,
    },
    streaming: {
      ...theme.typography.messageBody,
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
      minHeight: 32,
      // 左对齐到正文边缘，去掉内距避免图标比正文往右缩进
      paddingRight: theme.space.sm,
      borderRadius: 8,
    },
    actText: {
      ...theme.typography.caption,
      color: theme.color.textMuted,
    },
    actDone: { color: theme.color.success },
    actMeta: {
      ...theme.typography.caption,
      color: theme.color.textFaint,
      // 右对齐到正文右缘：复制在左，元信息独占右侧剩余的整段空间
      marginLeft: 'auto',
      paddingLeft: theme.space.sm,
      flexShrink: 1,
      textAlign: 'right',
    },
  });

/**
 * 一条定稿的助手消息，正文不变就不该重算。
 *
 * 为什么必须 memo：聊天页一次 emit 会重建整棵消息树，而内容层内部要把
 * parts 切段、解析 markdown、排代码高亮。不 memo 的话，流式输出期间每来
 * 一个 chunk，所有历史消息都要陪跑一遍；切换会话时列表整体重建，
 * 代价更集中（真机实测单次 91~185ms JS 线程）。
 *
 * message 使用稳定展示快照；工具只比较本条消息引用的调用，忽略其他响应的更新。
 * 上下文（主题、执行过程展开态）不走 props，memo 不会挡住它们。
 *
 * 为什么不直接把 memo 结果当对外组件：React 19 的测试渲染器按**内层函数**
 * 记录节点类型，`findAllByType(memo 包装后的组件)` 会返回空。保留一层同名
 * 外壳，既让 memo 生效，又让既有测试继续按组件类型取节点。
 */
function sameAssistantProps(
  a: AssistantMessageProps,
  b: AssistantMessageProps,
): boolean {
  if (
    a.message !== b.message ||
    a.deliveredItems !== b.deliveredItems ||
    a.onOpenDeliveredFile !== b.onOpenDeliveredFile ||
    a.readToolDetail !== b.readToolDetail ||
    a.serverUrl !== b.serverUrl ||
    a.collapseIntermediate !== b.collapseIntermediate ||
    a.turnRunning !== b.turnRunning ||
    a.lockProcess !== b.lockProcess ||
    a.role !== b.role ||
    a.resolveLink !== b.resolveLink
  )
    return false;
  // Tools from other responses and unused global usage/model props cannot invalidate this row.
  return (
    a.toolCalls === b.toolCalls ||
    a.message.parts.every(
      part =>
        part.type !== 'tool_call' ||
        a.toolCalls[part.toolCallId] === b.toolCalls[part.toolCallId],
    )
  );
}
const AssistantMessageMemo = memo(AssistantMessageContent, sameAssistantProps);

/** 对外组件：只做一层转发，真正的重活在上面的 memo 里。 */
export function AssistantMessage(
  props: AssistantMessageProps,
): React.JSX.Element | null {
  return <AssistantMessageMemo {...props} />;
}

export default AssistantMessage;
