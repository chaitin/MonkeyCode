/**
 * [INPUT]: React Native text types and the app's display scale.
 * [OUTPUT]: Complete, semantic text styles shared by every mobile screen.
 * [POS]: The only source of product font size, weight, line height and tracking.
 * [PROTOCOL]: Classify by purpose; document new roles in docs/TYPOGRAPHY.md.
 */
import type { TextStyle } from 'react-native';
import { MIN_FONT_SIZE } from './scale';

/** System monospace; CJK characters use the platform's normal fallback. */
export const monoFont = 'monospace';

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
  return {
    display: text(28, 34, '600', -0.3),
    title: text(22, 28, '600', -0.2),
    pairingCode: text(30, 38, '600', 2, true),
    subheading: text(20, 26, '600'),
    navigation: text(17, 24, '600'),
    body: text(17, 25),
    bodyHeading: text(17, 25, '600'),
    listTitle: text(16, 22),
    label: text(16, 22, '500'),
    section: text(14, 20, '600'),
    description: text(14, 20),
    caption: {
      ...text(12, 18),
      fontVariant: ['tabular-nums'] as TextStyle['fontVariant'],
    },
    input,
    // UITextField centers its own font metrics; paragraph leading lowers its baseline.
    inputSingleLine: { ...input, lineHeight: undefined },
    inputCompact: { ...text(16, 22), lineHeight: undefined },
    code: text(14, 21, '400', 0, true),
    codeCaption: text(12, 18, '400', 0, true),
    // Line numbers must share the code row's leading, even at different font sizes.
    codeGutter: text(12, 21, '400', 0, true),
    terminalInput: { ...text(14, 21, '400', 0, true), lineHeight: undefined },
    // Matches the noninteractive native iOS launch screen during its handoff.
    startupCaption: text(10, 14),
    // Inline/selected text inherits its parent's size and leading.
    emphasis: { fontWeight: '600' as const },
    monospace: { fontFamily: monoFont },
    codeEmphasis: { fontFamily: monoFont, fontWeight: '600' as const },
    inlineCode: { fontFamily: monoFont },
  };
}

export type Typography = ReturnType<typeof createTypography>;
export type TextRole = keyof Typography;
export const typography = createTypography(1);
