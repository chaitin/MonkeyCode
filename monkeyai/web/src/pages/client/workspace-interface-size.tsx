import { useEffect, useId, useRef, useState } from "react"
import {
  observeInterfaceSize,
  readInterfaceSize,
  saveInterfaceSize,
  sizes,
  type InterfaceSize,
} from "@/lib/interface-size"

const labels = ["最小", "较小", "稍小", "标准", "较大", "最大"]
export function InterfaceSizeControl() {
  const id = useId()
  const input = useRef<HTMLInputElement>(null)
  const [size, setSize] = useState(readInterfaceSize)
  const [draft, setDraft] = useState<InterfaceSize | null>(null)
  const index = sizes.indexOf(draft ?? size)
  function commit(next: InterfaceSize) {
    saveInterfaceSize(next)
    setSize(next)
    setDraft(null)
  }
  useEffect(() => observeInterfaceSize(setSize), [])
  useEffect(() => {
    const slider = input.current!
    // 原生 change 在拖动结束时提交，避免缩放期间滑块从指针下移开。
    const finish = () => commit(sizes[slider.valueAsNumber])
    slider.addEventListener("change", finish)
    return () => slider.removeEventListener("change", finish)
  }, [])
  return (
    <section className="workspace-theme-group flex flex-col gap-3 rounded-xl p-4 sm:p-5">
      <div className="space-y-1">
        <div className="flex items-baseline gap-3">
          <h3 className="text-sm font-medium">
            <label htmlFor={id}>界面大小</label>
          </h3>
          <output htmlFor={id} className="text-sm text-muted-foreground">
            {labels[index]}
          </output>
        </div>
        <p id={id + "-hint"} className="max-w-md text-sm text-muted-foreground">
          侧栏、对话和工作区一起调整，松开滑块后生效。
        </p>
      </div>
      <div className="flex flex-col items-start gap-2">
        <div className="w-80 max-w-full">
          <input
            ref={input}
            id={id}
            type="range"
            min={0}
            max={sizes.length - 1}
            step={1}
            value={index}
            list={id + "-ticks"}
            aria-valuetext={
              sizes[index] === 100 ? "标准（默认）" : labels[index]
            }
            aria-describedby={id + "-hint"}
            className="block h-8 w-full cursor-pointer accent-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
            onInput={(e) => setDraft(sizes[e.currentTarget.valueAsNumber])}
            onPointerCancel={() => setDraft(null)}
            onBlur={() => setDraft(null)}
          />
          <datalist id={id + "-ticks"}>
            {sizes.map((size, i) => (
              <option key={size} value={i} label={labels[i]} />
            ))}
          </datalist>
          <div
            aria-hidden="true"
            className="relative flex justify-between text-xs text-muted-foreground"
          >
            <span>小</span>
            <span className="absolute left-[60%] -translate-x-1/2">标准</span>
            <span>大</span>
          </div>
        </div>
        {sizes[index] !== 100 && (
          <button
            type="button"
            className="text-sm text-muted-foreground hover:text-foreground"
            onClick={() => commit(100)}
          >
            恢复默认
          </button>
        )}
      </div>
    </section>
  )
}
