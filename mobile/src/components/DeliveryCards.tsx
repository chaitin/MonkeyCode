import React, { useState } from 'react';
import { Alert, Linking, Text, View } from 'react-native';
import type { SessionDeliverable } from '@monkeyai/protocol';
import { t } from '../i18n';
import { copyText } from '../lib/clipboard';
import { HapticPressable } from '../ui/HapticPressable';
import { Icon } from '../ui/Icon';
import { useTheme } from '../ui/ThemeProvider';
import { showToast } from '../ui/toast';

export function DeliveryCards({items, onOpenFile}: {
  items: SessionDeliverable[];
  onOpenFile?: (path: string) => void;
}) {
  const theme = useTheme();
  const [expanded, setExpanded] = useState(false);
  const open = (item: SessionDeliverable) => {
    if (item.kind === 'file') {
      if (onOpenFile) onOpenFile(item.target);
      else showToast(t('vx.openFileFailed'));
      return;
    }
    Alert.alert(item.title, item.target, [
      { text: t('common.cancel'), style: 'cancel' },
      { text: t('tools.copyAddress'), onPress: () => {
        try { copyText(item.target); showToast(t('common.copied')); }
        catch { showToast(t('tools.copyTargetFailed')); }
      } },
      { text: t('vx.openFile'), onPress: () => {
        if (item.loopback) return showToast(t('tools.remoteLocalAddress'));
        if (!/^https?:\/\//i.test(item.target)) return showToast(t('vx.openFileFailed'));
        void Linking.openURL(item.target).catch(() => showToast(t('vx.openFileFailed')));
      } },
    ]);
  };
  return <View style={{gap: 8, marginVertical: 8}}>
    {(expanded ? items : items.slice(0, 1)).map(item => <View key={item.id} style={{backgroundColor: theme.color.card, borderRadius: 12, paddingHorizontal: 12, minHeight: 52, flexDirection: 'row', alignItems: 'center'}}>
      <HapticPressable accessibilityRole="button" onPress={() => void open(item)} style={{flex: 1, flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 12}}>
        <Icon name={item.kind === 'url' ? 'globe' : 'file'} size={22} color={theme.color.primary} />
        <View style={{flex: 1, gap: 2}}>
          <Text numberOfLines={2} style={{color: theme.color.text}}>{item.title}</Text>
          <Text numberOfLines={1} ellipsizeMode="middle" style={{...theme.typography.caption, color: theme.color.textMuted}}>{item.target}</Text>
        </View>
      </HapticPressable>
    </View>)}
    {items.length > 1 && <HapticPressable accessibilityRole="button" onPress={() => setExpanded(!expanded)}><Text style={{color: theme.color.primary}}>{expanded ? t('tools.hideDeliveries') : t('tools.allDeliveries', {count: items.length})}</Text></HapticPressable>}
  </View>;
}
