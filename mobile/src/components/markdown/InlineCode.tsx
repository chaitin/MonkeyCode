/** Theme-accented monospace code inherits the surrounding native text baseline. */
import React from 'react';
import { Text, type TextStyle } from 'react-native';
import { useTheme } from '../../ui/ThemeProvider';

export function InlineCode({
  content,
  textStyle,
}: {
  content: string;
  textStyle: TextStyle;
}) {
  const theme = useTheme();
  return (
    <Text
      testID="markdown-inline-code"
      selectable
      style={[
        textStyle,
        theme.typography.inlineCode,
        { color: theme.color.primary },
      ]}
    >
      {content}
    </Text>
  );
}
