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
import { CHAT_DEBUG_DEFAULTS } from '../store/ui';

export function allowsBottomScroll(source: string, flags: typeof CHAT_DEBUG_DEFAULTS) {
  switch (source) {
    case 'viewport': case 'content': return flags.geometry;
    case 'resume': case 'messages': case 'initial-bottom': case 'tail-length': return flags.lifecycle;
    case 'interaction': return flags.interaction;
    default: return true; // 显式回底不受自动跟随实验影响。
  }
}

let auditEnabled = false;
/** 调试器按需开启，避免日常开发中高频日志反过来阻塞流式排版。 */
export function setChatScrollAuditEnabled(enabled: boolean): void {
  auditEnabled = enabled;
}

export function useChatScroll(
  scope: string,
  active: boolean,
  list: RefObject<FlatList<ChatMessage> | null>,
  flags = CHAT_DEBUG_DEFAULTS,
  inverted = false,
) {
  const options = useRef(flags);
  options.current = flags;
  const stickToBottom = useRef(true);
  const [following, setFollowing] = useState(true);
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
    if (!options.current.logging && !(__DEV__ && auditEnabled)) return;
    const geometry = scrollGeometry.current;
    const record = '[ChatScrollAudit] ' + JSON.stringify({
        at: Date.now(),
        source,
        ...geometry,
        distance: inverted ? geometry.offset : geometry.contentHeight - geometry.viewportHeight - geometry.offset,
        following: stickToBottom.current,
        touching: scrollingByTouch.current,
        active: enabled.current,
        ...extra,
      });
    const nativeLog = (globalThis as typeof globalThis & {
      nativeLoggingHook?: (message: string, level: number) => void;
    }).nativeLoggingHook;
    if (nativeLog) nativeLog(record, 1);
    else console.info(record);
  }, [inverted]);
  const cancelFrame = useCallback(() => {
    if (scrollFrame.current !== null) cancelAnimationFrame(scrollFrame.current);
    scrollFrame.current = null;
  }, []);
  const stopFollowing = useCallback(() => {
    stickToBottom.current = false;
    setFollowing(false);
    cancelFrame();
  }, [cancelFrame]);
  const updateBottomControl = useCallback(() => {
    const { contentHeight, viewportHeight, offset } = scrollGeometry.current;
    setAwayFromBottom(
      !stickToBottom.current && (inverted ? offset : contentHeight - viewportHeight - offset) > 120,
    );
  }, [inverted]);
  const scrollToBottom = useCallback(
    (animated: boolean, source = 'explicit') => {
      if (!allowsBottomScroll(source, options.current)) return;
      if (!enabled.current || !stickToBottom.current) return;
      setFollowing(true);
      // Native offset zero is already anchored to the latest content, including
      // changes in height within a single message. No corrective scroll is needed.
      if (inverted && Math.abs(scrollGeometry.current.offset) < 1) return;
      request.current = { animated, source };
      auditScroll('request', { sourceOfRequest: source, animated });
      scheduleScrollFrame(scrollFrame, () => {
        if (!enabled.current || !stickToBottom.current) return;
        const { contentHeight, viewportHeight } = scrollGeometry.current;
        const latest = request.current;
        if (!allowsBottomScroll(latest.source, options.current)) return;
        const target = inverted ? 0 : contentHeight > 0 && viewportHeight > 0
          ? Math.max(0, contentHeight - viewportHeight) : null;
        auditScroll('command', {
          method: target === null ? 'scrollToEnd' : 'scrollToOffset',
          targetOffset: target, sourceOfRequest: latest.source, animated: latest.animated,
        });
        if (target === null) list.current?.scrollToEnd({ animated: latest.animated });
        else list.current?.scrollToOffset({ offset: target, animated: latest.animated });
      });
    },
    [auditScroll, inverted, list],
  );
  useLayoutEffect(() => {
    cancelFrame();
    stickToBottom.current = true;
    setFollowing(true);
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
        (inverted ? contentOffset.y : contentSize.height - contentOffset.y - layoutMeasurement.height) < 40;
      setFollowing(stickToBottom.current);
    },
    [inverted],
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
      if (height !== previous) scrollToBottom(false, 'viewport');
    },
    [auditScroll, scrollToBottom, updateBottomControl],
  );
  const onContent = useCallback(
    (height: number) => {
      const previous = scrollGeometry.current.contentHeight;
      scrollGeometry.current.contentHeight = height;
      updateBottomControl();
      auditScroll('content');
      if (height !== previous) scrollToBottom(false, 'content');
    },
    [auditScroll, scrollToBottom, updateBottomControl],
  );
  return {
    auditScroll,
    following,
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
