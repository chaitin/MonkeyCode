import { Copy01Icon, InformationCircleIcon } from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"
import { useAppToast } from "@/components/animated-toast-provider"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  Popover,
  PopoverContent,
  PopoverTitle,
  PopoverTrigger,
} from "@/components/ui/popover"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip"

// 接口以定点字符串传值；用整数计算，避免大额或微额余额在展示时丢失精度。
function creditParts(value: string) {
  const [whole, fraction = ""] = value.replace(/^-/, "").split(".")
  const units = BigInt(whole + fraction.padEnd(6, "0"))
  const sign = units !== 0n && value.startsWith("-") ? "−" : ""
  const digits = fraction.replace(/0+$/, "")
  const exact =
    sign + BigInt(whole).toLocaleString("zh-CN") + (digits ? "." + digits : "")
  const tiny = units > 0n && units < 10000n
  const cents = tiny ? 1n : (units + 5000n) / 10000n
  return {
    exact,
    integer:
      (tiny ? (sign ? ">" : "<") : "") +
      sign +
      (cents / 100n).toLocaleString("zh-CN"),
    fraction: "." + (cents % 100n).toString().padStart(2, "0"),
  }
}

function Hint({ label, text }: { label: string; text: string }) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            variant="ghost"
            size="icon-xs"
            className="size-5"
            aria-label={label + "说明"}
          />
        }
      >
        <HugeiconsIcon
          icon={InformationCircleIcon}
          className="size-[13px]"
          aria-hidden="true"
        />
      </TooltipTrigger>
      <TooltipContent>{text}</TooltipContent>
    </Tooltip>
  )
}

export function BalanceCard({
  balance,
  quota,
  periodEnd,
  stale,
}: {
  balance?: string
  quota?: string
  periodEnd?: string
  stale: boolean
}) {
  const amount = balance === undefined ? null : creditParts(balance)
  const { showToast } = useAppToast()
  async function copy() {
    if (balance === undefined) return
    try {
      await navigator.clipboard.writeText(balance)
      showToast({ status: "success", title: "精确余额已复制" })
    } catch {
      showToast({ status: "error", title: "复制失败，请手动选择并复制余额。" })
    }
  }
  return (
    <dl
      aria-label="积分概览"
      className="flex min-w-0 items-center justify-between gap-3 rounded-xl bg-[#f7f7f7] px-6 py-5 dark:bg-muted"
    >
      <div className="min-w-0 flex-1">
        <dt className="flex items-center gap-1 text-sm text-muted-foreground">
          当前余额
          <Hint
            label="当前余额"
            text="当前周期账户的积分余额。点击数值可查看和复制精确余额。"
          />
        </dt>
        <dd className="mt-2 flex flex-wrap items-baseline gap-x-2 gap-y-1">
          {amount ? (
            <Popover>
              <PopoverTrigger
                openOnHover
                aria-label={
                  "余额 " +
                  amount.integer +
                  amount.fraction +
                  " 积分，查看精确值"
                }
                className="min-w-0 max-w-full cursor-pointer rounded-sm text-left text-3xl font-medium tabular-nums tracking-tight outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <span className="break-all">{amount.integer}</span>
                <span className="text-lg font-normal text-muted-foreground">
                  {amount.fraction}
                </span>
              </PopoverTrigger>
              <PopoverContent
                align="start"
                className="w-auto min-w-56 max-w-[calc(100vw-2rem)] gap-2"
              >
                <div className="flex items-center justify-between gap-4">
                  <PopoverTitle className="font-normal text-muted-foreground">
                    精确余额
                  </PopoverTitle>
                  <Button
                    size="icon-sm"
                    variant="ghost"
                    aria-label="复制精确余额"
                    onClick={() => void copy()}
                  >
                    <HugeiconsIcon icon={Copy01Icon} size={16} />
                  </Button>
                </div>
                <p className="select-text break-all font-medium tabular-nums">
                  {amount.exact}{" "}
                  <span className="font-normal text-muted-foreground">
                    积分
                  </span>
                </p>
              </PopoverContent>
            </Popover>
          ) : (
            <span className="text-3xl font-medium tabular-nums tracking-tight text-muted-foreground">
              —
            </span>
          )}
          <span className="text-sm text-muted-foreground">积分</span>
          {stale && <Badge variant="outline">数据暂未更新</Badge>}
        </dd>
      </div>
      <div className="min-w-0 max-w-[45%] text-right">
        <dt className="flex min-h-5 items-center justify-end gap-1 text-xs text-muted-foreground">
          本周期额度
          {periodEnd && (
            <Hint
              label="本周期额度"
              text={"本周期截止 " + new Date(periodEnd).toLocaleString("zh-CN")}
            />
          )}
        </dt>
        <dd className="mt-1 select-text break-all text-base font-medium tabular-nums">
          {quota === undefined ? "—" : creditParts(quota).exact}
        </dd>
      </div>
    </dl>
  )
}
