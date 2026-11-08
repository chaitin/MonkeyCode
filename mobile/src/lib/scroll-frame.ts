/** 合并同帧滚动请求，不因后续流式更新推迟已预约的执行机会。 */
export function scheduleScrollFrame(
  frame: { current: number | null },
  apply: () => void,
): void {
  if (frame.current !== null) return;
  frame.current = requestAnimationFrame(() => {
    frame.current = null;
    apply();
  });
}
