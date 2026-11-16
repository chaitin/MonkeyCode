/**
 * [INPUT]: 依赖主题 token、图标与待回答的审批/提问数据。
 * [OUTPUT]: 对话流里的内联交互卡片：审批选项、提问（含多选）、提交与放弃、已答回执。
 * [POS]: 审批与提问的唯一交互点；直接长在消息列表末尾，不弹窗、不遮住对话上下文。
 * [PROTOCOL]: 应答走 src/store/chat.ts 的 settleInteraction（关闭原 JSON-RPC + answer 方法）。
 */

import React, { useCallback, useRef, useState } from 'react';
import { Keyboard, StyleSheet, Text, View, type TextInput } from 'react-native';
import { HapticPressable } from '../ui/HapticPressable';
import { SettingsInput } from '../ui/settings/controls';

import type { PermissionRequest, QuestionRequest } from '../types';
import { Icon } from '../ui/Icon';
import { type Theme } from '../ui/theme';
import { useStyles, useTheme } from '../ui/ThemeProvider';
import { t } from '../i18n';

export interface PermissionCardProps {
  request: PermissionRequest;
  onAnswer(optionId: string): void;
  /** 用户主动放弃（「暂不处理」） */
  onCancel(): void;
}

export interface QuestionCardProps {
  request: QuestionRequest;
  onAnswer(
    answers: { header: string; question: string; selected: string[] }[],
  ): void;
  onCancel(): void;
}

/** 已回答后的回执；ChatScreen 留三秒供用户确认，然后自动移除。 */
export type AnsweredInteraction =
  | { kind: 'permission'; title: string; choice: string; rejected: boolean }
  | { kind: 'question'; answers: { header: string; selected: string[] }[] }
  | { kind: 'dismissed' };

/**
 * 交互卡片的统一外壳。
 *
 * 与消息列表同宽、按 card 底色分层，不加边框：
 * 它读起来应该是「对话里的一个块」，而不是浮在界面上的一个对话框。
 */
function CardShell({
  tag,
  testID,
  children,
}: {
  /** 顶部那行小标签；问题卡不画——它下面紧跟着题面，再标一次是重复 */
  tag?: string;
  testID: string;
  children: React.ReactNode;
}): React.JSX.Element {
  const styles = useStyles(makeStyles);
  return (
    <View style={styles.card} testID={testID}>
      {tag ? (
        <View style={styles.head}>
          <View style={styles.dot} />
          <Text style={styles.tag}>{tag}</Text>
        </View>
      ) : null}
      {children}
    </View>
  );
}

/**
 * 审批卡片。
 *
 * 选项按服务端给的顺序展示，不自作主张排序：
 * 「总是允许」通常排在「仅本次」之后，顺序代表推荐程度。
 * 点一项即应答——审批只有一个决定，再加一次「提交」只是多一步。
 */
export function PermissionCard({
  request,
  onAnswer,
  onCancel,
}: PermissionCardProps): React.JSX.Element {
  const styles = useStyles(makeStyles);
  const title = request.toolCall.title?.trim();

  return (
    <CardShell tag={t('c2.needConfirmation')} testID="permission-card">
      <Text style={styles.title} numberOfLines={3}>
        {title || request.toolCall.toolCallId || t('chat.untitledAction')}
      </Text>
      <Text style={styles.hint}>
        {t('vx.agentWantsAction')}
      </Text>

      <View style={styles.actions}>
        {request.options.map(option => {
          const destructive =
            option.kind === 'reject_once' || option.kind === 'reject_always';
          const primary = option.kind === 'allow_once';
          const forever = option.kind.endsWith('_always');
          return (
            <HapticPressable
              key={option.optionId}
              accessibilityRole="button"
              testID={`permission-option-${option.optionId}`}
              onPress={() => onAnswer(option.optionId)}
              style={({ pressed }) => [
                styles.option,
                primary && styles.optionPrimary,
                destructive && styles.optionDanger,
                pressed && styles.pressed,
              ]}
            >
              <Text
                style={[
                  styles.optionText,
                  primary && styles.optionTextOnPrimary,
                  destructive && styles.optionTextOnDanger,
                ]}
              >
                {option.name}
              </Text>
              {forever ? (
                // 「总是允许/总是拒绝」影响后续所有同类操作，单独标出来
                <Text
                  style={[
                    styles.optionTag,
                    primary && styles.optionTextOnPrimary,
                    destructive && styles.optionTextOnDanger,
                  ]}
                >
                  {t('vx.dontAskAgain')}
                </Text>
              ) : null}
            </HapticPressable>
          );
        })}
      </View>

      <HapticPressable
        accessibilityRole="button"
        testID="permission-cancel"
        onPress={onCancel}
        style={({ pressed }) => [styles.cancel, pressed && styles.pressed]}
      >
        <Text style={styles.cancelText}>{t('c2.skipForNow')}</Text>
      </HapticPressable>
    </CardShell>
  );
}

/**
 * 提问卡片。
 *
 * 每题按 multiSelect 决定单选或多选：
 * - 单选：点一项即替换该题的选择。
 * - 多选：点一项切换它是否选中，可以选多个再一起提交。
 *
 * 只有一道单选题目时点选即提交——这是最常见的形状（AskUserQuestion
 * 通常只问一道题），再多按一次「提交」没有信息量。多题或多选才出现提交按钮，
 * 那时确实需要一个「都选好了」的确认动作。
 */
export function QuestionCard({
  request,
  ...props
}: QuestionCardProps): React.JSX.Element {
  return (
    <QuestionForm
      key={`${request.sessionId}:${request.requestId}:${request.interactionVersion}`}
      request={request}
      {...props}
    />
  );
}

function QuestionForm({
  request,
  onAnswer,
  onCancel,
}: QuestionCardProps): React.JSX.Element {
  const theme = useTheme();
  const styles = useStyles(makeStyles);
  /** index → 已选中的 label 列表 */
  const [selected, setSelected] = useState<Record<number, string[]>>({});
  const [custom, setCustom] = useState<Record<number, string>>({});
  const [other, setOther] = useState<Record<number, boolean>>({});
  const inputs = useRef<Record<number, TextInput | null>>({});
  const finishEditing = useCallback(() => {
    Object.values(inputs.current).forEach(input => input?.blur());
    Keyboard.dismiss();
  }, []);

  const singleShot =
    request.questions.length === 1 &&
    !request.questions[0].multiSelect &&
    !other[0];

  const allAnswered = request.questions.every((_, index) =>
    other[index]
      ? Boolean(custom[index]?.trim())
      : (selected[index] ?? []).length > 0,
  );

  const emit = useCallback(
    (picked: Record<number, string[]>) => {
      finishEditing();
      onAnswer(
        request.questions.map((question, index) => ({
          header: question.header,
          question: question.question,
          selected: other[index]
            ? [
                ...(question.multiSelect ? picked[index] ?? [] : []),
                custom[index].trim(),
              ]
            : picked[index] ?? [],
        })),
      );
    },
    [custom, other, onAnswer, request.questions, finishEditing],
  );

  const pick = useCallback(
    (index: number, label: string, multi: boolean) => {
      if (!multi) {
        setOther(previous => ({ ...previous, [index]: false }));
        // 单选：直接替换这一题的选择。用当前表算，不依赖异步的 setState 结果
        const picked: Record<number, string[]> = {
          ...selected,
          [index]: [label],
        };
        setSelected(picked);
        // 单题单选：这一下就是完整答案，直接交出去
        if (request.questions.length === 1) {
          finishEditing();
          onAnswer([
            {
              header: request.questions[0].header,
              question: request.questions[0].question,
              selected: [label],
            },
          ]);
        }
        return;
      }

      /*
        多选走函数式更新。

        连点几项时两次点击可能落在同一批更新里，读闭包里的 selected
        会丢掉前一次选择（实测：连点 A、B 只剩 B）。函数式更新拿的是
        最新值，连点也能正确累加。
      */
      setSelected(prev => {
        const current = prev[index] ?? [];
        const next = current.includes(label)
          ? current.filter(item => item !== label)
          : [...current, label];
        const picked: Record<number, string[]> = { ...prev };
        // 多选全取消后把这一题从表里删掉，保持「未作答」的语义
        if (next.length === 0) delete picked[index];
        else picked[index] = next;
        return picked;
      });
    },
    [onAnswer, request.questions, selected, finishEditing],
  );

  return (
    <CardShell testID="question-card">
      {request.questions.map((question, index) => {
        const picked = selected[index] ?? [];
        return (
          <View
            key={`${question.header}-${index}`}
            /*
              第一题不再加上边距：卡片顶部那行标签去掉后，
              它自己的 marginTop 会和卡片的 padding 叠成一条空带。
            */
            style={[styles.question, index === 0 && styles.questionFirst]}
          >
            <View style={styles.questionHead}>
              <Text style={styles.questionHeader}>
                {question.header || t('chat.questionIndex', { index: index + 1 })}
              </Text>
              {question.multiSelect ? (
                <Text style={styles.questionBadge}>{t('c2.multiSelect')}</Text>
              ) : null}
            </View>
            <Text style={styles.questionText}>{question.question}</Text>
            <View style={styles.actions}>
              {question.options.map(option => {
                const active = picked.includes(option.label);
                return (
                  <HapticPressable
                    key={option.label}
                    accessibilityRole={
                      question.multiSelect ? 'checkbox' : 'radio'
                    }
                    accessibilityState={{ checked: active }}
                    testID={`question-option-${index}-${option.label}`}
                    onPress={() =>
                      pick(index, option.label, question.multiSelect)
                    }
                    style={({ pressed }) => [
                      styles.option,
                      styles.choice,
                      active && styles.optionPrimary,
                      pressed && styles.pressed,
                    ]}
                  >
                    <View style={styles.choiceBody}>
                      <Text
                        style={[
                          styles.optionText,
                          active && styles.optionTextOnPrimary,
                        ]}
                      >
                        {option.label}
                      </Text>
                      {option.description ? (
                        <Text
                          style={[
                            styles.optionHint,
                            active && styles.optionTextOnPrimary,
                          ]}
                        >
                          {option.description}
                        </Text>
                      ) : null}
                    </View>
                    {active ? (
                      <Icon
                        name="check"
                        size={14}
                        color={theme.color.primaryForeground}
                      />
                    ) : null}
                  </HapticPressable>
                );
              })}
              <HapticPressable
                testID={`question-other-${index}`}
                accessibilityRole={question.multiSelect ? 'checkbox' : 'radio'}
                accessibilityState={{ checked: Boolean(other[index]) }}
                onPress={() =>
                  setOther(previous => ({
                    ...previous,
                    [index]: !previous[index],
                  }))
                }
                style={[
                  styles.option,
                  styles.choice,
                  other[index] && styles.optionPrimary,
                ]}
              >
                <Text
                  style={[
                    styles.optionText,
                    other[index] && styles.optionTextOnPrimary,
                  ]}
                >
                  {t('vx.other')}
                </Text>
              </HapticPressable>
              {other[index] ? (
                <SettingsInput
                  ref={node => {
                    inputs.current[index] = node;
                  }}
                  testID={`question-other-input-${index}`}
                  accessibilityLabel={t('uiX.otherAnswer', {
                    label:
                      question.header ||
                      t('chat.questionIndex', { index: index + 1 }),
                  })}
                  placeholder={t('c2.customAnswerPlaceholder')}
                  multiline
                  value={custom[index] ?? ''}
                  onChangeText={text =>
                    setCustom(previous => ({ ...previous, [index]: text }))
                  }
                />
              ) : null}
            </View>
          </View>
        );
      })}

      {singleShot ? null : (
        <HapticPressable
          accessibilityRole="button"
          accessibilityState={{ disabled: !allAnswered }}
          testID="question-submit"
          disabled={!allAnswered}
          onPress={() => {
            if (allAnswered) emit(selected);
          }}
          style={({ pressed }) => [
            styles.submit,
            !allAnswered && styles.submitDisabled,
            pressed && styles.pressed,
          ]}
        >
          <Text
            style={[
              styles.submitText,
              !allAnswered && styles.submitTextDisabled,
            ]}
          >
            {allAnswered ? t('chat.submitAnswer') : t('chat.selectOneEach')}
          </Text>
        </HapticPressable>
      )}

      <HapticPressable
        accessibilityRole="button"
        testID="question-cancel"
        onPress={() => {
          finishEditing();
          onCancel();
        }}
        style={({ pressed }) => [styles.cancel, pressed && styles.pressed]}
      >
        <Text style={styles.cancelText}>{t('c2.skipForNow')}</Text>
      </HapticPressable>
    </CardShell>
  );
}

/**
 * 已答回执。
 *
 * 留三秒显示用户刚才的选择；生命周期由 ChatScreen 按任务隔离管理。
 */
export function AnsweredCard({
  answered,
}: {
  answered: AnsweredInteraction;
}): React.JSX.Element {
  const styles = useStyles(makeStyles);

  if (answered.kind === 'dismissed') {
    return (
      <CardShell tag={t('c2.skipped')} testID="interaction-answered">
        <Text style={styles.hint}>
          {t('vx.skippedHint')}
        </Text>
      </CardShell>
    );
  }

  return (
    <CardShell tag={t('c2.answered')} testID="interaction-answered">
      {answered.kind === 'permission' ? (
        <>
          <Text style={styles.title} numberOfLines={2}>
            {answered.title}
          </Text>
          <Text style={styles.answer}>
            {answered.rejected ? t('chat.rejected') : t('chat.allowed')} ·{' '}
            {answered.choice}
          </Text>
        </>
      ) : (
        answered.answers.map((item, index) => (
          <View key={`${item.header}-${index}`} style={styles.answeredRow}>
            {item.header ? (
              <Text style={styles.questionHeader}>{item.header}</Text>
            ) : null}
            <Text style={styles.answer}>{item.selected.join('、')}</Text>
          </View>
        ))
      )}
    </CardShell>
  );
}

const makeStyles = (theme: Theme) =>
  StyleSheet.create({
    card: {
      marginHorizontal: theme.space.md,
      marginTop: theme.space.md,
      padding: theme.space.md,
      borderRadius: theme.radius.card,
      backgroundColor: theme.color.card,
    },
    head: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: theme.space.sm - 2,
      marginBottom: theme.space.sm + 2,
    },
    /* 与消息流里的「已思考」小圆点同款，读成同一套标记 */
    dot: {
      width: 6,
      height: 6,
      borderRadius: theme.radius.pill,
      backgroundColor: theme.color.warning,
    },
    tag: {
      ...theme.typography.section,
      color: theme.color.textMuted,
    },
    title: {
      ...theme.typography.label,
      color: theme.color.text,
    },
    hint: {
      marginTop: theme.space.xs + 1,
      ...theme.typography.description,
      color: theme.color.textMuted,
    },
    question: { marginTop: theme.space.md },
    questionFirst: { marginTop: 0 },
    questionHead: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
    },
    questionHeader: {
      ...theme.typography.section,
      color: theme.color.textMuted,
    },
    questionBadge: {
      ...theme.typography.caption,
      color: theme.color.textFaint,
    },
    questionText: {
      marginTop: theme.space.xs,
      ...theme.typography.listTitle,
      color: theme.color.text,
    },
    actions: { marginTop: theme.space.gap - 2, gap: theme.space.sm },
    option: {
      paddingVertical: theme.space.gap - 1,
      paddingHorizontal: theme.space.gap + 2,
      borderRadius: theme.radius.lg,
      backgroundColor: theme.color.cardPressed,
    },
    choice: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: theme.space.gap,
    },
    choiceBody: { flex: 1, minWidth: 0 },
    optionPrimary: { backgroundColor: theme.color.primary },
    /*
      拒绝选项用危险色的淡底而不是整块红：
      卡片里出现大面积红会读成「出错了」，淡底 + 危险色文字既区分开又不喧宾夺主。
    */
    optionDanger: { backgroundColor: theme.color.dangerBg },
    optionText: {
      ...theme.typography.listTitle,
      color: theme.color.text,
    },
    /* 主色按钮上的字走 primaryForeground：深色主题的主色是近白 */
    optionTextOnPrimary: { color: theme.color.primaryForeground },
    optionTextOnDanger: { color: theme.color.danger },
    optionTag: {
      marginTop: 2,
      ...theme.typography.caption,
      color: theme.color.textMuted,
    },
    optionHint: {
      marginTop: 3,
      ...theme.typography.description,
      color: theme.color.textMuted,
    },
    submit: {
      marginTop: theme.space.md,
      paddingVertical: theme.space.gap + 1,
      borderRadius: theme.radius.lg,
      alignItems: 'center',
      backgroundColor: theme.color.primary,
    },
    submitDisabled: { backgroundColor: theme.color.cardPressed },
    submitText: {
      ...theme.typography.label,
      color: theme.color.primaryForeground,
    },
    submitTextDisabled: { color: theme.color.textFaint },
    cancel: {
      marginTop: theme.space.sm - 2,
      paddingVertical: theme.space.sm,
      alignItems: 'center',
    },
    cancelText: {
      ...theme.typography.label,
      color: theme.color.textMuted,
    },
    answeredRow: { marginTop: theme.space.sm },
    answer: {
      marginTop: 2,
      ...theme.typography.description,
      color: theme.color.text,
    },
    pressed: { opacity: 0.82 },
  });
