/**
 * [INPUT]: React Native text types and the app's display scale.
 * [OUTPUT]: Complete, semantic text styles shared by every mobile screen.
 * [POS]: The only source of product font size, weight, line height and tracking.
 * [PROTOCOL]: Classify by purpose; document new roles in docs/TYPOGRAPHY.md.
 */
import { Platform, type TextStyle } from 'react-native';
import { MIN_FONT_SIZE } from './scale';

/** iOS needs a concrete family; the generic name otherwise falls back to proportional text. */
export const monoFont = Platform.OS === 'ios' ? 'Menlo' : 'monospace';

export function createTypography(scale: number) {
  const scaled = (value: number) =>
    Math.max(MIN_FONT_SIZE, Math.round(value * scale * 2) / 2);
  const text = (
    size: number,
    height: number,
    weight: NonNullable<TextStyle['fontWeight']> = '400',
    tracking = 0,
    monospace = false,
  ) => ({
    fontSize: scaled(size),
    lineHeight: scaled(height),
    fontWeight: weight,
    letterSpacing: tracking * scale,
    fontFamily: monospace ? monoFont : undefined,
  });

  const input = text(17, 24);
  // Sidebar task rows retain the compact 90% scale without resizing controls.
  const compactText = (...args: Parameters<typeof text>) => {
    const original = text(...args);
    return {
      ...original,
      fontSize: Math.max(MIN_FONT_SIZE, original.fontSize * 0.9),
      lineHeight: Math.max(MIN_FONT_SIZE, original.lineHeight * 0.9),
      letterSpacing: original.letterSpacing * 0.9,
    };
  };
  // Conversation copy uses a larger face and more leading for long-form reading.
  const messageText = (...args: Parameters<typeof text>) => {
    const original = text(...args);
    return {
      ...original,
      fontSize: Math.max(MIN_FONT_SIZE, original.fontSize * 0.95),
      lineHeight: Math.max(MIN_FONT_SIZE, original.lineHeight * 1.04),
      letterSpacing: original.letterSpacing * 0.95,
    };
  };
  // CSS reference: 0.9rem at a 16pt root, with the app's display scale applied.
  const code = {
    ...text(16 * 0.9, 21, '400', 0, true),
    fontSize: Math.max(MIN_FONT_SIZE, 16 * 0.9 * scale),
  };
  return {
    display: text(28, 34, '600', -0.3),
    title: text(22, 28, '600', -0.2),
    pairingCode: text(30, 38, '600', 2, true),
    subheading: text(20, 26, '600'),
    navigation: text(17, 24, '600'),
    body: text(17, 25),
    bodyHeading: text(17, 25, '600'),
    messageBody: messageText(17, 25),
    messageHeading: messageText(17, 25, '600'),
    messageTitle: messageText(22, 28, '700', -0.2),
    messageSubheading: messageText(20, 26, '600'),
    messageTable: messageText(14, 20),
    messageEmphasis: { fontWeight: '700' as const },
    sidebarTaskTitle: compactText(16, 22),
    sidebarTaskMeta: compactText(12, 18),
    listTitle: text(16, 22),
    label: text(16, 22, '500'),
    section: text(14, 20, '600'),
    /** 分组名需要比任务行更抢眼时用；同尺寸、提到 700。 */
    sectionStrong: text(14, 20, '700'),
    description: text(14, 20),
    caption: {
      ...text(12, 18),
      fontVariant: ['tabular-nums'] as TextStyle['fontVariant'],
    },
    input,
    // UITextField centers its own font metrics; paragraph leading lowers its baseline.
    inputSingleLine: { ...input, lineHeight: undefined },
    inputCompact: { ...text(16, 22), lineHeight: undefined },
    code,
    codeCaption: text(12, 18, '400', 0, true),
    // Line numbers must share the code row's leading, even at different font sizes.
    codeGutter: text(12, 21, '400', 0, true),
    terminalInput: { ...code, lineHeight: undefined },
    // Matches the noninteractive native iOS launch screen during its handoff.
    startupCaption: text(10, 14),
    // Inline/selected text inherits its parent's size and leading.
    emphasis: { fontWeight: '600' as const },
    italic: { fontStyle: 'italic' as const },
    strike: { textDecorationLine: 'line-through' as const },
    monospace: { fontFamily: monoFont },
    codeEmphasis: { fontFamily: monoFont, fontWeight: '600' as const },
    inlineCode: { fontFamily: monoFont, fontSize: code.fontSize },
  };
}

export type Typography = ReturnType<typeof createTypography>;
export type TextRole = keyof Typography;
export const typography = createTypography(1);
