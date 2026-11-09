/** 对话贴底的唯一入口：几何变化不重置用户意图，隐藏页面暂停所有跟随。 */
import {
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from 'react';
import type {
  FlatList,
  NativeScrollEvent,
  NativeSyntheticEvent,
} from 'react-native';
import type { ChatMessage } from '../types';
import { scheduleScrollFrame } from '../lib/scroll-frame';

let auditEnabled = false;
/** 调试器按需开启，避免日常开发中高频日志反过来阻塞流式排版。 */
export function setChatScrollAuditEnabled(enabled: boolean): void {
  auditEnabled = enabled;
}

export function useChatScroll(
  scope: string,
  active: boolean,
  list: RefObject<FlatList<ChatMessage> | null>,
) {
  const stickToBottom = useRef(true);
  const [awayFromBottom, setAwayFromBottom] = useState(false);
  const scrollingByTouch = useRef(false);
  const scrollGeometry = useRef({
    contentHeight: 0,
    viewportHeight: 0,
    offset: 0,
  });
  const scrollFrame = useRef<number | null>(null);
  const enabled = useRef(active);
  enabled.current = active;
  const auditAt = useRef(0);
  const request = useRef({ animated: false, source: 'initial' });
  const auditScroll = useCallback((source: string, extra = {}) => {
    if (!__DEV__ || !auditEnabled) return;
    const geometry = scrollGeometry.current;
    console.info(
      '[ChatScrollAudit]',
      JSON.stringify({
        at: Date.now(),
        source,
        ...geometry,
        distance:
          geometry.contentHeight - geometry.viewportHeight - geometry.offset,
        following: stickToBottom.current,
        touching: scrollingByTouch.current,
        active: enabled.current,
        ...extra,
      }),
    );
  }, []);
  const cancelFrame = useCallback(() => {
    if (scrollFrame.current !== null) cancelAnimationFrame(scrollFrame.current);
    scrollFrame.current = null;
  }, []);
  const stopFollowing = useCallback(() => {
    stickToBottom.current = false;
    cancelFrame();
  }, [cancelFrame]);
  const updateBottomControl = useCallback(() => {
    const { contentHeight, viewportHeight, offset } = scrollGeometry.current;
    setAwayFromBottom(
      !stickToBottom.current && contentHeight - viewportHeight - offset > 120,
    );
  }, []);
  const scrollToBottom = useCallback(
    (animated: boolean, source = 'explicit') => {
      if (!enabled.current || !stickToBottom.current) return;
      request.current = { animated, source };
      auditScroll('request', { sourceOfRequest: source, animated });
      scheduleScrollFrame(scrollFrame, () => {
        if (!enabled.current || !stickToBottom.current) return;
        const { contentHeight, viewportHeight } = scrollGeometry.current;
        const latest = request.current;
        auditScroll('command', {
          sourceOfRequest: latest.source,
          animated: latest.animated,
        });
        if (contentHeight > 0 && viewportHeight > 0) {
          list.current?.scrollToOffset({
            offset: Math.max(0, contentHeight - viewportHeight),
            animated: latest.animated,
          });
        } else list.current?.scrollToEnd({ animated: latest.animated });
      });
    },
    [auditScroll, list],
  );
  useLayoutEffect(() => {
    cancelFrame();
    stickToBottom.current = true;
    setAwayFromBottom(false);
    scrollingByTouch.current = false;
    scrollGeometry.current = { contentHeight: 0, viewportHeight: 0, offset: 0 };
    return cancelFrame;
  }, [cancelFrame, scope]);
  useLayoutEffect(() => {
    if (!active) cancelFrame();
    else scrollToBottom(false, 'resume');
  }, [active, cancelFrame, scrollToBottom]);
  const onScrollTracking = useCallback(
    (event: NativeSyntheticEvent<NativeScrollEvent>) => {
      if (!scrollingByTouch.current) return;
      const { contentOffset, contentSize, layoutMeasurement } =
        event.nativeEvent;
      stickToBottom.current =
        contentSize.height - contentOffset.y - layoutMeasurement.height < 40;
    },
    [],
  );
  const onScroll = useCallback(
    (event: NativeSyntheticEvent<NativeScrollEvent>) => {
      scrollGeometry.current.offset = event.nativeEvent.contentOffset.y;
      if (Date.now() - auditAt.current >= 100) {
        auditAt.current = Date.now();
        auditScroll('scroll', {
          nativeContentHeight: event.nativeEvent.contentSize.height,
          nativeViewportHeight: event.nativeEvent.layoutMeasurement.height,
        });
      }
      onScrollTracking(event);
      updateBottomControl();
    },
    [auditScroll, onScrollTracking, updateBottomControl],
  );
  const onViewport = useCallback(
    (height: number) => {
      const previous = scrollGeometry.current.viewportHeight;
      scrollGeometry.current.viewportHeight = height;
      updateBottomControl();
      auditScroll('viewport');
      if (!previous || height < previous) scrollToBottom(false, 'viewport');
    },
    [auditScroll, scrollToBottom, updateBottomControl],
  );
  const onContent = useCallback(
    (height: number) => {
      const previous = scrollGeometry.current.contentHeight;
      scrollGeometry.current.contentHeight = height;
      updateBottomControl();
      auditScroll('content');
      if (height > previous) scrollToBottom(false, 'content');
    },
    [auditScroll, scrollToBottom, updateBottomControl],
  );
  return {
    awayFromBottom: active && awayFromBottom,
    stickToBottom,
    scrollingByTouch,
    scrollGeometry,
    cancelFrame,
    scrollToBottom,
    stopFollowing,
    onScrollTracking,
    onScroll,
    onViewport,
    onContent,
  };
}
