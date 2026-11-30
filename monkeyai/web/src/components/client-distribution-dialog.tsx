import { useEffect, useRef, useState } from "react"
import { api } from "@/lib/api"
import {
  uploadBase,
  uploadArchives,
  matchArchives,
  type ResourceUpload,
} from "@/lib/resource-upload"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
  DialogDescription,
} from "@/components/ui/dialog"

const base = "/api/admin/v1/client-distribution"
type Dest = {
  kind: "instance" | "oss"
  endpoint?: string
  region?: string
  bucket?: string
  prefix?: string
  access_key?: string
  download_root?: string
}
type State = {
  mode: "online" | "offline"
  destination: Dest
  revision: number
  previous: string
  version: string
  has_secret: boolean
}
type Preview = {
  publisher_id: string
  version: string
  targets: string[]
  package_sha256: string
  revision: number
  destination: string
  oem_profile?: { product_name: string }
}
const fields = {
  endpoint: "写入端点（HTTPS）",
  region: "区域",
  bucket: "桶名",
  prefix: "对象前缀",
  access_key: "访问密钥标识",
  download_root: "下载根地址（HTTPS，以 / 结尾）",
} as const
export function ClientDistributionDialog() {
  return (
    <Dialog>
      <DialogTrigger render={<Button variant="outline" />}>
        客户端分发
      </DialogTrigger>
      <DialogContent className="max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>客户端分发</DialogTitle>
          <DialogDescription>
            管理安装包的更新源与发布版本。保存存储配置不会迁移已发布文件。
          </DialogDescription>
        </DialogHeader>
        <DistributionForm />
      </DialogContent>
    </Dialog>
  )
}
function DistributionForm() {
  const [state, setState] = useState<State | null>(null),
    [secret, setSecret] = useState(""),
    [file, setFile] = useState<File | null>(null),
    [uploads, setUploads] = useState<ResourceUpload[]>([]),
    [selected, select] = useState(""),
    [preview, setPreview] = useState<Preview | null>(null),
    [busy, setBusy] = useState(false),
    [notice, setNotice] = useState(""),
    [dirty, setDirty] = useState(false)
  const request = useRef<AbortController | null>(null)
  function load(signal: AbortSignal) {
    return Promise.all([
      api<State>(base, { signal }),
      api<{ items: ResourceUpload[] }>(uploadBase, { signal }),
    ])
  }
  function apply([s, u]: [State, { items: ResourceUpload[] }]) {
    setState(s)
    setSecret("")
    setDirty(false)
    setUploads(u.items.filter((x) => x.purpose === "client"))
  }
  useEffect(() => {
    const c = new AbortController()
    void load(c.signal)
      .then((v) => {
        if (!c.signal.aborted) apply(v)
      })
      .catch((e) => {
        if (!c.signal.aborted) setNotice(String(e))
      })
    return () => {
      c.abort()
      request.current?.abort()
    }
  }, [])
  async function reload(signal: AbortSignal) {
    const v = await load(signal)
    if (!signal.aborted) apply(v)
  }
  async function run(fn: (signal: AbortSignal) => Promise<string>) {
    if (request.current) return
    const c = new AbortController()
    request.current = c
    setBusy(true)
    setNotice("")
    try {
      setNotice(await fn(c.signal))
    } catch (e) {
      if (!c.signal.aborted)
        setNotice(e instanceof Error ? e.message : String(e))
    } finally {
      request.current = null
      setBusy(false)
    }
  }
  if (!state) return <p role="status">{notice || "读取设置中…"}</p>
  const save = () =>
    run(async (signal) => {
      await api(base, {
        method: "PUT",
        signal,
        body: JSON.stringify({
          mode: state.mode,
          destination: state.destination,
          secret,
          revision: state.revision,
        }),
      })
      await reload(signal)
      setPreview(null)
      return "配置已保存"
    })
  function change(next: State) {
    setState(next)
    setDirty(true)
    setPreview(null)
  }
  const upload = () =>
    run(async (signal) => {
      if (!file) throw Error("请选择 ZIP")
      let session = uploads.find((x) => x.id === selected)
      if (!session) {
        session = await api<ResourceUpload>(uploadBase, {
          method: "POST",
          signal,
          body: JSON.stringify({
            purpose: "client",
            files: [{ name: file.name, size: file.size }],
          }),
        })
        setUploads((x) => [session!, ...x])
        select(session.id)
      } else {
        session = await api<ResourceUpload>(uploadBase + "/" + session.id, {
          signal,
        })
      }
      if (!matchArchives([file], session.files))
        throw Error("请选择与上传会话相同的原文件")
      await uploadArchives(session, [file], signal, (p) =>
        setNotice(
          "上传中：" +
            Math.floor(
              (100 * (p.chunks.reduce((n, x) => n + x.size, 0) + p.loaded)) /
                file.size
            ) +
            "%"
        )
      )
      setNotice("正在校验资源包…")
      setPreview(
        await api<Preview>(base + "/preview", {
          method: "POST",
          signal,
          body: JSON.stringify({ upload_id: session.id }),
        })
      )
      return "预览完成，尚未发布"
    })
  return (
    <fieldset disabled={busy} className="grid gap-3 text-sm">
      <p>已发布版本：{state.version || "暂无"}</p>
      <label>
        更新模式{" "}
        <select
          value={state.mode}
          onChange={(e) =>
            change({ ...state, mode: e.target.value as State["mode"] })
          }
        >
          <option value="online">厂商在线源</option>
          <option value="offline">实例离线源</option>
        </select>
      </label>
      <label>
        发布存储{" "}
        <select
          value={state.destination.kind}
          onChange={(e) =>
            change({
              ...state,
              destination: { kind: e.target.value as Dest["kind"] },
            })
          }
        >
          <option value="instance">实例默认存储（标准部署为 RustFS）</option>
          <option value="oss">第三方 OSS</option>
        </select>
      </label>
      {state.destination.kind === "oss" && (
        <>
          {(Object.keys(fields) as (keyof typeof fields)[]).map((k) => (
            <label key={k}>
              {fields[k]}
              <input
                className="block w-full rounded border p-1"
                value={state.destination[k] ?? ""}
                onChange={(e) =>
                  change({
                    ...state,
                    destination: { ...state.destination, [k]: e.target.value },
                  })
                }
              />
            </label>
          ))}
          <label>
            访问密钥
            <input
              type="password"
              autoComplete="new-password"
              className="block w-full rounded border p-1"
              placeholder={
                state.has_secret ? "已配置；目标未变可留空" : "请输入密钥"
              }
              value={secret}
              onChange={(e) => {
                setSecret(e.target.value)
                setDirty(true)
                setPreview(null)
              }}
            />
          </label>
        </>
      )}
      <div className="flex gap-2">
        <Button onClick={save} disabled={!dirty}>
          保存配置
        </Button>
        <Button
          variant="outline"
          disabled={dirty}
          onClick={() =>
            run(async (signal) => {
              await api(base + "/test", { method: "POST", signal })
              return "写入、匿名下载和断点续传测试通过"
            })
          }
        >
          测试已保存的存储
        </Button>
      </div>
      <hr />
      <label>
        上传会话{" "}
        <select
          value={selected}
          onChange={(e) => {
            select(e.target.value)
            setPreview(null)
          }}
        >
          <option value="">新建上传</option>
          {uploads.map((u) => (
            <option key={u.id} value={u.id}>
              {u.files[0].name} · {u.id.slice(0, 8)}
            </option>
          ))}
        </select>
      </label>
      <input
        aria-label="客户端资源包"
        type="file"
        accept=".zip"
        onChange={(e) => {
          setFile(e.target.files?.[0] ?? null)
          setPreview(null)
        }}
      />
      <div className="flex gap-2">
        <Button disabled={dirty || !file} onClick={upload}>
          上传或续传并预览
        </Button>
        {selected && (
          <Button
            variant="outline"
            onClick={() =>
              run(async (signal) => {
                await api(uploadBase + "/" + selected, {
                  method: "DELETE",
                  signal,
                })
                select("")
                setPreview(null)
                await reload(signal)
                return "已放弃上传"
              })
            }
          >
            放弃会话
          </Button>
        )}
      </div>
      {preview && (
        <>
          <p>
            {preview.publisher_id} · {preview.version} ·{" "}
            {preview.oem_profile?.product_name || "通用版"} ·{" "}
            {preview.targets.join("、")} →{" "}
            {preview.destination === "oss" ? "第三方 OSS" : "实例存储"}
          </p>
          <Button
            disabled={dirty}
            onClick={() =>
              run(async (signal) => {
                await api(base + "/publish", {
                  method: "POST",
                  signal,
                  body: JSON.stringify({
                    upload_id: selected,
                    package_sha256: preview.package_sha256,
                    revision: preview.revision,
                  }),
                })
                select("")
                setPreview(null)
                await reload(signal)
                return "发布成功"
              })
            }
          >
            确认发布此版本
          </Button>
        </>
      )}
      {state.previous && (
        <Button
          variant="outline"
          disabled={dirty}
          onClick={() =>
            run(async (signal) => {
              await api(base + "/rollback", {
                method: "POST",
                signal,
                body: JSON.stringify({ revision: state.revision }),
              })
              setPreview(null)
              await reload(signal)
              return "已切回上一发布版本"
            })
          }
        >
          回滚到上一发布版本
        </Button>
      )}
      <p role="status" aria-live="polite">
        {notice}
      </p>
    </fieldset>
  )
}
