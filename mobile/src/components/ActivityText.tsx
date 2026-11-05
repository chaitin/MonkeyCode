/** Native reply status row with the desktop activity glyph and optional timing detail. */
import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { ActivityGlyph } from './ActivityGlyph';
import { useStyles, useTheme } from '../ui/ThemeProvider';
import type { Theme } from '../ui/theme';

export function ActivityText({
  text,
  active = true,
  warning = false,
  elapsed,
  detail,
}: {
  text: string;
  active?: boolean;
  warning?: boolean;
  elapsed?: string;
  detail?: string;
}) {
  const theme = useTheme();
  const styles = useStyles(makeStyles);
  return (
    <View
      style={styles.row}
      testID="reply-activity"
      accessibilityLiveRegion="polite"
    >
      <View style={styles.glyph}>
        <ActivityGlyph
          active={active}
          color={warning ? theme.color.warning : undefined}
        />
      </View>
      <View style={styles.body}>
        <View style={styles.head}>
          <Text
            style={[styles.text, warning && { color: theme.color.warning }]}
          >
            {text}
          </Text>
          {elapsed ? (
            <Text style={styles.meta} testID="reply-activity-elapsed">
              {elapsed}
            </Text>
          ) : null}
        </View>
        {detail ? (
          <Text style={styles.meta} testID="reply-activity-quiet">
            {detail}
          </Text>
        ) : null}
      </View>
    </View>
  );
}
const makeStyles = (theme: Theme) =>
  StyleSheet.create({
    row: {
      flexDirection: 'row',
      alignItems: 'flex-start',
      gap: theme.space.sm,
      paddingVertical: theme.space.gap,
    },
    glyph: {
      paddingTop: Math.max(
        0,
        (theme.typography.description.lineHeight - 14 * theme.scale) / 2,
      ),
    },
    body: { flex: 1, minWidth: 0, gap: theme.space.xxs },
    head: {
      flexDirection: 'row',
      alignItems: 'center',
      flexWrap: 'wrap',
      gap: theme.space.sm,
    },
    meta: { ...theme.typography.caption, color: theme.color.textMuted },
    text: {
      ...theme.typography.description,
      color: theme.color.textMuted,
    },
  });
