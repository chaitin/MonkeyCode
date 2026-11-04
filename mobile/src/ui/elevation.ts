/** Custom input surfaces use one shadow owner; HeroUI overlays keep their own elevation. */
import type { ViewStyle } from 'react-native';
import type { ResolvedMode } from './palettes';

export function createElevation(mode: ResolvedMode): {
  field: ViewStyle;
  fieldFocused: ViewStyle;
} {
  return {
    field: {
      shadowColor: '#000000',
      shadowOpacity: mode === 'dark' ? 0 : 0.04,
      shadowRadius: 8,
      shadowOffset: { width: 0, height: 6 },
      elevation: mode === 'dark' ? 0 : 2,
    },
    fieldFocused: {
      shadowColor: '#000000',
      shadowOpacity: mode === 'dark' ? 0.18 : 0.12,
      shadowRadius: 18,
      shadowOffset: { width: 0, height: 6 },
      elevation: 6,
    },
  };
}
