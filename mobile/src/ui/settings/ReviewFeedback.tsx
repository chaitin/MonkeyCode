/**
 * [INPUT]: 依赖账号返回的审核结论、原始意见、单号与当前主题。
 * [OUTPUT]: 展示审核状态、送审范围、完整意见和可选中的单号。
 * [POS]: 手机资源目录、审核记录与草稿编辑器共用的审核详情。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import type { MemberResourceItem, MemberReview } from '@monkeyai/protocol/resource-reviews';
import { t } from '../../i18n';
import { Icon } from '../Icon';
import type { Theme } from '../theme';
import { useStyles, useTheme } from '../ThemeProvider';

export function ReviewFeedback({ status, reason, ticket, effective, submittedName }: {
  status: MemberReview['status']; reason: string; ticket?: string | null; effective?: boolean; submittedName?: string;
}) {
  const theme = useTheme(), styles = useStyles(makeStyles);
  const rejected = status === 'rejected', pending = status === 'pending';
  const ink = rejected ? theme.color.danger : pending ? theme.color.warning : theme.color.success;
  const backgroundColor = rejected ? theme.color.dangerBg : pending ? theme.color.warningBg : theme.color.successBg;
  return <View style={styles.feedback}>
    <View style={styles.line}><View style={[styles.badge, { backgroundColor }]}>
      <Icon name={rejected ? 'close' : pending ? 'clock' : 'check'} size={14} color={ink} />
      <Text style={[styles.badgeText, { color: ink }]}>{t('reviews.' + status)}</Text>
    </View>{effective !== undefined && <Text style={styles.label}>{t(effective ? 'reviews.revision' : 'reviews.firstPublication')}</Text>}</View>
    {submittedName && <Text style={styles.label}>{t('reviews.submittedName')} · {submittedName}</Text>}
    {reason.trim() ? <View style={styles.note}><Text style={styles.label}>{t('reviews.comment')}</Text><Text selectable style={styles.comment}>{reason}</Text></View>
      : rejected && <Text style={styles.label}>{t('reviews.noComment')}</Text>}
    {ticket && <View style={styles.line}><Text style={styles.label}>{t('reviews.ticket')}</Text><Text selectable style={styles.ticket}>{ticket}</Text></View>}
  </View>;
}

export function DraftFeedback({ draft, name }: { draft?: MemberResourceItem; name?: string }) {
  return draft?.status ? <ReviewFeedback status={draft.status} reason={draft.reason} ticket={draft.approvalId} effective={draft.effective}
    submittedName={draft.effective && name && name !== draft.name ? draft.name : undefined} /> : null;
}

const makeStyles = (theme: Theme) => StyleSheet.create({
  feedback: { alignSelf: 'stretch', minWidth: 0, gap: 6, marginVertical: 5 },
  line: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6 },
  badge: { flexDirection: 'row', alignItems: 'center', gap: 4, maxWidth: '100%', borderRadius: 14, paddingHorizontal: 8, paddingVertical: 2 },
  badgeText: { ...theme.typography.caption, flexShrink: 1 },
  label: { ...theme.typography.caption, color: theme.color.textMuted, flexShrink: 1 },
  ticket: { ...theme.typography.codeCaption, color: theme.color.textMuted, flexShrink: 1, writingDirection: 'ltr' },
  note: { borderStartWidth: 2, borderStartColor: theme.color.border, paddingStart: 8 },
  comment: { ...theme.typography.description, color: theme.color.text },
});
