/** Shared reveal curve and device policy for the floating conversation. */
import { Platform } from 'react-native';

export function drawerUsesBlur(): boolean {
  return Platform.OS === 'ios' && Platform.constants.interfaceIdiom === 'phone';
}

/** Start gently at zero, then increase exponentially to one as the drawer opens. */
export function drawerEffectProgress(progress: number): number {
  'worklet';
  const p = Math.max(0, Math.min(1, progress));
  return (Math.exp(3 * p) - 1) / (Math.exp(3) - 1);
}
