import { createFramePublisher } from '../src/lib/frame-publisher';

it('coalesces stream snapshots, immediately flushes terminal state and cancels when leaving a task', () => {
  jest.useFakeTimers();
  const commit = jest.fn();
  const publisher = createFramePublisher(commit);
  try {
    for (let i = 0; i < 100; i++) publisher.publish({ text: String(i) });
    expect(commit).not.toHaveBeenCalled();
    jest.advanceTimersByTime(20);
    expect(commit).toHaveBeenCalledTimes(1);
    expect(commit).toHaveBeenLastCalledWith({ text: '99' });
    publisher.publish({ text: 'partial' });
    publisher.publish({ text: 'EOF' }, true);
    jest.advanceTimersByTime(20);
    expect(commit).toHaveBeenCalledTimes(2);
    expect(commit).toHaveBeenLastCalledWith({ text: 'EOF' });
    publisher.publish({ text: 'old task' });
    publisher.cancel();
    jest.advanceTimersByTime(20);
    expect(commit).toHaveBeenCalledTimes(2);
  } finally {
    publisher.cancel();
    jest.useRealTimers();
  }
});
