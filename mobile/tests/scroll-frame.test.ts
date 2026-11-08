import { scheduleScrollFrame } from '../src/lib/scroll-frame';

it('连续请求不取消首个帧，执行时读取最新几何，之后可以再预约', () => {
  const callbacks: FrameRequestCallback[] = [];
  const raf = jest
    .spyOn(global, 'requestAnimationFrame')
    .mockImplementation(cb => {
      callbacks.push(cb);
      return callbacks.length;
    });
  const cancel = jest.spyOn(global, 'cancelAnimationFrame');
  try {
    const frame = { current: null as number | null };
    let height = 100;
    const offsets: number[] = [];
    const apply = () => offsets.push(height - 50);
    for (let i = 0; i < 81; i++) {
      height += 10;
      scheduleScrollFrame(frame, apply);
    }
    expect(raf).toHaveBeenCalledTimes(1);
    expect(cancel).not.toHaveBeenCalled();
    callbacks[0](16);
    expect(offsets).toEqual([860]);
    expect(frame.current).toBeNull();
    scheduleScrollFrame(frame, apply);
    expect(raf).toHaveBeenCalledTimes(2);
  } finally {
    jest.restoreAllMocks();
  }
});
