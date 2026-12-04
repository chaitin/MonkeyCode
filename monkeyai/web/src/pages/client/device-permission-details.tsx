import { useState } from "react"
import { Button } from "@/components/ui/button"
import { deviceToolAction } from "@/lib/device-workspace"
import type { DevicePermission } from "@/lib/device-permissions"
import { CopyText } from "./device-chat-message"

const record = (v: unknown): Record<string, unknown> =>
  v && typeof v === "object" && !Array.isArray(v)
    ? Object.fromEntries(Object.entries(v))
    : {}

function visiblePath(path: string, cwd: string) {
  const normalized = path.replaceAll("\\", "/")
  const root = cwd.replaceAll("\\", "/").replace(/\/+$/, "")
  const windows = /^[a-z]:\//i.test(normalized)
  const target = windows ? normalized.toLowerCase() : normalized
  const base = windows ? root.toLowerCase() : root
  if (cwd && (target === base || (target === "/" && !base))) return "."
  if (cwd && target.startsWith(base + "/"))
    return normalized.slice(root.length + 1)
  return normalized.startsWith("/") || windows
    ? normalized.split("/").filter(Boolean).at(-1) || path
    : path
}

function DetailText({
  value,
  prose = false,
}: {
  value: string
  prose?: boolean
}) {
  const [expanded, setExpanded] = useState(false)
  const shown = expanded
    ? value
    : value.slice(0, 16_000).split("\n").slice(0, 120).join("\n")
  if (!value) return <p className="text-xs text-muted-foreground">空内容</p>
  return (
    <>
      <pre className={prose ? "da-prose" : undefined}>{shown}</pre>
      {shown.length < value.length && (
        <Button size="xs" variant="link" onClick={() => setExpanded(true)}>
          显示完整内容
        </Button>
      )}
    </>
  )
}

function Section({
  title,
  value,
  tone,
}: {
  title: string
  value: string
  tone?: "before" | "after"
}) {
  return (
    <section
      className="da-section"
      data-tone={tone}
      data-command={title === "命令" || undefined}
    >
      <div className="da-section-heading">
        <span>{title}</span>
        <CopyText text={value} action={"复制" + title} />
      </div>
      <DetailText
        value={value}
        prose={title === "任务说明" || title === "处理要求"}
      />
    </section>
  )
}

function Parameters({ value }: { value: unknown }) {
  if (value === undefined)
    return <p className="text-xs text-muted-foreground">无参数</p>
  const json = JSON.stringify(value, null, 2)
  const fields = Object.entries(record(value))
  return (
    <section className="da-section">
      <div className="da-section-heading">
        <span>参数</span>
        <CopyText text={json} action="复制参数" />
      </div>
      {fields.length ? (
        <dl className="da-input-fields">
          {fields.map(([key, v]) => (
            <div key={key}>
              <dt title={key}>
                <code>{key}</code>
              </dt>
              <dd>
                <DetailText
                  value={
                    typeof v === "string" && v ? v : JSON.stringify(v, null, 2)
                  }
                />
              </dd>
            </div>
          ))}
        </dl>
      ) : (
        <DetailText value={json} />
      )}
    </section>
  )
}

const fieldLabels: Record<string, string> = {
  pattern: "匹配条件",
  include: "文件类型",
  url: "网址",
  query: "搜索词",
  subagent_type: "执行角色",
  task_id: "任务",
  operation: "操作",
  to: "接收方",
  name: "名称",
  skill: "技能",
}

export function DevicePermissionDetails({
  call,
  cwd,
}: {
  call: DevicePermission["toolCall"]
  cwd: string
}) {
  const name = call.name || "",
    input = record(call.rawInput)
  const action = deviceToolAction(name, input)
  const command = ["Bash", "PowerShell", "Cmd"].includes(name),
    agent = name === "Agent"
  const path = [input.file_path, input.notebook_path, input.path].find(
    (v): v is string => typeof v === "string" && !!v
  )
  const file = path ? visiblePath(path, cwd) : ""
  const description =
    typeof input.description === "string" ? input.description.trim() : ""
  const isFile = ["Read", "Write", "Edit", "NotebookEdit"].includes(name)
  const search = name === "Glob" || name === "Grep"
  const target = isFile
    ? file.split(/[\\/]/).at(-1)
    : name === "LSP" || (search && !input.pattern)
      ? file
      : ""
  // 未知工具的 description 是输入数据，不能当成可信的审批用途。
  const purpose =
    ((command || agent) && description) ||
    (action
      ? action + (target ? " " + target : "")
      : name || call.title || "工具")
  const fields: [string, string][] = []
  if (command && cwd) fields.push(["工作目录", cwd])
  if (file || (search && cwd))
    fields.push([search ? "搜索范围" : "文件", file || "."])
  for (const [key, label] of Object.entries(fieldLabels))
    if (typeof input[key] === "string") fields.push([label, input[key]])
  if (name === "Read" && typeof input.offset === "number")
    fields.push(["起始行", String(input.offset + 1)])
  if (typeof input.limit === "number")
    fields.push(["行数上限", String(input.limit)])
  if (typeof input.timeout === "number")
    fields.push(["超时时间", input.timeout + " 毫秒"])
  if (input.run_in_background === true) fields.push(["执行方式", "后台执行"])
  const sections: [string, string][] = []
  const edits =
    name === "Edit"
      ? (Array.isArray(input.edits) ? input.edits.map(record) : [input]).filter(
          (edit) =>
            typeof edit.old_string === "string" ||
            typeof edit.new_string === "string"
        )
      : []
  if (action) {
    if (command && typeof input.command === "string")
      sections.push(["命令", input.command])
    if (name === "ExecuteCode" && typeof input.code === "string")
      sections.push(["程序代码", input.code])
    if (name === "Write" && typeof input.content === "string")
      sections.push(["写入内容", input.content])
    if (name === "NotebookEdit" && typeof input.new_source === "string")
      sections.push(["写入内容", input.new_source])
    if (name === "apply_patch" && typeof input.patch === "string")
      sections.push(["修改补丁", input.patch])
  }
  const showParameters =
    !action ||
    (!sections.length &&
      !fields.length &&
      !edits.length &&
      !input.prompt &&
      call.rawInput != null)
  return (
    <>
      <div
        data-permission-purpose
        className="select-text whitespace-pre-wrap break-words text-sm font-medium"
      >
        {purpose}
      </div>
      <details className="min-w-0 text-sm">
        <summary className="cursor-pointer text-muted-foreground hover:text-foreground">
          查看详情
        </summary>
        <div className="mt-3">
          <div className="da-details">
            <div className="da-heading">
              <code title={name}>{name || "工具"}</code>
              <span>待确认</span>
            </div>
            <div className="da-body">
              <div className="da-identity">
                <code tabIndex={0} title={name}>
                  {name || "工具"}
                </code>
                {name && <CopyText text={name} action="复制工具名" />}
              </div>
              {action && description && (
                <p className="select-text text-muted-foreground">
                  {description}
                </p>
              )}
              {action && fields.length > 0 && (
                <dl className="da-fields">
                  {fields.map(([label, value]) => (
                    <div key={label}>
                      <dt>{label}</dt>
                      <dd>
                        <span>{value}</span>
                        {label === "工作目录" && (
                          <CopyText text={value} action="复制工作目录" />
                        )}
                      </dd>
                    </div>
                  ))}
                </dl>
              )}
              {showParameters && <Parameters value={call.rawInput} />}
              {action && typeof input.prompt === "string" && (
                <Section
                  title={agent ? "任务说明" : "处理要求"}
                  value={input.prompt}
                />
              )}
            </div>
            {sections.map(([title, value], i) => (
              <Section key={i} title={title} value={value} />
            ))}
            {edits.map((edit, i) => (
              <section key={i} className="min-w-0">
                <div className="da-change-heading">
                  修改 {i + 1}
                  {edit.replace_all === true && <span>替换全部匹配</span>}
                </div>
                <div className="da-diff">
                  <Section
                    title="修改前"
                    value={
                      typeof edit.old_string === "string" ? edit.old_string : ""
                    }
                    tone="before"
                  />
                  <Section
                    title="修改后"
                    value={
                      typeof edit.new_string === "string" ? edit.new_string : ""
                    }
                    tone="after"
                  />
                </div>
              </section>
            ))}
          </div>
        </div>
      </details>
    </>
  )
}
