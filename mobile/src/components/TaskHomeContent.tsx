/** Brand, space-aware recent tasks and illustrated suggestions for the new conversation screen. */
import React, { useEffect, useMemo, useState } from 'react';
import {
  AppState,
  Image,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import type { SessionStatus, SessionSummary } from '../types';
import { getHomeGreeting, recentHomeTasks } from '../lib/task-home';
import { OEM } from '../oem';
import {
  LAUNCH_RECOMMENDATIONS,
  chooseHomeRecommendations,
} from '../lib/task-home-recommendations';
import { relativeTime } from '../lib/time';
import { t } from '../i18n';
import { archiveScopeFor } from '../store/devices';
import { useUnreadTasks } from '../store/task-reads';
import { useTaskAttention } from '../store/attention';
import { HapticPressable } from '../ui/HapticPressable';
import { Icon, type IconName } from '../ui/Icon';
import { useStyles, useTheme } from '../ui/ThemeProvider';
import type { Theme } from '../ui/theme';
import { ActivityGlyph } from './ActivityGlyph';
import Animated, {
  Easing,
  FadeIn,
  FadeOut,
  LinearTransition,
} from 'react-native-reanimated';
import { useMotionReduced } from '../ui/motion';

const HOME_LAYOUT = LinearTransition.duration(240).easing(Easing.linear);
const HOME_ENTER = FadeIn.duration(160).easing(Easing.linear);
const HOME_EXIT = FadeOut.duration(160).easing(Easing.linear);
const homeLogo = OEM?.hasBrandLogo ? require('@oem/home-logo') : null;
const logoSize = homeLogo && Image.resolveAssetSource(homeLogo);

const covers = {
  report: require('../../assets/task-covers/report.jpg'),
  travel: require('../../assets/task-covers/travel.jpg'),
  data: require('../../assets/task-covers/data.jpg'),
};
/** 状态文案要跟着语言走，所以是函数而不是常量表。 */
const statusText: Record<SessionStatus, () => string> = {
  created: () => t('home.statusCreated'),
  running: () => t('home.statusRunning'),
  idle: () => t('home.statusIdle'),
  interrupted: () => t('home.statusInterrupted'),
  error: () => t('home.statusError'),
};
const statusIcon: Record<SessionStatus, IconName> = {
  created: 'circle',
  running: 'retry',
  idle: 'check',
  interrupted: 'stop',
  error: 'close',
};

export function TaskHomeContent({
  machineId,
  sessions,
  expanded,
  availableHeight,
  hasDraft,
  disabled,
  onChoosePrompt,
  onOpenSession,
}: {
  machineId: string;
  sessions: readonly SessionSummary[];
  expanded: boolean;
  /** Actual welcome viewport after subtracting the navigation/safe-area inset. */
  availableHeight?: number;
  hasDraft: boolean;
  disabled: boolean;
  onChoosePrompt(prompt: string): void;
  onOpenSession(id: string, cwd: string, title?: string): void;
}) {
  const theme = useTheme();
  const styles = useStyles(makeStyles);
  const reduced = useMotionReduced();
  /*
    未读只用来标注，不参与排序：它表示「我有没有看过」，
    不该把一条早就结束的任务顶到刚聊过的任务前面（那会让列表随 delta 跳动）。
  */
  const unread = useUnreadTasks(archiveScopeFor(machineId), sessions);
  const waiting = useTaskAttention(machineId);
  const [now, setNow] = useState(Date.now);
  const [recommendations, setRecommendations] = useState(
    LAUNCH_RECOMMENDATIONS,
  );
  const [brandHeight, setBrandHeight] = useState<number>();
  const [recentHeaderHeight, setRecentHeaderHeight] = useState<number>();
  const [recentRowHeight, setRecentRowHeight] = useState<number>();
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    const subscription = AppState.addEventListener('change', state => {
      if (state === 'active') setNow(Date.now());
    });
    return () => {
      clearInterval(timer);
      subscription.remove();
    };
  }, []);
  const recent = useMemo(
    () => recentHomeTasks(sessions, Math.max(now, Date.now())),
    [sessions, now],
  );
  const availableRows =
    availableHeight === undefined ||
    brandHeight === undefined ||
    recentHeaderHeight === undefined ||
    recentRowHeight === undefined
      ? 5
      : Math.max(
          0,
          Math.floor(
            (availableHeight -
              brandHeight -
              theme.space.lg * 2 -
              recentHeaderHeight -
              theme.space.sm -
              theme.space.lg -
              theme.space.md) /
              recentRowHeight,
          ),
        );
  const greeting = getHomeGreeting(now);
  const showRecent = availableRows >= 3;
  const visibleRecent = recent.slice(0, showRecent ? availableRows : 3);
  return (
    <>
      <View testID="new-task-brand" style={styles.brand}>
        <Animated.View
          testID="new-task-brand-content"
          layout={reduced ? undefined : HOME_LAYOUT}
          style={styles.brandContent}
          onLayout={event => {
            const height = event.nativeEvent.layout.height;
            if (Number.isFinite(height) && height > 0) setBrandHeight(height);
          }}
        >
          <Image
            source={homeLogo ?? require('../../assets/splash-icon.png')}
            resizeMode="contain"
            style={logoSize ? [styles.wordmark, { width: logoSize.width, height: undefined, aspectRatio: logoSize.width / logoSize.height }] : styles.logo}
            accessible={false}
          />
          <Text testID="new-task-headline" style={styles.title}>
            {greeting.headline}
          </Text>
          <Text testID="new-task-subtitle" style={styles.subtitle}>
            {greeting.subtitle}
          </Text>
        </Animated.View>
      </View>
      {recent.length ? (
        <Animated.View
          testID={showRecent ? 'new-task-recent' : 'new-task-recent-hidden'}
          layout={reduced ? undefined : HOME_LAYOUT}
          style={[styles.discovery, !showRecent && styles.recentHidden]}
          pointerEvents={showRecent ? 'auto' : 'none'}
          accessibilityElementsHidden={!showRecent}
          importantForAccessibility={
            showRecent ? 'auto' : 'no-hide-descendants'
          }
        >
          {/* Keep natural measurements when hidden so task/font/width changes can restore the block. */}
          <View
            testID="new-task-recent-content"
            style={[styles.discoveryBody, !showRecent && styles.recentMeasure]}
          >
            <Text
              testID="new-task-recent-heading"
              style={styles.section}
              onLayout={event => {
                const height = event.nativeEvent.layout.height;
                if (Number.isFinite(height) && height > 0)
                  setRecentHeaderHeight(height);
              }}
            >
              {t('home.recentTasks')}
            </Text>
            {visibleRecent.map((task, index) => {
              const isUnread = unread.has(task.sessionId);
              // 本地集合覆盖"打开过"，摘要字段覆盖"冷启动／从没打开过"
              const pending =
                waiting.has(task.sessionId) || Boolean(task.pendingInteraction);
              const title = task.title?.trim() || t('home.untitledTask');
              const status = pending
                ? t('home.awaitingConfirm')
                : statusText[task.status]();
              const meta = [
                status,
                relativeTime(task.updatedAt, now),
                isUnread ? t('home.unread') : '',
              ]
                .filter(Boolean)
                .join(' · ');
              return (
                <HapticPressable
                  key={task.sessionId}
                  testID={`new-task-recent-${task.sessionId}`}
                  accessibilityRole="button"
                  accessibilityLabel={t('vx.continueTask', { title, meta })}
                  disabled={disabled}
                  onPress={() => onOpenSession(task.sessionId, task.cwd, title)}
                  style={styles.recentRow}
                  onLayout={
                    index === 0
                      ? event => {
                          const height = event.nativeEvent.layout.height;
                          if (Number.isFinite(height) && height > 0)
                            setRecentRowHeight(height);
                        }
                      : undefined
                  }
                >
                  <View style={styles.taskIcon}>
                    {!pending && task.status === 'running' ? (
                      <ActivityGlyph active={showRecent} />
                    ) : (
                      <Icon
                        name={pending ? 'shield' : statusIcon[task.status]}
                        size={18}
                        color={
                          isUnread || pending
                            ? theme.color.primary
                            : theme.color.textMuted
                        }
                      />
                    )}
                  </View>
                  <View style={styles.taskCopy}>
                    <View style={styles.taskTitleRow}>
                      <Text numberOfLines={1} style={styles.taskTitle}>
                        {title}
                      </Text>
                      {isUnread ? (
                        <View
                          testID={`new-task-unread-${task.sessionId}`}
                          style={styles.unreadDot}
                        />
                      ) : null}
                    </View>
                    <Text
                      numberOfLines={1}
                      style={[
                        styles.taskMeta,
                        (isUnread || pending) && styles.unreadText,
                      ]}
                    >
                      {meta}
                    </Text>
                  </View>
                  <Icon
                    name="chevron-right"
                    size={14}
                    color={theme.color.textFaint}
                  />
                </HapticPressable>
              );
            })}
          </View>
        </Animated.View>
      ) : !expanded && !hasDraft ? (
        <Animated.View
          testID="new-task-recommendations"
          layout={reduced ? undefined : HOME_LAYOUT}
          entering={reduced ? undefined : HOME_ENTER}
          exiting={reduced ? undefined : HOME_EXIT}
          style={[styles.discovery, styles.discoveryBody]}
        >
          <View style={styles.sectionRow}>
            <Text style={styles.section}>{t('home.suggestions')}</Text>
            <HapticPressable
              testID="new-task-shuffle"
              accessibilityRole="button"
              accessibilityLabel={t('home.shuffleRecommendations')}
              disabled={disabled}
              onPress={() => setRecommendations(chooseHomeRecommendations())}
              style={styles.shuffle}
            >
              <Icon name="retry" size={13} color={theme.color.textMuted} />
              <Text style={styles.shuffleText}>{t('home.shuffle')}</Text>
            </HapticPressable>
          </View>
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            keyboardShouldPersistTaps="handled"
            contentContainerStyle={styles.cards}
          >
            {recommendations.map(task => (
              <HapticPressable
                key={task.id}
                testID={`new-task-recommendation-${task.id}`}
                accessibilityRole="button"
                accessibilityLabel={task.title}
                accessibilityHint={t('home.fillDraft')}
                disabled={disabled}
                onPress={() => onChoosePrompt(task.prompt)}
                style={styles.card}
              >
                <View style={styles.cover}>
                  <Image
                    source={covers[task.cover]}
                    style={styles.coverImage}
                    accessible={false}
                  />
                  <View style={styles.category}>
                    <Text style={styles.categoryText}>{task.category}</Text>
                  </View>
                </View>
                <Text numberOfLines={2} style={styles.cardTitle}>
                  {task.title}
                </Text>
              </HapticPressable>
            ))}
          </ScrollView>
        </Animated.View>
      ) : null}
    </>
  );
}

const makeStyles = (theme: Theme) =>
  StyleSheet.create({
    brand: {
      flexGrow: 1,
      flexShrink: 0,
      justifyContent: 'center',
      paddingVertical: theme.space.lg,
      paddingHorizontal: theme.space.lg,
    },
    brandContent: { gap: theme.space.gap },
    wordmark: { alignSelf: 'flex-start', maxWidth: '100%', marginBottom: theme.space.xs },
    logo: {
      width: 48 * theme.scale,
      height: 48 * theme.scale,
      borderRadius: theme.radius.lg,
      marginBottom: theme.space.xs,
    },
    title: { ...theme.typography.title, color: theme.color.text },
    subtitle: { ...theme.typography.description, color: theme.color.textMuted },
    discovery: {
      marginTop: 'auto',
      flexShrink: 0,
    },
    discoveryBody: {
      paddingTop: theme.space.lg,
      paddingBottom: theme.space.md,
    },
    recentHidden: { height: 0, overflow: 'hidden' },
    recentMeasure: { position: 'absolute', top: 0, left: 0, right: 0 },
    section: {
      ...theme.typography.section,
      color: theme.color.text,
      marginHorizontal: theme.space.lg,
      marginBottom: theme.space.sm,
    },
    sectionRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingRight: theme.space.lg,
    },
    recentRow: {
      minHeight: 58 * theme.scale,
      marginHorizontal: theme.space.lg,
      paddingVertical: theme.space.sm,
      flexDirection: 'row',
      alignItems: 'center',
      gap: theme.space.sm,
      borderBottomWidth: theme.hairline,
      borderBottomColor: theme.color.border,
    },
    taskIcon: { width: 26 * theme.scale, alignItems: 'center' },
    taskCopy: { flex: 1, minWidth: 0, gap: theme.space.xxs },
    taskTitleRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: theme.space.sm,
    },
    taskTitle: {
      ...theme.typography.description,
      color: theme.color.text,
      flexShrink: 1,
    },
    taskMeta: { ...theme.typography.caption, color: theme.color.textMuted },
    unreadDot: {
      width: 5 * theme.scale,
      height: 5 * theme.scale,
      borderRadius: theme.radius.pill,
      backgroundColor: theme.color.primary,
    },
    unreadText: { color: theme.color.primary },
    shuffle: {
      minHeight: 44,
      flexDirection: 'row',
      alignItems: 'center',
      gap: theme.space.xs,
      paddingLeft: theme.space.sm,
      marginBottom: theme.space.sm,
    },
    shuffleText: { ...theme.typography.caption, color: theme.color.textMuted },
    cards: { gap: theme.space.gap, paddingHorizontal: theme.space.lg },
    card: { width: 152 * theme.scale, gap: theme.space.sm },
    cover: {
      height: 92 * theme.scale,
      borderRadius: theme.radius.lg,
      overflow: 'hidden',
      backgroundColor: theme.color.card,
    },
    coverImage: { width: '100%', height: '100%' },
    category: {
      position: 'absolute',
      top: theme.space.sm,
      left: theme.space.sm,
      paddingHorizontal: theme.space.sm,
      paddingVertical: theme.space.xxs,
      borderRadius: theme.radius.sm,
      backgroundColor: theme.color.card,
    },
    categoryText: {
      ...theme.typography.caption,
      color: theme.color.textSecondary,
    },
    cardTitle: {
      ...theme.typography.description,
      color: theme.color.text,
      paddingHorizontal: theme.space.xxs,
    },
  });
