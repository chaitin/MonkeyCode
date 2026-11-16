/** Native Markdown images keep their ratio and open a full-screen preview. */
import React, { useState } from 'react';
import {
  Image,
  Modal,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
} from 'react-native';
import { SafeAreaInsetsContext } from 'react-native-safe-area-context';
import { useContext } from 'react';
import { HapticPressable } from '../../ui/HapticPressable';
import { useMotionReduced } from '../../ui/motion';
import { useStyles, useTheme } from '../../ui/ThemeProvider';
import type { Theme } from '../../ui/theme';
import { SheetCloseButton } from '../SheetControls';
import { markdownImageFrame } from './layout';
import { markdownUrl } from './links';
import { t } from '../../i18n';

export function MarkdownImage({
  src,
  alt,
  serverUrl,
}: {
  src: string;
  alt: string;
  serverUrl?: string;
}) {
  const styles = useStyles(makeStyles);
  const theme = useTheme();
  const { width } = useWindowDimensions();
  const insets = useContext(SafeAreaInsetsContext);
  const reduced = useMotionReduced();
  const source = markdownUrl(src, serverUrl, true);
  const [availableWidth, setAvailableWidth] = useState(0);
  const [natural, setNatural] = useState<{
    src: string;
    width: number;
    height: number;
  } | null>(null);
  const [failedSource, setFailedSource] = useState<string | null>(null);
  const [preview, setPreview] = useState(false);
  const size = natural?.src === source ? natural : null;
  const frame = markdownImageFrame(
    size?.width ?? 0,
    size?.height ?? 0,
    availableWidth || Math.max(1, width - theme.gutter * 2),
  );
  if (!source || failedSource === source)
    return (
      <Text style={styles.fallback}>
        {alt || t('c7.image')}
        {source ? t('c7.imageUnavailable') : ''}
      </Text>
    );
  return (
    <View
      style={styles.container}
      onLayout={({ nativeEvent: { layout } }) => {
        if (layout.width > 0)
          setAvailableWidth(current =>
            Math.abs(current - layout.width) < 0.5 ? current : layout.width,
          );
      }}
    >
      <HapticPressable
        testID="markdown-image-open"
        accessibilityRole="button"
        accessibilityLabel={`查看图片：${alt || t('c7.image')}`}
        onPress={() => setPreview(true)}
        style={[styles.thumbnail, frame]}
      >
        <Image
          testID="markdown-image"
          accessible={false}
          source={{ uri: source }}
          resizeMode="contain"
          style={styles.image}
          onError={() => setFailedSource(source)}
          onLoad={({ nativeEvent }) => {
            const { width: imageWidth, height } = nativeEvent.source;
            if (
              Number.isFinite(imageWidth) &&
              Number.isFinite(height) &&
              imageWidth > 0 &&
              height > 0
            )
              setNatural(current =>
                current?.src === source &&
                current.width === imageWidth &&
                current.height === height
                  ? current
                  : { src: source, width: imageWidth, height },
              );
          }}
        />
      </HapticPressable>
      <Modal
        visible={preview}
        transparent
        animationType={reduced ? 'none' : 'fade'}
        presentationStyle="overFullScreen"
        onRequestClose={() => setPreview(false)}
      >
        <View
          style={[
            styles.preview,
            {
              paddingTop: insets?.top ?? 0,
              paddingBottom: insets?.bottom ?? 0,
            },
          ]}
          accessibilityViewIsModal
          onAccessibilityEscape={() => setPreview(false)}
        >
          <View style={styles.previewHeader}>
            <Text numberOfLines={1} style={styles.previewTitle}>
              {alt || t('c7.image')}
            </Text>
            <SheetCloseButton
              testID="markdown-image-close"
              onPress={() => setPreview(false)}
            />
          </View>
          <Image
            accessibilityLabel={alt || t('c7.image')}
            source={{ uri: source }}
            resizeMode="contain"
            style={styles.previewImage}
          />
        </View>
      </Modal>
    </View>
  );
}
const makeStyles = (theme: Theme) =>
  StyleSheet.create({
    container: { alignSelf: 'stretch', marginVertical: theme.space.xs },
    thumbnail: {
      maxWidth: '100%',
      backgroundColor: theme.color.bgSubtle,
      borderRadius: theme.radius.md,
      overflow: 'hidden',
    },
    image: { width: '100%', height: '100%' },
    fallback: { ...theme.typography.description, color: theme.color.textMuted },
    preview: { flex: 1, backgroundColor: theme.color.bg },
    previewHeader: {
      minHeight: 52,
      paddingHorizontal: theme.gutter,
      flexDirection: 'row',
      alignItems: 'center',
      gap: theme.space.md,
    },
    previewTitle: {
      flex: 1,
      ...theme.typography.navigation,
      color: theme.color.text,
    },
    previewImage: { flex: 1, width: '100%' },
  });
