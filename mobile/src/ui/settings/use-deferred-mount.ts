/**
 * [INPUT]: React 状态与 react-native 的 requestAnimationFrame。
 * [OUTPUT]: `useDeferredMount`：首帧之后再返回 true。
 * [POS]: 设置二级资源页的挂载节奏；先把页头与指示器画出来，再挂长列表。
 * [PROTOCOL]: 只延迟本地渲染，不改变数据读取；异步结果迟到仍按各自规则处理。
 */
import { useEffect, useState } from 'react';

/**
 * 资源页可能有几十上百行 HeroUI 列表项，同步挂载会把原生转场的第一帧拖住，
 * 表现成「点了设置项要卡一下才跳过去」。这里让第一次提交只画页面骨架，
 * 下一帧再挂列表，转场与指示器先出来。
 *
 * 不用 InteractionManager：RN 0.84 里它已退化成 setImmediate 空实现。
 */
export function useDeferredMount(): boolean {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    if (ready) return;
    const frame = requestAnimationFrame(() => setReady(true));
    return () => cancelAnimationFrame(frame);
  }, [ready]);
  return ready;
}
