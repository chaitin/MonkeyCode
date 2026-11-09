/** 对话图片全屏预览，复用缩略图已解析的本地或远端地址。 */
import React, { useContext } from 'react';
import { Image, Modal, StyleSheet, Text, View } from 'react-native';
import { SafeAreaInsetsContext } from 'react-native-safe-area-context';
import { useStyles } from '../ui/ThemeProvider';
import { useMotionReduced } from '../ui/motion';
import type { Theme } from '../ui/theme';
import { SheetCloseButton } from './SheetControls';

export function ImagePreview({ uri, name, onClose, onError }: {
  uri: string;
  name: string;
  onClose(): void;
  onError?(): void;
}) {
  const styles = useStyles(makeStyles);
  const insets = useContext(SafeAreaInsetsContext);
  const reduced = useMotionReduced();
  return (
    <Modal visible transparent presentationStyle="overFullScreen"
      animationType={reduced ? 'none' : 'fade'} onRequestClose={onClose}>
      <View style={[styles.page, { paddingTop: insets?.top ?? 0, paddingBottom: insets?.bottom ?? 0 }]}
        accessibilityViewIsModal onAccessibilityEscape={onClose}>
        <View style={styles.header}>
          <Text numberOfLines={1} ellipsizeMode="tail" style={styles.title}>{name}</Text>
          <SheetCloseButton testID="image-preview-close" onPress={onClose} />
        </View>
        <Image testID="image-preview-image" accessibilityLabel={name}
          source={{ uri }} resizeMode="contain" style={styles.image} onError={onError} />
      </View>
    </Modal>
  );
}

const makeStyles = (theme: Theme) => StyleSheet.create({
  page: { flex: 1, backgroundColor: theme.color.bg },
  header: { minHeight: 52, paddingHorizontal: theme.gutter, flexDirection: 'row', alignItems: 'center', gap: theme.space.md },
  title: { flex: 1, minWidth: 0, ...theme.typography.navigation, color: theme.color.text },
  image: { flex: 1, width: '100%' },
});
