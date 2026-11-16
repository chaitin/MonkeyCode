/**
 * [INPUT]: 依赖 i18n 的语言表与 store/ui 的语言偏好。
 * [OUTPUT]: 设置里的语言页：列出九种语言，点选即切换并立即生效。
 * [POS]: 语言偏好的唯一入口；选完立刻重渲染整棵树，不需要重启。
 * [PROTOCOL]: 选项标签用各语言自己的写法；当前项打勾。
 *             新增语言只改 i18n 的 LOCALES，本文件不用动。
 */

import React from 'react';
import { StyleSheet, Text } from 'react-native';

import { LOCALES, t } from '../i18n';
import { setAppLocale, useLocale } from '../i18n/LocaleProvider';
import { haptic } from '../lib/haptics';
import { SettingsRow } from '../ui/settings/SettingsRow';
import { SettingsSection } from '../ui/settings/SettingsSection';
import { useStyles } from '../ui/ThemeProvider';
import type { Theme } from '../ui/theme';

export function LanguageSettings() {
  const styles = useStyles(makeStyles);
  const active = useLocale();
  return (
    <>
      <SettingsSection label={t('settingsDetail.interfaceLanguage')}>
        {LOCALES.map(option => (
          <SettingsRow
            key={option.value}
            testID={`settings-locale-${option.value}`}
            label={option.label}
            value={
              option.value === active ? t('settingsDetail.inUse') : undefined
            }
            showChevron={false}
            onPress={() => {
              if (option.value === active) return;
              haptic('light');
              setAppLocale(option.value);
            }}
          />
        ))}
      </SettingsSection>
      <Text style={styles.note}>{t('language.description')}</Text>
    </>
  );
}

const makeStyles = (theme: Theme) =>
  StyleSheet.create({
    note: {
      marginHorizontal: theme.gutter,
      marginTop: theme.space.md,
      ...theme.typography.description,
      color: theme.color.textMuted,
    },
  });
