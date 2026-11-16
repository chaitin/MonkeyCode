/** HeroUI resource-loading indicator shared by catalog pages and refresh actions. */
import React from 'react';
import { Spinner } from 'heroui-native/spinner';
import { useTheme } from '../ThemeProvider';
import { t } from '../../i18n';
export function ResourceLoading({ small = false }: { small?: boolean }) {
  const theme = useTheme();
  return (
    <Spinner
      accessibilityLabel={t('c7.loadingResources')}
      size={small ? 'sm' : 'md'}
      color={theme.color.primary}
    />
  );
}
