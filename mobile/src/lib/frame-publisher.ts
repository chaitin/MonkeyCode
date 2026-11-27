/** Latest immutable UI snapshot per animation frame; urgent state and teardown cancel pending work. */
export function createFramePublisher<T>(
  commit: (value: T) => void,
  request: typeof requestAnimationFrame = requestAnimationFrame,
  cancelFrame: typeof cancelAnimationFrame = cancelAnimationFrame,
) {
  let frame: number | null = null;
  let pending: { value: T } | undefined;
  const cancel = () => {
    if (frame !== null) cancelFrame(frame);
    frame = null;
    pending = undefined;
  };
  return {
    publish(value: T, immediate = false) {
      if (immediate) {
        cancel();
        commit(value);
        return;
      }
      pending = { value };
      if (frame !== null) return;
      frame = request(() => {
        frame = null;
        const latest = pending;
        pending = undefined;
        if (latest) commit(latest.value);
      });
    },
    cancel,
  };
}
