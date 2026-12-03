import { useEffect, useId, useRef, useState } from "react"
import { Check } from "lucide-react"
import { HugeiconsIcon } from "@hugeicons/react"
import {
  AiBrain01Icon,
  ArrowDown01Icon,
  Settings01Icon,
} from "@hugeicons/core-free-icons"
import { Tabs as BaseTabs } from "@base-ui/react/tabs"
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover"
import type { DeviceChannel } from "@/lib/device-connection"
import type { useDeviceModelCatalog } from "./use-device-model-catalog"
import { useBranding } from "@/hooks/use-branding"
import {
  isRecord,
  modelState,
  switchSetting,
  thinkingLevel,
  type ChatModel,
  type ModelState,
  type Selection,
} from "@/lib/device-models"

import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { modelBrand } from "@/lib/device-model-brand/model-brand"
import { depthLabel, DeviceThinkingDepth } from "./device-thinking-depth"
const kinds = { text: "对话", image: "图片", video: "视频" } as const
const positiveCount = (n?: number): n is number =>
  typeof n === "number" && Number.isFinite(n) && n > 0
const shortTokens = (n: number) =>
  n >= 1_000_000
    ? Math.round(n / 100_000) / 10 + "M"
    : n >= 1000
      ? Math.round(n / 1000) + "K"
      : String(Math.round(n))
const groups = [
  { source: "系统模型", title: "团队", category: "team" },
  { source: "我的模型", title: "我创建的", category: "mine" },
  { source: "分享给我", title: "他人分享", category: "shared" },
] as const
const nameOrder = new Intl.Collator("zh-CN-u-co-pinyin", {
  numeric: true,
  sensitivity: "base",
})

function modelDetails(model: ChatModel, workspace: string) {
  const owner =
    model.group === "系统模型"
      ? workspace || "团队"
      : model.group === "我的模型"
        ? "我的"
        : model.owner.trim() || "共享"
  const rate =
    model.rate !== undefined && Number.isFinite(model.rate) && model.rate >= 0
      ? model.rate + "×"
      : "—"
  const title = [
    model.name,
    owner,
    model.group === "系统模型" && "积分倍率：" + rate,
    !model.ready && "模型不可用",
  ]
    .filter(Boolean)
    .join(" · ")
  return { owner, rate, title }
}

function ModelRow({
  model,
  category,
  selected,
  disabled,
  workspace,
  onSelect,
}: {
  model: ChatModel
  category: (typeof groups)[number]["category"]
  selected: boolean
  disabled: boolean
  workspace: string
  onSelect: () => void
}) {
  const brand = modelBrand(model.upstream || model.name)
  const { owner, rate, title } = modelDetails(model, workspace)
  return (
    <button
      type="button"
      className="dw-model-row"
      data-category={category}
      data-unavailable={!model.ready || undefined}
      disabled={disabled || !model.ready}
      aria-pressed={selected}
      title={title}
      aria-label={title}
      onClick={onSelect}
    >
      <span
        className="dw-model-icon"
        data-brand={brand?.name}
        aria-hidden="true"
      >
        {brand ? (
          <img width={18} height={18} alt="" src={brand.icon} />
        ) : (
          <HugeiconsIcon icon={AiBrain01Icon} size={18} strokeWidth={1.6} />
        )}
      </span>
      <span className="dw-model-name">{model.name}</span>
      {category === "team" && (
        <span className="dw-model-rate" title="积分倍率">
          {rate}
        </span>
      )}
      {category === "shared" && (
        <span className="dw-model-owner" title={owner}>
          {owner}
        </span>
      )}
      {selected && (
        <Check className="dw-model-check" size={16} aria-hidden="true" />
      )}
    </button>
  )
}
export function DeviceModelPicker({
  channel,
  catalog,
  session,
  snapshot,
  draft,
  onDraft,
  blocked,
  onBusy,
  onConfirmed,
  onCompact,
}: {
  channel: DeviceChannel
  catalog: ReturnType<typeof useDeviceModelCatalog>
  session: string
  snapshot?: ModelState
  draft?: Selection
  onDraft: (s: Selection) => void
  blocked: false | "running" | "readonly"
  onBusy: (b: boolean) => void
  onConfirmed: (next: ModelState) => void
  onCompact: () => void
}) {
  const [open, show] = useState(false),
    [query, search] = useState(""),
    [writeError, fail] = useState(""),
    [busy, setBusy] = useState(false),
    [confirmed, confirm] = useState<ModelState>()
  const [requestedKind, setKind] = useState<keyof typeof kinds>("text")
  const { branding } = useBranding()
  const { models, loading, reload } = catalog
  const error = writeError || catalog.error
  const listRef = useRef<HTMLDivElement>(null)
  const panelId = useId()
  const lock = useRef(false),
    active = useRef(true)
  useEffect(() => {
    active.current = true
    return () => {
      active.current = false
      onBusy(false)
    }
  }, [onBusy])
  const state =
    confirmed && (!snapshot || confirmed.revision > snapshot.revision)
      ? confirmed
      : snapshot
  const value = session ? state : draft,
    model = models.find((m) => m.id === value?.model)
  const disabled =
    !!blocked || busy || !channel.canWrite || Boolean(session && !state)
  async function choose(change: Selection) {
    if (disabled || lock.current) return
    if (!session) {
      onDraft(change)
      return true
    }
    if (!state) return
    lock.current = true
    setBusy(true)
    onBusy(true)
    fail("")
    try {
      const next = await switchSetting(channel, session, state, change)
      if (active.current) {
        confirm(next)
        onConfirmed(next)
      }
      return true
    } catch (e) {
      if (active.current)
        fail(e instanceof Error ? e.message : "设备未确认切换。")
      // 冲突或断线后只回读，不重发写入。
      try {
        const page = await channel.history(session)
        if (
          active.current &&
          isRecord(page) &&
          isRecord(page.session) &&
          page.session.id === session
        )
          confirm(modelState(page.session))
      } catch {
        /* 保留原始错误 */
      }
    } finally {
      lock.current = false
      if (active.current) {
        setBusy(false)
        onBusy(false)
      }
    }
  }
  const currentMedia = (type: "image" | "video") =>
    models.find(
      (m) => m.kind === type && m.ready && m.id === value?.mediaModels?.[type]
    ) ?? models.find((m) => m.kind === type && m.ready)
  const media = { image: currentMedia("image"), video: currentMedia("video") }
  const tabs = (["text", "image", "video"] as const).filter(
    (k) => session || k === "text" || media[k]
  )
  const kind = tabs.includes(requestedKind) ? requestedKind : "text"
  const selected = kind === "text" ? value?.model : media[kind]?.id
  const visible = models
    .filter(
      (m) =>
        m.kind === kind &&
        (kind === "text" || m.ready) &&
        [
          m.name,
          m.upstream,
          m.owner,
          m.group,
          modelDetails(m, branding.workspace_name).owner,
        ]
          .join(" ")
          .toLocaleLowerCase()
          .includes(query.trim().toLocaleLowerCase())
    )
    .sort(
      (a, b) => nameOrder.compare(a.name, b.name) || a.id.localeCompare(b.id)
    )
  const used = snapshot?.context?.used
  const size = [snapshot?.context?.size, model?.window].find(positiveCount)
  const ratio = positiveCount(used) && size ? used / size : undefined
  const level =
    ratio === undefined
      ? undefined
      : ratio >= 1
        ? "full"
        : ratio >= 0.8
          ? "high"
          : undefined
  const percentage = ratio === undefined ? "" : Math.round(ratio * 100) + "%"
  const contextLabel = positiveCount(used)
    ? "上下文：已用 " +
      Math.round(used).toLocaleString("zh-CN") +
      " / 容量 " +
      (size ? Math.round(size).toLocaleString("zh-CN") : "—") +
      " tokens" +
      (percentage ? "（" + percentage + "）" : "")
    : ""
  const modelLabel =
    model?.name || value?.model || (session ? "默认模型" : "选择模型")
  const modelTitle = [
    !session && model
      ? modelDetails(model, branding.workspace_name).title
      : modelLabel,
    contextLabel,
    !session &&
      value?.thinking &&
      "思考深度：" + depthLabel(thinkingLevel(value.thinking)),
    !session && media.image && "图片：" + media.image.name,
    !session && media.video && "视频：" + media.video.name,
  ]
    .filter(Boolean)
    .join(" · ")
  return (
    <div className="ml-auto min-w-0">
      <Popover
        open={open}
        onOpenChange={(v) => {
          show(v)
          if (v) setKind("text")
          search("")
        }}
      >
        <PopoverTrigger
          type="button"
          disabled={busy}
          aria-label={"选择模型：" + modelTitle}
          title={modelTitle}
          className="dw-model-trigger flex min-w-[3em] max-w-full items-center gap-1 rounded-[10px] px-2 text-xs font-normal text-muted-foreground hover:bg-muted hover:text-foreground aria-expanded:text-foreground"
        >
          <span className="truncate">{modelLabel}</span>
          {level && (
            <span
              aria-hidden="true"
              data-context-level={level}
              className="dw-context-dot size-1.5 shrink-0 rounded-full"
            />
          )}
          <HugeiconsIcon
            icon={ArrowDown01Icon}
            aria-hidden="true"
            size={11}
            strokeWidth={1.8}
            className={
              "dw-model-chevron shrink-0 text-muted-foreground " +
              (open ? "rotate-180" : "")
            }
          />
        </PopoverTrigger>
        <PopoverContent
          side="top"
          align="end"
          sideOffset={8}
          collisionAvoidance={
            session ? undefined : { side: "none", align: "shift" }
          }
          aria-label="模型选择"
          aria-busy={busy}
          data-new={!session || undefined}
          data-kinds={tabs.length > 1 || undefined}
          className="dw-model-popup w-[340px] max-w-[calc(100vw-16px)] gap-0 overflow-y-auto overscroll-contain p-1.5"
        >
          {!busy && (blocked || !channel.canWrite) && (
            <p
              role="note"
              className="mx-1 mb-1.5 mt-0.5 shrink-0 rounded-[9px] bg-muted px-[9px] py-1.5 text-xs leading-[1.45] text-muted-foreground"
            >
              {blocked === "running"
                ? "任务执行中，结束后才能切换模型和思考深度"
                : "当前只能查看模型，不能修改设置。"}
            </p>
          )}
          <div className="dw-model-categories">
            {tabs.length > 1 && (
              <Tabs
                value={kind}
                onValueChange={(k) => {
                  setKind(k as keyof typeof kinds)
                  search("")
                  if (listRef.current) listRef.current.scrollTop = 0
                }}
                className="shrink-0 gap-0"
              >
                <TabsList
                  activateOnFocus
                  className="dw-model-tabs relative isolate mx-1 mb-1.5 mt-0.5 flex w-auto"
                  aria-label="模型用途"
                  onKeyDown={(e) => {
                    if (
                      ["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)
                    )
                      e.stopPropagation()
                  }}
                >
                  <BaseTabs.Indicator
                    aria-hidden="true"
                    className="dw-model-tab-indicator rounded-md bg-background shadow-sm dark:border dark:border-input dark:bg-input/30"
                  />
                  {tabs.map((k) => (
                    <TabsTrigger
                      key={k}
                      value={k}
                      id={panelId + "-" + k}
                      aria-controls={panelId}
                    >
                      {kinds[k]}
                    </TabsTrigger>
                  ))}
                </TabsList>
              </Tabs>
            )}
            <div
              id={panelId}
              role={tabs.length > 1 ? "tabpanel" : undefined}
              aria-labelledby={
                tabs.length > 1 ? panelId + "-" + kind : undefined
              }
              className="flex min-h-0 flex-auto flex-col"
            >
              <label className="mx-1 mb-2 mt-0.5 flex h-7 shrink-0 items-center rounded-lg border bg-background px-2.5 focus-within:border-ring">
                <input
                  aria-label="搜索模型"
                  placeholder="搜索模型"
                  className="h-full min-w-0 flex-1 border-0 bg-transparent p-0 text-xs outline-none"
                  value={query}
                  onChange={(e) => {
                    search(e.target.value)
                    if (listRef.current) listRef.current.scrollTop = 0
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "ArrowDown" && !e.nativeEvent.isComposing) {
                      e.preventDefault()
                      const next =
                        listRef.current?.querySelector<HTMLButtonElement>(
                          "button:enabled"
                        ) ??
                        e.currentTarget
                          .closest('[data-slot="popover-content"]')
                          ?.querySelector<HTMLInputElement>(
                            ".dw-depth input:checked:enabled"
                          )
                      next?.focus()
                    }
                    if (e.key !== "Escape" && e.key !== "Tab")
                      e.stopPropagation()
                  }}
                />
              </label>
              <div ref={listRef} className="dw-model-list">
                <div className="dw-model-grid">
                  {groups.map(({ source, title, category }) => {
                    const rows = visible.filter((m) => m.group === source)
                    return (
                      rows.length > 0 && (
                        <section
                          key={category}
                          className="dw-model-group"
                          aria-label={title}
                        >
                          <h3>{title}</h3>
                          {rows.map((m) => (
                            <ModelRow
                              key={m.id}
                              model={m}
                              category={category}
                              workspace={branding.workspace_name}
                              disabled={disabled}
                              selected={selected === m.id}
                              onSelect={async () => {
                                if (kind === "text" && m.id === value?.model) {
                                  show(false)
                                  return
                                }
                                if (
                                  await choose(
                                    kind === "text"
                                      ? { model: m.id }
                                      : { mediaModels: { [kind]: m.id } }
                                  )
                                )
                                  show(false)
                              }}
                            />
                          ))}
                        </section>
                      )
                    )
                  })}
                </div>
                {!visible.length && (
                  <p className="p-4 text-center text-xs text-muted-foreground">
                    {loading
                      ? "正在读取模型…"
                      : error
                        ? "目录暂不可用"
                        : query
                          ? "没有匹配的模型"
                          : "此分类暂无模型"}
                  </p>
                )}
              </div>
            </div>
          </div>
          {kind === "text" && model && model.levels.length > 1 && (
            <DeviceThinkingDepth
              levels={model.levels}
              thinking={value?.thinking}
              disabled={disabled || !model.ready}
              onSelect={(thinking) => void choose({ thinking })}
            />
          )}
          {kind === "text" && session && model && positiveCount(used) && (
            <>
              <div className="dw-context-divider" aria-hidden="true" />
              <section
                className="dw-context"
                data-context-level={level}
                aria-label={contextLabel}
              >
                <div className="dw-context-head">
                  <span>上下文</span>
                  <span
                    className="dw-context-value"
                    title={
                      contextLabel + "。会话最近一次统计的用量，不含当前草稿。"
                    }
                  >
                    {shortTokens(used)}
                    {size ? " / " + shortTokens(size) + " · " + percentage : ""}
                  </span>
                </div>
                {ratio !== undefined && (
                  <div className="dw-context-meter" aria-hidden="true">
                    <i style={{ width: Math.min(ratio, 1) * 100 + "%" }} />
                  </div>
                )}
                <div className="dw-context-foot">
                  <span>
                    {level
                      ? "快满了，压缩后可以继续长对话"
                      : "释放上下文空间，继续对话"}
                  </span>
                  <button
                    type="button"
                    disabled={disabled}
                    title={blocked === "running" ? "任务执行中不能压缩上下文，请先停止" : "压缩上下文"}
                    aria-label="压缩上下文"
                    onClick={() => { show(false); onCompact() }}
                  >
                    压缩
                  </button>
                </div>
              </section>
            </>
          )}
          {busy && (
            <small role="status" className="sr-only">
              正在切换…
            </small>
          )}
          {error && (
            <div role="alert" className="px-2 text-xs">
              {error}{" "}
              <button
                type="button"
                onClick={() => {
                  fail("")
                  reload()
                }}
              >
                刷新目录
              </button>
            </div>
          )}
          <div className={session ? "border-t pt-1" : "dw-model-footer"}>
            <button
              type="button"
              disabled
              className="flex w-full items-center gap-2 px-2 py-2 text-sm text-muted-foreground"
            >
              <HugeiconsIcon
                icon={Settings01Icon}
                size={15}
                strokeWidth={1.6}
                aria-hidden="true"
              />
              管理模型<small className="ml-auto">暂未接入</small>
            </button>
          </div>
        </PopoverContent>
      </Popover>
    </div>
  )
}
