/** Explicit live compaction notice; checklist details now live in their own native sheet. */
import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import type { Theme } from '../ui/theme';
import { useStyles } from '../ui/ThemeProvider';
import { t } from '../i18n';

export interface CompactionNoticeProps {
  compaction: {
    kind: string;
    tokensSaved?: number;
    status?: 'in_progress' | 'completed';
  };
}

export function CompactionNotice({
  compaction,
}: CompactionNoticeProps): React.JSX.Element | null {
  const styles = useStyles(makeStyles);
  if (compaction.status !== 'in_progress') return null;
  return (
    <View style={styles.wrap} testID="chat-compaction">
      <Text style={styles.text}>{t('c7.compacting')}</Text>
    </View>
  );
}

const makeStyles = (theme: Theme) =>
  StyleSheet.create({
    wrap: {
      marginHorizontal: theme.space.md,
      marginBottom: theme.space.md,
      paddingVertical: theme.space.sm,
      paddingHorizontal: theme.space.md,
      borderRadius: theme.radius.sm,
      backgroundColor: theme.color.card,
    },
    text: {
      ...theme.typography.description,
      color: theme.color.textMuted,
      textAlign: 'center',
    },
  });
