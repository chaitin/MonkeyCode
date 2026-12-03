import { useEffect, useId, useRef, useState } from "react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import {
  cloudCatalog,
  CloudError,
  createEnvironment,
  estimate,
  type Application,
  type Environment,
} from "@/lib/workspace-cloud"

type Props = {
  token: string
  user: string
  close(): void
  accepted(env: Environment): void
  authorize(): void
}
const field = "grid min-w-0 gap-2 text-sm"
type Option = { value: string; label: string; disabled?: boolean }
function ApplicationSelect({
  label,
  placeholder,
  options,
  value,
  disabled,
  onChange,
}: {
  label: string
  placeholder?: string
  options: Option[]
  value: string | null
  disabled: boolean
  onChange(value: string): void
}) {
  const id = useId()
  return (
    <div className={field}>
      <label id={id} htmlFor={id + "-trigger"}>
        {label}
      </label>
      <Select
        items={options}
        value={value}
        disabled={disabled}
        onValueChange={(next) => onChange(next ?? "")}
      >
        <SelectTrigger
          id={id + "-trigger"}
          aria-labelledby={id}
          className="w-full min-w-0"
          title={options.find((o) => o.value === value)?.label}
        >
          <SelectValue
            className="block min-w-0 truncate text-start"
            placeholder={placeholder}
          />
        </SelectTrigger>
        <SelectContent align="start" alignItemWithTrigger={false}>
          {options.map((option) => (
            <SelectItem
              key={option.value}
              value={option.value}
              disabled={option.disabled}
              className="data-[highlighted]:bg-accent data-[selected]:bg-muted data-[highlighted]:text-accent-foreground [&>span:first-child]:min-w-0 [&>span:first-child]:shrink"
            >
              <span className="min-w-0 whitespace-normal break-all">
                {option.label}
              </span>
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  )
}
export function CloudApplication({
  token,
  user,
  close,
  accepted,
  authorize,
}: Props) {
  const key = "monkeyai.web.cloud-application:" + user
  const nameInput = useRef<HTMLInputElement>(null)
  const nameErrorId = useId()
  const [open, setOpen] = useState(true)
  const acceptedEnvironment = useRef<Environment | null>(null)
  const [pending, setPending] = useState<Application | null>(() => {
    const raw = localStorage.getItem(key)
    return raw ? JSON.parse(raw) : null
  })
  const [name, setName] = useState(pending?.name || "我的云电脑"),
    [choice, setChoice] = useState(""),
    [imageId, setImage] = useState<string | null>(null),
    [hostId, setHost] = useState("")
  const [catalog, setCatalog] = useState<Awaited<
      ReturnType<typeof cloudCatalog>
    > | null>(null),
    [revision, reload] = useState(0)
  const [error, setError] = useState(""),
    [needAuth, setAuth] = useState(false),
    [busy, setBusy] = useState(false),
    lock = useRef(false)
  useEffect(() => {
    const c = new AbortController()
    cloudCatalog(token, c.signal)
      .then((data) => {
        if (!c.signal.aborted) setCatalog(data)
      })
      .catch((e) => {
        if (!c.signal.aborted) {
          setError(e.message)
          setAuth(e instanceof CloudError && e.authorization)
        }
      })
    return () => c.abort()
  }, [token, revision])
  const spec = catalog?.specs.find((s) => s.id + "/" + s.version === choice),
    images = catalog?.images,
    image =
      imageId === null
        ? images?.find((i) => i.is_default) ||
          (images?.length === 1 ? images[0] : undefined)
        : images?.find((i) => i.id === imageId)
  const host = catalog?.hosts.find(
    (h) =>
      h.available &&
      (!hostId || h.id === hostId) &&
      (!image || image.architectures.includes(h.architecture))
  )
  const price = spec && host ? estimate(spec, host) : null
  const issue = !catalog
    ? ""
    : !catalog.specs.length
      ? "暂无可用规格，请联系管理员。"
      : !images?.length
        ? "暂无可用系统镜像，请联系管理员。"
        : !catalog.hosts.some((h) => h.available)
          ? "暂无可用宿主机，请联系管理员。"
          : !host
            ? "没有与所选镜像匹配的可用宿主机，请更换选择。"
            : spec && price === null
              ? "无法确认价格，请刷新配置。"
              : ""
  const validName =
    !!name.trim() &&
    new TextEncoder().encode(name.trim()).length <= 128 &&
    !Array.from(name.trim()).some(
      (c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127
    )
  function refresh() {
    setCatalog(null)
    setError("")
    setAuth(false)
    reload((n) => n + 1)
  }
  async function submit() {
    if (
      !open || lock.current ||
      (!pending && !(spec && image && host && validName && price !== null))
    )
      return
    lock.current = true
    setBusy(true)
    setError("")
    setAuth(false)
    let submitted: Application | null = null
    try {
      // 保存原请求再发送；回执丢失时不能用一个新键重扣积分。
      const old = localStorage.getItem(key)
      if (old && !pending) {
        setPending(JSON.parse(old))
        return
      }
      const body = pending || {
        name: name.trim(),
        specification_id: spec!.id,
        specification_version: spec!.version,
        image_id: image!.id,
        ...(hostId ? { host_id: hostId } : {}),
        request_key: crypto.randomUUID(),
      }
      localStorage.setItem(key, JSON.stringify(body))
      submitted = body
      const env = await createEnvironment(token, body)
      localStorage.removeItem(key)
      acceptedEnvironment.current = env
      setOpen(false)
    } catch (e) {
      if (
        e instanceof CloudError &&
        e.status >= 400 &&
        e.status < 500 &&
        e.status !== 408
      ) {
        localStorage.removeItem(key)
        setPending(null)
        setAuth(e.authorization)
        if (e.code.startsWith("specification_")) {
          setChoice("")
          refresh()
        }
        setError(e.message)
      } else {
        if (submitted) setPending(submitted)
        setError("未能确认申请结果。请恢复原申请，不要重复申请。")
      }
    } finally {
      lock.current = false
      setBusy(false)
    }
  }
  return (
    <Dialog
      open={open}
      onOpenChange={(v) => {
        if (!v && !lock.current) setOpen(false)
      }}
      onOpenChangeComplete={(v) => {
        if (v) return
        if (acceptedEnvironment.current) accepted(acceptedEnvironment.current)
        else close()
      }}
    >
      <DialogContent
        closeLabel="关闭"
        showCloseButton={!busy}
        initialFocus={pending ? undefined : nameInput}
        className="max-h-[85vh] grid-cols-[minmax(0,1fr)] overflow-y-auto overscroll-contain shadow-lg sm:max-w-md"
      >
        <DialogHeader className="min-w-0 pe-8">
          <DialogTitle>申请云电脑</DialogTitle>
          <DialogDescription>
            {pending
              ? "已有一笔申请等待确认。恢复时会使用原配置，不会重复扣费。"
              : "为当前账号创建一台可从浏览器连接的云电脑。"}
          </DialogDescription>
        </DialogHeader>
        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault()
            void submit()
          }}
        >
          {pending ? (
            <p>待确认的云电脑：{pending.name}</p>
          ) : (
            <fieldset disabled={busy} className="grid min-w-0 gap-4">
              <label className={field}>
                设备名称
                <Input
                  ref={nameInput}
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  aria-invalid={!validName}
                  aria-describedby={!validName ? nameErrorId : undefined}
                />
              </label>
              {!validName && (
                <p id={nameErrorId} className="text-sm text-destructive">
                  请输入有效名称，最多 128 字节。
                </p>
              )}
              <ApplicationSelect
                label="配置规格"
                placeholder="请选择规格"
                disabled={busy || !catalog?.specs.length}
                value={spec ? choice : null}
                onChange={setChoice}
                options={(catalog?.specs ?? []).map((s) => ({
                  value: s.id + "/" + s.version,
                  label:
                    s.cpu_millis / 1000 +
                    " 核 · " +
                    s.memory_bytes / 1024 ** 3 +
                    " GB",
                }))}
              />
              <ApplicationSelect
                label="系统镜像"
                placeholder="请选择镜像"
                disabled={busy || !images?.length}
                value={image?.id ?? null}
                onChange={setImage}
                options={(images ?? []).map((i) => ({
                  value: i.id,
                  label: i.display_name + (i.is_default ? "（默认）" : ""),
                }))}
              />
              <ApplicationSelect
                label="宿主机"
                disabled={busy || !catalog?.hosts.length}
                value={hostId}
                onChange={setHost}
                options={[
                  { value: "", label: "自动调度" },
                  ...(catalog?.hosts ?? []).map((h) => ({
                    value: h.id,
                    label: (h.name || h.id) + " · " + h.architecture,
                    disabled: !h.available,
                  })),
                ]}
              />
              <div className="space-y-1" role="status">
                <p className="text-sm">
                  {price === null ? (
                    <span className="text-muted-foreground">
                      {!catalog && !error
                        ? "正在获取可用配置…"
                        : !spec
                          ? "选择规格后显示预计费用"
                          : "暂无报价"}
                    </span>
                  ) : price === 0 ? (
                    "免费"
                  ) : (
                    <>
                      预计每小时{" "}
                      <strong className="font-medium tabular-nums">
                        {price}
                      </strong>{" "}
                      积分
                    </>
                  )}
                </p>
                <p className="text-xs leading-relaxed text-muted-foreground">
                  收费规格创建时预付一小时，提前停止或删除不退还已购小时。
                </p>
              </div>
            </fieldset>
          )}
          {(error || issue) && (
            <p role="alert" className="text-sm text-destructive">
              {error || issue}
            </p>
          )}
          <DialogFooter className="sm:flex-wrap">
            {needAuth ? (
              <Button type="button" variant="outline" onClick={authorize}>
                重新授权
              </Button>
            ) : (
              (issue || error) &&
              !pending && (
                <Button type="button" variant="outline" onClick={refresh}>
                  刷新配置
                </Button>
              )
            )}
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              onClick={() => setOpen(false)}
            >
              取消
            </Button>
            <Button
              type="submit"
              loading={busy}
              disabled={
                busy ||
                needAuth ||
                (!pending &&
                  (!validName || price === null || !image || !!issue))
              }
            >
              {busy ? "正在提交…" : pending ? "恢复原申请" : "确认申请"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
