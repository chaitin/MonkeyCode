"use client";
/**
 * [INPUT]: beUI Cylinder Carousel 的投影与弹簧模型、Motion、模板子节点。
 * [OUTPUT]: 支持矩形卡片、拖动惯性、滚轮、键盘与外部导航的柱面轮播。
 * [POS]: 共享展示控件；保留 beUI 原投影，不包含模板业务或媒体加载。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
// Adapted from beui.dev/components/motion/cylinder-carousel
import {
  animate, type AnimationPlaybackControls, motion, type MotionValue,
  useMotionValue, useReducedMotion, useTransform,
} from "motion/react";
import {
  Children, type PointerEvent as ReactPointerEvent, type ReactNode, type Ref,
  useCallback, useEffect, useImperativeHandle, useRef, useState,
} from "react";
import { cn } from "../lib/utils";

const GLIDE_SPRING = { stiffness: 40, damping: 20, mass: 3 };
const FLICK_MOMENTUM = 0.45;
const MAX_FLICK_ITEMS = 6;
const THETA_EDGE = (72 * Math.PI) / 180;
const THETA_CLAMP = (95 * Math.PI) / 180;

export interface CylinderCarouselHandle { rollBy(direction: number): void }
export interface CylinderCarouselProps {
  children: ReactNode;
  ref?: Ref<CylinderCarouselHandle>;
  itemSize?: number;
  /** Width / height; templates retain their portrait or landscape shape. */
  itemAspectRatio?: number;
  visibleItems?: number;
  variant?: "concave" | "convex";
  minScale?: number;
  dragSpeed?: number;
  arc?: number;
  snap?: boolean;
  autoRotate?: boolean;
  autoRotateSpeed?: number;
  defaultIndex?: number;
  onIndexChange?: (index: number) => void;
  height?: number;
  className?: string;
  "aria-label": string;
  "aria-describedby"?: string;
}

function CarouselItem({ scroll, index, count, loop, alpha, k, projection, gap,
  edgeOffset, minScale, convex, arc, halfWidth, itemSize, itemHeight, children,
}: {
  scroll: MotionValue<number>; index: number; count: number; loop: boolean;
  alpha: number; k: number; projection: number; gap: number; edgeOffset: number;
  minScale: number; convex: boolean; arc: number; halfWidth: number;
  itemSize: number; itemHeight: number; children: ReactNode;
}) {
  const offset = useTransform(scroll, s => {
    let o = index - s;
    if (loop) o -= Math.round(o / count) * count;
    return o;
  });
  const x = useTransform(offset, o => {
    if (convex) return o * gap;
    const th = Math.max(-THETA_CLAMP, Math.min(THETA_CLAMP, o * alpha));
    return projection * Math.sin(th) / (Math.cos(th) + k);
  });
  const scale = useTransform(offset, o => {
    const t = Math.min(Math.abs(o) / edgeOffset, THETA_CLAMP / THETA_EDGE);
    return convex ? 1 - (1 - minScale) * t : minScale + (1 - minScale) * t;
  });
  const y = useTransform(x, px => {
    const valley = arc * (0.5 - (px / halfWidth) ** 2);
    return convex ? -valley : valley;
  });
  const visibility = useTransform(x, px => Math.abs(px) > halfWidth + itemSize ? "hidden" : "visible");
  return <motion.div
    data-cylinder-index={index}
    className="absolute top-1/2 left-1/2"
    style={{ x, y, scale, visibility, width: itemSize, height: itemHeight,
      marginLeft: -itemSize / 2, marginTop: -itemHeight / 2 }}
  >{children}</motion.div>;
}

export function CylinderCarousel({
  children, ref, itemSize = 200, itemAspectRatio = 1, visibleItems = 5,
  variant = "concave", minScale = 0.55, dragSpeed = 1.5, arc: arcProp,
  snap = true, autoRotate = false, autoRotateSpeed = 0.4, defaultIndex = 0,
  onIndexChange, height, className, "aria-label": label, "aria-describedby": describedBy,
}: CylinderCarouselProps) {
  const reduce = useReducedMotion() ?? false;
  const items = Children.toArray(children);
  const count = items.length;
  const stageRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    setWidth(el.clientWidth);
    const ro = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const stageWidth = width || 800;
  const slots = Math.min(visibleItems, stageWidth < 600 ? 3 : visibleItems);
  // A short catalog must not wrap while its last card is still on screen.
  const loop = count > slots + 1;
  const halfWidth = stageWidth / 2;
  const edgeOffset = (slots + 1) / 2;
  const convex = variant === "convex";
  let scaleSum = 0;
  for (let i = 0; i < slots; i++) {
    const t = Math.abs(i - (slots - 1) / 2) / edgeOffset;
    scaleSum += convex ? 1 - (1 - minScale) * t : minScale + (1 - minScale) * t;
  }
  let size = Math.min(itemSize, stageWidth * 0.65 / scaleSum);
  let itemHeight = size / itemAspectRatio;
  let arc = arcProp ?? size * 0.35;
  // An explicit height is a ceiling: shrink the cards instead of letting them
  // spill past the chat box and out of the first screen.
  if (height && height > 0) {
    const fixedArc = arcProp ?? 0;
    const arcRatio = arcProp == null ? 0.35 : 0;
    const fitted = (height - fixedArc) / (1 / itemAspectRatio + arcRatio);
    if (Number.isFinite(fitted) && fitted > 0) {
      size = Math.min(size, fitted);
      itemHeight = size / itemAspectRatio;
      arc = arcProp ?? size * 0.35;
    }
  }
  const gap = stageWidth / (slots + 1);
  const alpha = THETA_EDGE / edgeOffset;
  const k = Math.max(0.2, (minScale - Math.cos(THETA_EDGE)) / (1 - minScale));
  const projection = halfWidth * (Math.cos(THETA_EDGE) + k) / Math.sin(THETA_EDGE);
  const scroll = useMotionValue(defaultIndex);
  const indexRef = useRef(defaultIndex);
  const glideRef = useRef<AnimationPlaybackControls | null>(null);
  const hoverRef = useRef(false);
  const wheelSettleRef = useRef<number | undefined>(undefined);
  const suppressClick = useRef(false);
  const drag = useRef({ pointerId: -1, active: false, moved: false, startX: 0,
    startScroll: 0, lastX: 0, lastT: 0, prevX: 0, prevT: 0 });

  const constrain = useCallback((value: number) => loop ? value : Math.max(0, Math.min(count - 1, value)), [loop, count]);
  const clearWheel = useCallback(() => {
    window.clearTimeout(wheelSettleRef.current);
    wheelSettleRef.current = undefined;
  }, []);
  const stopGlide = useCallback(() => {
    glideRef.current?.stop();
    glideRef.current = null;
  }, []);
  const glideTo = useCallback((to: number, velocity: number) => {
    stopGlide();
    clearWheel();
    to = constrain(to);
    if (reduce) { scroll.set(to); return; }
    glideRef.current = animate(scroll, to, {
      type: "spring", ...GLIDE_SPRING, velocity, restDelta: 0.001, restSpeed: 0.005,
      onComplete: () => { glideRef.current = null; },
    });
  }, [constrain, reduce, scroll, stopGlide, clearWheel]);
  const settle = useCallback((velocity: number) => {
    const projected = scroll.get() + (reduce ? 0 : Math.max(-MAX_FLICK_ITEMS, Math.min(MAX_FLICK_ITEMS, velocity * FLICK_MOMENTUM)));
    glideTo(snap ? Math.round(projected) : projected, velocity);
  }, [scroll, reduce, snap, glideTo]);
  const rollBy = useCallback((direction: number) => {
    if (count > 1) glideTo(Math.round(scroll.get()) + direction, scroll.getVelocity());
  }, [count, scroll, glideTo]);
  useImperativeHandle(ref, () => ({ rollBy }), [rollBy]);

  useEffect(() => {
    if (!count) return;
    return scroll.on("change", value => {
      const index = ((Math.round(value) % count) + count) % count;
      if (index !== indexRef.current) {
        indexRef.current = index;
        onIndexChange?.(index);
      }
    });
  }, [scroll, count, onIndexChange]);
  useEffect(() => () => { stopGlide(); clearWheel(); }, [stopGlide, clearWheel]);

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || event.isPrimary === false || drag.current.active) return;
    stopGlide();
    clearWheel();
    suppressClick.current = false;
    const now = performance.now();
    drag.current = { pointerId: event.pointerId, active: true, moved: false,
      startX: event.clientX, startScroll: scroll.get(), lastX: event.clientX,
      lastT: now, prevX: event.clientX, prevT: now };
  };
  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d.active || d.pointerId !== event.pointerId) return;
    if (!d.moved && Math.abs(event.clientX - d.startX) < 6) return;
    if (!d.moved) {
      d.moved = true;
      suppressClick.current = true;
      // Capture only after a drag starts, otherwise template clicks are retargeted.
      try { event.currentTarget.setPointerCapture(event.pointerId); } catch { /* A cancelled touch may already have lost capture. */ }
    }
    scroll.set(constrain(d.startScroll - (event.clientX - d.startX) * dragSpeed / gap));
    d.prevX = d.lastX; d.prevT = d.lastT;
    d.lastX = event.clientX; d.lastT = performance.now();
  };
  const finishPointer = (event: ReactPointerEvent<HTMLDivElement>, cancelled = false) => {
    const d = drag.current;
    if (!d.active || d.pointerId !== event.pointerId) return;
    d.active = false;
    try {
      if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    } catch { /* The browser may have released capture before cancellation. */ }
    if (!d.moved) return;
    const dt = d.lastT - d.prevT;
    const velocity = !cancelled && performance.now() - d.lastT < 100 && dt > 0
      ? -(d.lastX - d.prevX) / dt * dragSpeed * 1000 / gap : 0;
    settle(velocity);
  };
  // React's delegated wheel listener is passive; use a local listener so the
  // carousel and the page cannot scroll simultaneously. Preserve pinch zoom.
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage || count < 2) return;
    const wheel = (event: WheelEvent) => {
      if (event.ctrlKey || event.metaKey || drag.current.active) return;
      event.preventDefault();
      stopGlide();
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? stageWidth : 1;
      const delta = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY;
      scroll.set(constrain(scroll.get() + delta * unit / gap));
      clearWheel();
      wheelSettleRef.current = window.setTimeout(() => settle(scroll.getVelocity()), 140);
    };
    stage.addEventListener("wheel", wheel, { passive: false });
    return () => { stage.removeEventListener("wheel", wheel); clearWheel(); };
  }, [count, stageWidth, scroll, gap, constrain, settle, stopGlide, clearWheel]);
  useEffect(() => {
    if (!autoRotate || reduce || count < 2) return;
    let raf = 0, last = performance.now();
    const tick = (now: number) => {
      const dt = Math.min((now - last) / 1000, 0.05);
      last = now;
      if (!drag.current.active && !hoverRef.current && !glideRef.current && !stageRef.current?.contains(document.activeElement)) {
        scroll.set(constrain(scroll.get() + autoRotateSpeed * dt));
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [autoRotate, autoRotateSpeed, reduce, count, constrain, scroll]);

  return <div ref={stageRef} role="region" aria-roledescription="carousel"
    aria-label={label} aria-describedby={describedBy} tabIndex={0}
    onPointerDown={onPointerDown} onPointerMove={onPointerMove}
    onPointerUp={event => finishPointer(event)}
    onPointerCancel={event => finishPointer(event, true)}
    onLostPointerCapture={event => {
      // The card's implicit capture-loss bubbles when the stage takes over.
      // Only losing capture on the stage itself should end the drag.
      if (event.target === event.currentTarget) finishPointer(event, true);
    }}
    onClickCapture={event => {
      if (suppressClick.current && event.detail !== 0) { event.preventDefault(); event.stopPropagation(); }
    }}
    onDragStart={event => event.preventDefault()}
    onContextMenu={event => { if (drag.current.active) event.preventDefault(); }}
    onFocusCapture={event => {
      const item = (event.target as HTMLElement).closest<HTMLElement>("[data-cylinder-index]");
      if (!item || !(event.target as HTMLElement).matches(':focus-visible')) return;
      const index = Number(item.dataset.cylinderIndex);
      const current = scroll.get();
      const offset = index - current;
      glideTo(loop ? current + offset - Math.round(offset / count) * count : index, 0);
    }}
    onKeyDown={event => {
      if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
        event.preventDefault(); rollBy(event.key === "ArrowRight" ? 1 : -1);
      }
    }}
    onPointerEnter={() => { hoverRef.current = true; }}
    onPointerLeave={event => {
      hoverRef.current = false;
      if (!drag.current.moved) finishPointer(event, true);
    }}
    className={cn("relative w-full overflow-clip touch-pan-y select-none outline-none [-webkit-touch-callout:none] [clip-path:inset(0)] cursor-grab active:cursor-grabbing focus-visible:ring-2 focus-visible:ring-ring", className)}
    style={{ height: height ? Math.min(height, itemHeight + arc) : itemHeight + arc }}
  >{items.map((item, index) => <CarouselItem key={typeof item === "object" && item !== null && "key" in item ? item.key : index}
    scroll={scroll} index={index} count={count} loop={loop} alpha={alpha} k={k}
    projection={projection} gap={gap} edgeOffset={edgeOffset} minScale={minScale}
    convex={convex} arc={arc} halfWidth={halfWidth} itemSize={size} itemHeight={itemHeight}
  >{item}</CarouselItem>)}</div>;
}
