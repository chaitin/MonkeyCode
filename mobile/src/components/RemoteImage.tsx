/**
 * [INPUT]: 依赖 native/file-transfer 的 cacheRemoteImage 与主题 token。
 * [OUTPUT]: RemoteImage：把需要认证的远程图片先落到本地再渲染，带加载与失败态。
 * [POS]: 远程图片的唯一渲染入口；工作区预览与聊天附件都用它，不直接写 <Image>。
 * [PROTOCOL]:
 *   1. 不要退回 <Image source={{uri, headers}}>：跨请求认证头在 Android 的
 *      Fresco 有实现，iOS / 鸿蒙的 Image 未必照做，失败时又是一块空白、
 *      没有任何错误信息。下载到本地后 <Image> 只读本地文件，三端一致，
 *      而且这条路已经被「打开」功能验证过。
 *   2. 同一 URL 只在组件生命周期内记住一次；链接 5 分钟过期，跨会话缓存会
 *      变成死链。缓存文件本身由原生侧按 TTL 清理。
 */

import React, { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Image,
  StyleSheet,
  Text,
  View,
  type ImageResizeMode,
  type ImageStyle,
  type StyleProp,
  type ViewStyle,
} from 'react-native';

import { cacheRemoteImage } from '../native/file-transfer';
import { uuidV4 } from '../lib/id';
import { useStyles, useTheme } from '../ui/ThemeProvider';
import type { Theme } from '../ui/theme';
import { t } from '../i18n';

export function RemoteImage({
  /** 展示名，用于推断扩展名和失败提示 */
  name,
  /** 远程地址（已校验、已归一） */
  url,
  /** 远程模式下的设备票据；本机签名链接为空 */
  authorization,
  resizeMode = 'contain',
  style,
  /** 外层容器样式；失败与加载态也用它，避免布局跳动 */
  containerStyle,
  testID,
  accessibilityLabel,
  /** 拿到图片真实尺寸时回调，附件气泡按它算宽高比 */
  onLoadSize,
  /**
   * 下载或渲染失败时回调。
   *
   * 传了就由调用方决定退路（例如重签一次链接），本组件不再自己显示失败文案；
   * 不传就自己显示一句人话。附件气泡需要前者，工作区预览用后者。
   */
  onError,
  onResolved,
  cacheKey,
}: {
  name: string;
  url: string;
  authorization?: string;
  resizeMode?: ImageResizeMode;
  style?: StyleProp<ImageStyle>;
  containerStyle?: StyleProp<ViewStyle>;
  testID: string;
  accessibilityLabel?: string;
  onLoadSize?(size: { width: number; height: number }): void;
  onError?(): void;
  /**
   * 下载完成、拿到本地地址时回调。
   *
   * 全屏预览要用这个地址：远程 url 在 <Image> 里读不到（没有认证头），
   * 而本地副本已经落盘，直接给预览组件用，不必再下一次。
   */
  onResolved?(uri: string): void;
  /**
   * 内容寻址的缓存键（见 lib/file-cache）。
   *
   * 非空时原生会复用同键的已有副本，同一份文件不会重复下载。传 null 表示
   * 服务端没给大小/修改时间，退化成每次都下载。
   */
  cacheKey?: string | null;
}): React.JSX.Element {
  const theme = useTheme();
  const styles = useStyles(makeStyles);
  const [local, setLocal] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  /*
    onError 存进 ref：它通常是调用方每次渲染新建的闭包，直接放进 useEffect
    依赖会让「重新渲染」也触发一次下载。
  */
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;
  const onResolvedRef = useRef(onResolved);
  onResolvedRef.current = onResolved;
  /*
    调用方接管退路时，失败状态由它决定：本组件不再自己记 failed，否则父级
    重签后 url 没变（同一条死链重试）我们仍停在失败态，界面永远回不来。
  */
  const selfManaged = !onError;

  useEffect(() => {
    let cancelled = false;
    setLocal(null);
    setFailed(false);
    cacheRemoteImage(
      name,
      url,
      uuidV4(),
      () => undefined,
      authorization ?? '',
      cacheKey ?? '',
    )
      .then(uri => {
        if (cancelled) return;
        setLocal(uri);
        onResolvedRef.current?.(uri);
      })
      .catch(() => {
        if (cancelled) return;
        // 与 selfManaged 同义：调用方接管退路时不记录失败态
        if (!onErrorRef.current) setFailed(true);
        onErrorRef.current?.();
      });
    return () => {
      cancelled = true;
    };
  }, [authorization, cacheKey, name, url]);

  if (failed) {
    return (
      <View testID={`${testID}-failed`} style={[styles.state, containerStyle]}>
        <Text style={styles.muted}>
          {t('vx.imageLoadFailed')}
        </Text>
      </View>
    );
  }
  if (!local) {
    return (
      <View testID={`${testID}-loading`} style={[styles.state, containerStyle]}>
        <ActivityIndicator size="small" color={theme.color.textMuted} />
      </View>
    );
  }
  return (
    <Image
      testID={testID}
      accessibilityLabel={accessibilityLabel}
      source={{ uri: local }}
      resizeMode={resizeMode}
      style={style}
      onLoad={event => {
        const size = event?.nativeEvent?.source;
        if (size?.width && size?.height) {
          onLoadSize?.({ width: size.width, height: size.height });
        }
      }}
      onError={() => {
        if (selfManaged) setFailed(true);
        onErrorRef.current?.();
      }}
    />
  );
}

const makeStyles = (theme: Theme) =>
  StyleSheet.create({
    state: {
      alignItems: 'center',
      justifyContent: 'center',
      padding: theme.space.gap,
    },
    muted: {
      ...theme.typography.caption,
      color: theme.color.textMuted,
      textAlign: 'center',
    },
  });
