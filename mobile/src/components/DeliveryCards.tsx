import React, { useState } from 'react';
import { Alert, Linking, Text, View } from 'react-native';
import type { DeviceFileRef, SessionDeliverable } from '@monkeyai/protocol';
import type { FileTarget } from '../api/file-target';
import { t } from '../i18n';
import { copyText } from '../lib/clipboard';
import { uuidV4 } from '../lib/id';
import { openRemoteDocument } from '../native/file-transfer';
import { HapticPressable } from '../ui/HapticPressable';
import { Icon } from '../ui/Icon';
import { useTheme } from '../ui/ThemeProvider';
import { showToast } from '../ui/toast';

export function DeliveryCards({items, resolveLink}: {
  items: SessionDeliverable[];
  resolveLink?: (ref: DeviceFileRef) => Promise<FileTarget | null>;
}) {
  const theme = useTheme();
  const [expanded, setExpanded] = useState(false);
  const open = async (item: SessionDeliverable) => {
    try {
      if (item.kind === 'url' && !item.loopback && /^https?:\/\//i.test(item.target)) return await Linking.openURL(item.target);
      if (item.kind === 'file' && item.fileRef) {
        const target = await resolveLink?.(item.fileRef);
        if (target) return await openRemoteDocument(item.target.split(/[\\/]/).pop() || item.title, target.url, uuidV4(), () => {}, target.authorization);
      }
      showToast(t('tools.deliveryUnavailable'));
    } catch { showToast(t('vx.openFileFailed')); }
  };
  return <View style={{gap: 8, marginVertical: 8}}>
    {(expanded ? items : items.slice(0, 1)).map(item => <View key={item.id} style={{backgroundColor: theme.color.card, borderRadius: 12, paddingHorizontal: 12, minHeight: 52, flexDirection: 'row', alignItems: 'center'}}>
      <HapticPressable accessibilityRole="button" onPress={() => void open(item)} style={{flex: 1, flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 12}}>
        <Icon name={item.kind === 'url' ? 'globe' : 'file'} size={22} color={theme.color.primary} />
        <Text numberOfLines={2} style={{flex: 1, color: theme.color.text}}>{item.title}</Text>
      </HapticPressable>
      <HapticPressable accessibilityRole="button" accessibilityLabel={t('tools.deliveryActions', {title: item.title})} hitSlop={8} onPress={() => Alert.alert(item.title, item.target, [
        { text: t('tools.copyTarget'), onPress: () => { try { copyText(item.target); showToast(t('common.copied')); } catch { showToast(t('tools.copyTargetFailed')); } } },
        { text: t('common.cancel'), style: 'cancel' },
      ])}><Icon name="more" size={20} color={theme.color.textMuted} /></HapticPressable>
    </View>)}
    {items.length > 1 && <HapticPressable accessibilityRole="button" onPress={() => setExpanded(!expanded)}><Text style={{color: theme.color.primary}}>{expanded ? t('tools.hideDeliveries') : t('tools.allDeliveries', {count: items.length})}</Text></HapticPressable>}
  </View>;
}
