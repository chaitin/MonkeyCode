/** Versions are monotonic for the lifetime of the desktop host, including runtime changes. */
export function newerBrowserState<T extends { instance: string; stateVersion: number }>(current: T | null, next: T, expectedInstance?: string): T | null {
  if (expectedInstance !== undefined && next.instance !== expectedInstance) return current
  if (current && current.stateVersion > next.stateVersion) return current
  return next
}
