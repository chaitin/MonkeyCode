/**
 * [INPUT]: 依赖 src/types 的 DeviceFileRef、src/session/normalize 的链接换取结果与主题 token。
 * [OUTPUT]: 一条附件：图片直接内联显示，其它类型显示为一行可点的文件名。
 * [POS]: 对话页两侧（用户气泡内 / 助手正文里）共用的附件渲染点。
 * [PROTOCOL]:
 *   1. **远端附件没有本地路径**。消息里的 file part 要么带本地 `uri`
 *      （App 自己发出去的），要么带 `fileRef`（设备上的路径，手机上不存在）。
 *      后者必须先经 `resolveFileLink` 换一个有时效的 URL，否则 <Image> 只会空白——
 *      这就是「电脑发来的附件在 App 里看不到」的根因（T17/T26）。
 *   2. 链接 5 分钟过期，所以拿到后就地渲染，不落任何缓存。
 *   3. 换链接失败不弹错：附件是旁路信息，失败时退化成一行文件名，
 *      不打断正在读的对话。
 *   4. **加载失败要重新签链接**（T9）：会话挂着不动超过 5 分钟后，
 *      第一次拿到的那条 URL 已经失效，此时 <Image> 会报 onError。
 *      只要还有 fileRef，就再签一次新链接重试（最多 MAX_LINK_RETRIES 次），
 *      而不是直接把「无法加载」摆给用户；真的拿不到链接时，
 *      提示改成可点重试，用户能再试一次而不必切页面。
 */

import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { FileTarget } from '../api/file-target';
import { ActivityIndicator, Image, StyleSheet, Text, View } from 'react-native';

import { HapticPressable } from '../ui/HapticPressable';
import { Icon } from '../ui/Icon';
import { type Theme } from '../ui/theme';
import { useStyles, useTheme } from '../ui/ThemeProvider';
import type { DeviceFileRef } from '../types';
import { ImagePreview } from './ImagePreview';
import { RemoteImage } from './RemoteImage';
import { t } from '../i18n';
import { isImagePath } from '../lib/workspace-preview';
import { fileCacheKey } from '../lib/file-cache';


/**
 * 一条附件最多重签几次链接。
 *
 * 每次都是网络往返，不能无限重试；两次足够覆盖「第一条链接已过期」这种最常见的失败。
 */
const MAX_LINK_RETRIES = 2;

/** 内联图片的最大展示尺寸。宽度贴近气泡可用宽度，高度留给竖图。 */
export const IMAGE_MAX_WIDTH = 180;
export const IMAGE_MAX_HEIGHT = 260;

/**
 * 按原图比例算展示尺寸。
 *
 * 固定 180×180 再 `cover` 会把横图上下裁掉、竖图左右裁掉——用户看到的
 * 永远不是完整画面。这里等比例缩放到「不超过最大宽高」，短边自然留白。
 * 小图允许放大到可用宽度：截图类图片原尺寸往往只有一两百像素，
 * 照原尺寸摆在气泡里会小得看不清。
 */
export function attachmentImageBox(
  width: number,
  height: number,
  maxWidth = IMAGE_MAX_WIDTH,
  maxHeight = IMAGE_MAX_HEIGHT,
): { width: number; height: number } {
  // 尺寸缺失（少数本地 file:// 拿不到 intrinsic size）时退回 4:3 占位
  if (!(width > 0) || !(height > 0)) {
    return { width: maxWidth, height: Math.round((maxWidth * 3) / 4) };
  }
  const scale = Math.min(maxWidth / width, maxHeight / height);
  return {
    width: Math.round(width * scale),
    height: Math.round(height * scale),
  };
}

/** 一条附件的来源：本地路径或远端引用，二者必有其一。 */
export interface AttachmentSource {
  name: string;
  /** 本地可读的 uri；App 自己发的附件走这条 */
  uri?: string;
  /** 设备上的文件引用；电脑端发来的附件走这条 */
  fileRef?: DeviceFileRef;
}

export interface AttachmentViewProps {
  source: AttachmentSource;
  /** 换取远端链接；只有 fileRef 时需要 */
  /** 换取一次性下载目标：远程模式带认证头，本地模式只有地址 */
  resolveLink?: (ref: DeviceFileRef) => Promise<FileTarget | null>;
  /** 用户气泡里是反白配色，样式要跟着变 */
  onPrimary?: boolean;
}


/**
 * 远程附件的缓存键。
 *
 * 身份来自 fileRef（服务器 + 用户 + 机器 + 路径），大小与修改时间来自签发
 * 链接时执行端顺带的 stat。任一缺失就返回 null，调用方据此关闭缓存。
 */
function cacheKeyFor(
  ref: DeviceFileRef | undefined,
  target: FileTarget | null,
): string | null {
  if (!ref || !target) return null;
  return fileCacheKey({
    // 服务器 + 用户就是账号身份；两台服务器上的同名用户不会互相命中
    account: `${ref.serverId}#${ref.userId}`,
    machineId: ref.machineId,
    path: ref.path,
    size: target.size,
    mtimeMs: target.mtimeMs,
  });
}

/** 从路径里取最后一段当展示名；远端 fileRef 只有 path。 */
export function attachmentName(source: AttachmentSource): string {
  if (source.name) return source.name;
  const path = source.fileRef?.path ?? source.uri ?? '';
  const index = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'));
  return index >= 0 ? path.slice(index + 1) : path || t('c3.file');
}

export function AttachmentView({
  source,
  resolveLink,
  onPrimary = false,
}: AttachmentViewProps): React.JSX.Element {
  const theme = useTheme();
  const styles = useStyles(makeStyles);
  const name = attachmentName(source);

  const [url, setUrl] = useState<string | null>(source.uri ?? null);
  /**
   * 当前 url 的镜像。
   *
   * 在途的重签请求里要拿它和刚返回的地址比较（相同则保留已下载的本地副本），
   * 但把它放进依赖会让 effect 因为自己 setUrl 而再次触发，所以只读 ref。
   */
  const urlRef = useRef(url);
  urlRef.current = url;
  /**
   * url 是否来自 resolveLink 换来的远程链接。
   *
   * 远程链接必须经 RemoteImage 先下载到本地（<Image> 的跨请求认证头在各端
   * 支持不一）；source.uri 是本机已有的文件，直接渲染即可。
   */
  const [remote, setRemote] = useState(false);
  /**
   * 远程图片下载后的本地地址。
   *
   * 全屏预览必须用它：ImagePreview 里的 <Image> 只传 uri、不带认证头，
   * 直接喂远程 url 会失败。本地副本已经落盘，复用即可。
   */
  const [localUri, setLocalUri] = useState<string | null>(null);
  /*
    远程图片的缓存键：账号 + 机器 + 路径 + 大小 + 修改时间。

    大小与修改时间来自执行端签发链接时的 stat；老服务端不给就退回 null，
    那时每次都会重新下载 —— 宁可多耗流量，也不能拿一个无法判断版本的键
    去复用旧文件。
  */
  const [cacheKey, setCacheKey] = useState<string | null>(null);
  /*
    远程 grant 必须带设备票据才能读到；<Image> 不接受自定义请求头以外的方式，
    所以把 Authorization 一路带到 source.headers。本地签名链接没有这一项。
  */
  const [headers, setHeaders] = useState<Record<string, string> | undefined>();
  const [preview, setPreview] = useState(false);
  const [pending, setPending] = useState(
    Boolean(source.fileRef && !source.uri),
  );
  const [failed, setFailed] = useState(false);
  /**
   * 本地 uri 已经试过并失败了。
   *
   * 只在「本机那份读不到」时置位：历史消息里的 uri 是设备端路径、App 重启后
   * 相册授权过期，两种情况下 <Image> 都会立刻 onError。
   */
  const localGone = useRef(false);
  /** 已经重签过几次链接；超过上限就不再自动重试，改为提示用户点一下 */
  const linkRetries = useRef(0);
  /**
   * 已经放弃自动重试。
   *
   * 在途的重签请求可能比「放弃」更晚返回：晚到的成功响应会把刚设上的失败态
   * 又清掉，界面在「无法加载」和图片之间闪一下。置位后一律忽略在途结果，
   * 只有用户手点「重试」才复位。
   */
  const gaveUp = useRef(false);
  /** 原图像素尺寸；拿到之前用一个 4:3 的占位，避免渲染时跳一下 */
  const [natural, setNatural] = useState<{
    width: number;
    height: number;
  } | null>(null);
  const box = attachmentImageBox(natural?.width ?? 0, natural?.height ?? 0);

  /** 拿 fileRef 换一次链接；没有 fileRef 或调用方没给 resolver 时直接判失败。 */
  const resolveThroughLink = useCallback(
    (cancelled?: () => boolean) => {
      if (!source.fileRef || !resolveLink) {
        setFailed(true);
        return;
      }
      setPending(true);
      setFailed(false);
      resolveLink(source.fileRef)
        .then(next => {
          if (cancelled?.() || gaveUp.current) return;
          setUrl(next?.url ?? null);
          setRemote(Boolean(next?.url));
          if (next?.url !== urlRef.current) setLocalUri(null);
          setCacheKey(cacheKeyFor(source.fileRef, next));
          setHeaders(next?.authorization ? { Authorization: next.authorization } : undefined);
          setFailed(!next);
        })
        .catch(() => {
          if (!cancelled?.()) setFailed(true);
        })
        .finally(() => {
          if (!cancelled?.()) setPending(false);
        });
    },
    [resolveLink, source.fileRef],
  );

  /*
    优先用本地 uri；没有才换链接。
    App 自己刚发的附件两个字段都有，本地那份能直接读，不必多跑一次请求。
  */
  useEffect(() => {
    if (source.uri || !source.fileRef || !resolveLink) {
      setUrl(source.uri ?? null);
      setRemote(false);
      setCacheKey(null);
      gaveUp.current = false;
      setHeaders(undefined);
      setPending(false);
      setFailed(false);
      localGone.current = false;
      return;
    }
    let cancelled = false;
    setPending(true);
    setFailed(false);
    localGone.current = false;
    resolveLink(source.fileRef)
      .then(next => {
        if (cancelled || gaveUp.current) return;
        setUrl(next?.url ?? null);
        setRemote(Boolean(next?.url));
        if (next?.url !== urlRef.current) setLocalUri(null);
        setCacheKey(cacheKeyFor(source.fileRef, next));
        setHeaders(next?.authorization ? { Authorization: next.authorization } : undefined);
        setFailed(!next);
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      })
      .finally(() => {
        if (!cancelled) setPending(false);
      });
    return () => {
      cancelled = true;
    };
  }, [resolveLink, source.fileRef, source.uri]);

  const tint = onPrimary
    ? theme.color.primaryForeground
    : theme.color.textMuted;

  /**
   * 图片读不出来时的退路。
   *
   * 本地 uri 并不总是可读：历史消息里那份是**设备上**的路径（手机上不存在），
   * App 重启后相册的临时授权也早已失效。这时如果还有 fileRef，就换一个
   * 有时效的下载链接再试一次——这正是「pill 显示出来但写着无法加载」的成因。
   */
  const handleImageError = useCallback(() => {
    const canRelink = Boolean(source.fileRef && resolveLink);
    if (!canRelink) {
      setFailed(true);
      return;
    }
    // 本地 uri 读不到：先按「设备路径」处理，换一次链接
    if (!localGone.current) {
      localGone.current = true;
      linkRetries.current = 1;
      resolveThroughLink();
      return;
    }
    // 链接本身失效（5 分钟过期最典型）：重新签一次再试
    if (linkRetries.current < MAX_LINK_RETRIES) {
      linkRetries.current += 1;
      resolveThroughLink();
      return;
    }
    gaveUp.current = true;
    setFailed(true);
  }, [resolveLink, resolveThroughLink, source.fileRef]);

  if (isImagePath(name) && url && !failed) {
    return (
      <>
      <HapticPressable
        testID={`attachment-image-open-${name}`}
        accessibilityRole="button"
        accessibilityLabel={t('c3.viewImage', { name })}
        onPress={() => setPreview(true)}
        style={styles.imagePress}
      >
      {/*
        远程附件（fileRef）必须走 RemoteImage：先下到本地再渲染。
        <Image> 的跨请求认证头在各端支持不一，失败时只表现成空白 ——
        这正是「对话里的图片显示无法加载」的来源。

        本地 uri（自己刚发的附件）已经有本地文件，直接渲染即可。
      */}
      {remote ? (
        <RemoteImage
          testID={`attachment-image-${name}`}
          name={name}
          url={url}
          authorization={headers?.Authorization}
          /*
            cover 而不是 contain：容器比例已经等于原图比例，
            两者结果一样；但万一拿不到尺寸退回占位，cover 也不会留黑边。
          */
          resizeMode="cover"
          style={[styles.image, box]}
          containerStyle={box}
          onLoadSize={size => setNatural(size)}
          onError={handleImageError}
          onResolved={setLocalUri}
          cacheKey={cacheKey}
        />
      ) : (
        <Image
          testID={`attachment-image-${name}`}
          source={{ uri: url }}
          style={[styles.image, box]}
          resizeMode="cover"
          onLoad={event => {
            const size = event?.nativeEvent?.source;
            if (size?.width && size?.height) {
              setNatural({ width: size.width, height: size.height });
            }
          }}
          onError={handleImageError}
        />
      )}
      </HapticPressable>
      {preview ? <ImagePreview uri={localUri ?? url} name={name}
        onClose={() => setPreview(false)} onError={handleImageError} /> : null}
      </>
    );
  }

  return (
    <View
      testID={`attachment-file-${name}`}
      style={[styles.row, onPrimary && styles.rowOnPrimary]}
    >
      {pending ? (
        <ActivityIndicator size="small" color={tint} />
      ) : (
        <Icon name="file" size={13} color={tint} strokeWidth={1.6} />
      )}
      <Text
        numberOfLines={1}
        style={[styles.name, onPrimary && styles.nameOnPrimary]}
      >
        {name}
      </Text>
      {failed ? (
        // 换链接失败要说一句，否则用户以为图就是空的；
        // 还能再试时给一个明确的可点入口，而不是一个死掉的结论（T9）
        source.fileRef && resolveLink ? (
          <HapticPressable
            testID={`attachment-retry-${name}`}
            accessibilityRole="button"
            accessibilityLabel={t('c3.reloadAttachment', { name })}
            hitSlop={6}
            onPress={() => {
              linkRetries.current = 0;
              localGone.current = false;
              gaveUp.current = false;
              resolveThroughLink();
            }}
          >
            <Text style={[styles.retry, onPrimary && styles.nameOnPrimary]}>
              {t('vx.loadRetry')}
            </Text>
          </HapticPressable>
        ) : (
          <Text style={[styles.hint, onPrimary && styles.nameOnPrimary]}>
            {t('vx.loadFailed')}
          </Text>
        )
      ) : null}
    </View>
  );
}

const makeStyles = (theme: Theme) =>
  StyleSheet.create({
    image: {
      // 宽高由 attachmentImageBox 按原图比例给出，这里只定圆角与底色
      borderRadius: theme.radius.md,
      backgroundColor: theme.color.bgSubtle,
      marginTop: theme.space.xs,
    },
    imagePress: { alignSelf: 'flex-start' },
    row: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: theme.space.sm,
      maxWidth: 240,
      marginTop: theme.space.xs,
      paddingVertical: theme.space.xs,
      paddingHorizontal: theme.space.gap,
      borderRadius: theme.radius.md,
      backgroundColor: theme.color.bgSubtle,
    },
    /** 用户气泡底色本身就是主色，附件行要反过来用半透明白 */
    rowOnPrimary: { backgroundColor: 'rgba(255,255,255,0.16)' },
    name: {
      flexShrink: 1,
      ...theme.typography.description,
      color: theme.color.textSecondary,
    },
    nameOnPrimary: { color: theme.color.primaryForeground },
    hint: {
      ...theme.typography.caption,
      color: theme.color.textFaint,
    },
    retry: {
      ...theme.typography.caption,
      color: theme.color.primary,
    },
  });
