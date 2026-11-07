/** HeroUI resource-loading indicator shared by catalog pages and refresh actions. */
import React from 'react';
import { Spinner } from 'heroui-native/spinner';
import { useTheme } from '../ThemeProvider';
export function ResourceLoading({ small = false }: { small?: boolean }) {
  const theme = useTheme();
  return (
    <Spinner
      accessibilityLabel="正在读取资源"
      size={small ? 'sm' : 'md'}
      color={theme.color.primary}
    />
  );
}
