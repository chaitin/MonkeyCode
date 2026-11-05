/** Shared native shadows for custom input surfaces and floating transcript controls. */
import type { ViewStyle } from 'react-native';
import type { ResolvedMode } from './palettes';

export function createElevation(mode: ResolvedMode): {
  field: ViewStyle;
  fieldFocused: ViewStyle;
  floatingControl: ViewStyle;
} {
  return {
    floatingControl: {
      shadowColor: '#000000',
      shadowOpacity: mode === 'dark' ? 0.28 : 0.1,
      shadowRadius: 6,
      shadowOffset: { width: 0, height: 2 },
      elevation: 4,
    },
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
