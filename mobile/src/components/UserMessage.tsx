/**
 * [INPUT]: 依赖 src/types 的 ChatMessage、src/store/role 的用户角色与主题 token。
 * [OUTPUT]: 把用户消息渲染成右侧气泡（主题色底、反白字、右下角收窄）；
 *           配置了用户角色时，气泡上方多一行右对齐的头像 + 昵称；
 *           本地占位（点「立即发送」后还没被服务端确认）在下方补一行「等待执行」。
 * [POS]: 聊天页里用户侧的唯一样式来源；不含任何发送逻辑。
 * [PROTOCOL]: 气泡规格对照 .monkeyai 原型 07 的 .bubble：
 *             background: var(--primary) / color: var(--on-primary)、
 *             border-radius: 16px 16px 5px 16px（右下角收窄）、max-width 86%。
 */

import React, { memo, useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Image,
  StyleSheet,
  Text,
  View,
} from 'react-native';

import { messageClock } from '../lib/time';
import { useUI } from '../store/ui';
import { Markdown } from './markdown/Render';
import { useUserRole, userDisplayName } from '../store/role';
import { AttachmentView } from './AttachmentView';
import { withAlpha } from '../ui/palettes';
import { type Theme } from '../ui/theme';
import { useStyles, useTheme } from '../ui/ThemeProvider';
import type { ChatMessage, DeviceFileRef } from '../types';

/**
 * 铺了自定义对话背景时，气泡底色的不透明度。
 *
 * 只降底色、不降整块：文字与附件必须保持实心，否则正文跟着背景图一起
 * 变淡，长的用户消息会读不清。参照执行过程卡片与引用块的口径——
 * 半透明的是「面」，不是「内容」。
 */
export const USER_BUBBLE_BACKDROP_ALPHA = 0.7;

export interface UserMessageProps {
  message: ChatMessage;
  /** 换取远端附件链接；没有这个通道时附件只显示文件名 */
  resolveLink?: (ref: DeviceFileRef) => Promise<string | null>;
}

/**
 * 用户头像。
 *
 * 没上传图片时用昵称首字；连昵称都没有就不渲染这一行——
 * 「我」配一个灰块没有信息量，反而让每条消息多一行。
 */
function UserAvatar({
  uri,
  initial,
  size,
}: {
  uri?: string;
  initial: string;
  size: number;
}): React.JSX.Element {
  const styles = useStyles(makeStyles);
  const [failed, setFailed] = useState(false);

  // 换图后要清失败标记，否则新图会被上一张的失败状态挡住
  useEffect(() => {
    setFailed(false);
  }, [uri]);

  const box = { width: size, height: size, borderRadius: size / 6 };
  if (uri && !failed) {
    return (
      <Image
        testID="user-avatar-image"
        source={{ uri }}
        style={[styles.avatarBox, box]}
        onError={() => setFailed(true)}
      />
    );
  }
  return (
    <View testID="user-avatar-initial" style={[styles.avatarBox, box]}>
      <Text style={styles.avatarInitial}>{initial}</Text>
    </View>
  );
}

/**
 * 用户消息：气泡内渲染 text 与 file 两类 part。
 *
 * file 曾经被整个丢掉，于是「用户发出的图片不显示」（T26）——
 * 附件确实发出去了，只是这一层没画。工具类 part 在用户侧不会出现，
 * 仍然忽略。
 */
function UserMessageContent({
  message,
  resolveLink,
}: UserMessageProps): React.JSX.Element {
  const theme = useTheme();
  const styles = useStyles(makeStyles);
  const role = useUserRole();
  const { userMarkdown, chatBackground } = useUI();
  const text = message.parts
    .filter(part => part.type === 'text')
    .map(part => (part.type === 'text' ? part.text : ''))
    .join('\n');
  const files = message.parts.filter(
    (
      part,
    ): part is {
      type: 'file';
      name: string;
      uri: string;
      fileRef?: DeviceFileRef;
    } => part.type === 'file',
  );

  // 用户消息原来完全没有时间行（T8）：助手有、用户没有，跨天时更分不清
  const clock = messageClock(message.at);
  const name = role?.nickname?.trim() ?? '';
  const avatarUri = role?.avatarUri;
  // 两者都没配就整行不出现：默认的「我」+ 灰块没有信息量
  const showIdentity = Boolean(name || avatarUri);

  /*
    有自定义背景时把气泡底色换成同色 70% 透明，让底图透出来。
    用计算好的对象而不是 JSX 里的字面量，避免内联样式告警；
    底色跟着主题走，所以两套调色板都从 theme 现取，不写死色值。
  */
  const backdrop = useMemo(
    () =>
      chatBackground
        ? {
            backgroundColor: withAlpha(
              userMarkdown ? theme.color.bgSubtle : theme.color.bgPressed,
              USER_BUBBLE_BACKDROP_ALPHA,
            ),
          }
        : null,
    [chatBackground, theme.color.bgPressed, theme.color.bgSubtle, userMarkdown],
  );

  return (
    <View style={styles.row} testID={`user-message-${message.id}`}>
      <View style={styles.stack}>
        {showIdentity ? (
          <View style={styles.who} testID="user-message-identity">
            <Text numberOfLines={1} style={styles.whoName}>
              {userDisplayName(role)}
            </Text>
            <UserAvatar
              uri={avatarUri}
              initial={name.slice(0, 1) || '我'}
              size={22}
            />
          </View>
        ) : null}

        <View
          style={[
            styles.bubble,
            userMarkdown && styles.markdownBubble,
            backdrop,
          ]}
          testID="user-message-bubble"
        >
          {text && userMarkdown ? (
            <Markdown text={text} />
          ) : text ? (
            <Text style={styles.text} selectable>
              {text}
            </Text>
          ) : null}
          {files.map((part, index) => (
            <AttachmentView
              key={`file-${index}`}
              source={{
                name: part.name,
                uri: part.uri || undefined,
                fileRef: part.fileRef,
              }}
              resolveLink={resolveLink}
              // 气泡底色是主色，附件行要用反白配色
            />
          ))}
        </View>
        {clock ? (
          <Text testID="user-message-time" style={styles.time}>
            {clock}
          </Text>
        ) : null}
        {message.pending ? (
          <View style={styles.pendingRow} testID="user-message-pending">
            <ActivityIndicator size="small" color={theme.color.textFaint} />
            <Text style={styles.pendingText}>
              {message.queueMessageId ? '已插队，等待执行…' : '发送中…'}
            </Text>
          </View>
        ) : null}
      </View>
    </View>
  );
}

const makeStyles = (theme: Theme) =>
  StyleSheet.create({
    markdownBubble: { backgroundColor: theme.color.bgSubtle },
    /*
      左右留白由列表的 contentContainerStyle 统一给（ChatScreen 的 listContent），
      这里再加一层会让用户气泡比助手正文多缩进一倍。
    */
    row: {
      flexDirection: 'row',
      justifyContent: 'flex-end',
      marginBottom: theme.space.gap,
    },
    /*
      宽度上限必须放在这一层，不能放在气泡上。

      上一个版本 maxWidth 写在气泡上，而气泡的宽度又由内容决定：
      「内容 → 气泡宽 → 内容换行宽」互相制约，长句子会被算得很窄，
      出现「一行只能放五六个字」的挤压。把 86% 交给外层、
      气泡自己 alignSelf 贴右，宽度就由内容自然撑开，
      超过 86% 时再换行。
    */
    stack: { maxWidth: '86%', alignItems: 'flex-end' },
    who: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: theme.space.sm - 1,
      marginBottom: theme.space.sm - 2,
    },
    whoName: {
      flexShrink: 1,
      ...theme.typography.caption,
      color: theme.color.textSecondary,
    },
    avatarBox: {
      alignItems: 'center',
      justifyContent: 'center',
      overflow: 'hidden',
      backgroundColor: theme.color.bgPressed,
    },
    avatarInitial: {
      ...theme.typography.caption,
      color: theme.color.textFaint,
    },
    /*
      主题色气泡：与底部「新建任务」用同一个 primary，
      读起来就是「我说的」与「应用的主行动」同源。

      右下角收窄到 5：气泡贴右边缘，收一个角才不会和屏幕边界糊成一片。
    */
    bubble: {
      alignSelf: 'flex-end',
      backgroundColor: theme.color.bgPressed,
      borderTopLeftRadius: 16,
      borderTopRightRadius: 16,
      borderBottomRightRadius: 5,
      borderBottomLeftRadius: 16,
      paddingHorizontal: 13,
      paddingVertical: theme.space.sm,
    },
    time: {
      marginTop: theme.space.xxs + 1,
      ...theme.typography.caption,
      color: theme.color.textFaint,
    },
    pendingRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: theme.space.xxs + 1,
      marginTop: theme.space.xxs + 1,
    },
    pendingText: {
      ...theme.typography.caption,
      color: theme.color.textFaint,
    },
    text: {
      ...theme.typography.messageBody,
      // 主色底上的字必须走 primaryForeground：深色主题下主色是近白，写死白字会看不见
      color: theme.color.text,
    },
  });

/**
 * 用户气泡同样要 memo：一次 emit 会重建整棵消息树，
 * 而气泡内容只取决于 message 与 resolveLink，都是不可变快照。
 *
 * 与 AssistantMessage 一致，保留一层同名外壳，让测试仍能按类型取到节点。
 */
const UserMessageMemo = memo(UserMessageContent);

/** 对外组件：只做一层转发。 */
export function UserMessage(props: UserMessageProps): React.JSX.Element {
  return <UserMessageMemo {...props} />;
}

export default UserMessage;
