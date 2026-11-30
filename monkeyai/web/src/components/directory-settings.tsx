import { useEffect, useState } from "react"
import { api } from "@/lib/api"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Card, CardHeader, CardTitle, CardContent } from "@/components/ui/card"

const defaults = {
  url: "",
  base: "",
  bind_dn: "",
  ca: "",
  login_attribute: "uid",
  id_attribute: "entryUUID",
  name_attribute: "cn",
  email_attribute: "mail",
  filter: "(&(objectClass=inetOrgPerson)(!(pwdAccountLockedTime=*)))",
  auto_register: false,
}
type Config = typeof defaults
type State = { revision: number; enabled: boolean; config: Config }
type Entry = { subject: string; name: string; email: string }
type Match = {
  entry: Entry
  member_id: string
  member_name: string
  member_role: string
  member_email: string
}
const endpoint = "/api/admin/v1/ldap"
const fields: [Exclude<keyof Config, "auto_register" | "ca">, string][] = [
  ["url", "目录地址（ldaps:// 或强制 StartTLS 的 ldap://）"],
  ["base", "用户搜索基准 DN"],
  ["bind_dn", "只读服务账号 DN"],
  ["login_attribute", "登录名属性"],
  ["id_attribute", "不可变 ID 属性"],
  ["name_attribute", "姓名属性"],
  ["email_attribute", "邮箱属性"],
  ["filter", "准入条件（须排除停用账号）"],
]
export function DirectorySettings() {
  const [state, setState] = useState<State | null>(null),
    [cfg, setCfg] = useState<Config>(defaults),
    [pass, setPass] = useState(""),
    [sample, setSample] = useState(""),
    [replace, setReplace] = useState(false),
    [email, setEmail] = useState(""),
    [login, setLogin] = useState(""),
    [match, setMatch] = useState<Match | null>(null),
    [message, setMessage] = useState(""),
    [busy, setBusy] = useState(false)
  const applyState = (s: State) => {
    setState(s)
    setCfg(s.revision ? s.config : defaults)
    setMatch(null)
    setPass("")
    setReplace(false)
  }
  useEffect(() => {
    const controller = new AbortController()
    void api<State>(endpoint, { signal: controller.signal })
      .then(applyState)
      .catch((e: Error) => {
        if (e.name !== "AbortError") setMessage(e.message)
      })
    return () => controller.abort()
  }, [])
  const send = async (action: string) => {
    if (busy || !state) return
    setBusy(true)
    setMessage("")
    try {
      const binding = action === "lookup" || action === "bind"
      const body = binding
        ? {
            revision: state.revision,
            login,
            email,
            subject: match?.entry.subject,
            memberID: match?.member_id,
          }
        : action === "disable"
          ? { revision: state.revision }
          : {
              revision: state.revision,
              config: cfg,
              password: pass,
              sample,
              replace,
            }
      const result = await api<Entry | Match>(endpoint + "/" + action, {
        method: "POST",
        body: JSON.stringify(body),
      })
      if (action === "lookup") {
        setMatch(result as Match)
        return
      }
      if (action === "test") {
        const p = result as Entry
        setMessage("试连成功：" + [p.name, p.email, p.subject].join(" · "))
        return
      }
      applyState(await api<State>(endpoint))
      setMessage(
        action === "bind"
          ? "已绑定，原成员须重新通过企业目录登录。"
          : action === "disable"
            ? "已停用目录，并撤销目录成员的会话和授权。"
            : "配置已启用。"
      )
    } catch (e) {
      setMatch(null)
      setMessage((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <Card className="order-1">
      <CardHeader>
        <CardTitle>企业目录认证（LDAP）</CardTitle>
      </CardHeader>
      <CardContent>
        <details>
          <summary>
            配置目录及成员绑定 ·{" "}
            {state ? (state.enabled ? "已启用" : "未启用") : "未加载"}
          </summary>
          <fieldset disabled={busy || !state} className="mt-4 grid gap-4">
            <p>
              先用样例账号测试搜索范围。服务账号只需读取权限，企业密码不会保存。
            </p>
            <div className="flex gap-2">
              <Button
                variant="outline"
                onClick={() =>
                  setCfg({
                    ...cfg,
                    login_attribute: defaults.login_attribute,
                    id_attribute: defaults.id_attribute,
                    filter: defaults.filter,
                  })
                }
              >
                OpenLDAP 模板
              </Button>
              <Button
                variant="outline"
                onClick={() =>
                  setCfg({
                    ...cfg,
                    login_attribute: "sAMAccountName",
                    id_attribute: "objectGUID",
                    filter:
                      "(&(objectCategory=person)(objectClass=user)(!(userAccountControl:1.2.840.113556.1.4.803:=2)))",
                  })
                }
              >
                Active Directory 模板
              </Button>
            </div>
            {fields.map(([k, label]) => (
              <label key={k}>
                {label}
                <Input
                  value={cfg[k]}
                  onChange={(e) => setCfg({ ...cfg, [k]: e.target.value })}
                />
              </label>
            ))}
            <label>
              企业 CA（PEM，留空使用系统信任库）
              <textarea
                className="block w-full rounded border p-2"
                value={cfg.ca}
                onChange={(e) => setCfg({ ...cfg, ca: e.target.value })}
              />
            </label>
            <label>
              服务账号密码
              <Input
                type="password"
                autoComplete="new-password"
                placeholder="未变更时留空"
                value={pass}
                onChange={(e) => setPass(e.target.value)}
              />
            </label>
            <label>
              样例目录登录名
              <Input
                value={sample}
                onChange={(e) => setSample(e.target.value)}
              />
            </label>
            <label>
              <input
                type="checkbox"
                checked={cfg.auto_register}
                onChange={(e) =>
                  setCfg({ ...cfg, auto_register: e.target.checked })
                }
              />{" "}
              允许范围内的新员工首次登录占用席位并建号（同邮箱不自动关联）
            </label>
            {state && !state.enabled && state.revision > 0 && (
              <label>
                <input
                  type="checkbox"
                  checked={replace}
                  onChange={(e) => setReplace(e.target.checked)}
                />{" "}
                替换为不同目录，不继承旧目录身份
              </label>
            )}
            <div className="flex gap-2">
              <Button variant="outline" onClick={() => void send("test")}>
                仅测试
              </Button>
              <Button onClick={() => void send("save")}>验证并启用</Button>
              {state?.enabled && (
                <Button
                  variant="destructive"
                  onClick={() => {
                    if (
                      window.confirm(
                        "停用后，所有目录成员须重新登录。确定停用？"
                      )
                    )
                      void send("disable")
                  }}
                >
                  停用目录
                </Button>
              )}
            </div>
            {state?.enabled && (
              <>
                <h3>将已有成员切换为目录认证</h3>
                <label>
                  本地成员邮箱
                  <Input
                    type="email"
                    value={email}
                    onChange={(e) => {
                      setEmail(e.target.value)
                      setMatch(null)
                    }}
                  />
                </label>
                <label>
                  目录登录名
                  <Input
                    value={login}
                    onChange={(e) => {
                      setLogin(e.target.value)
                      setMatch(null)
                    }}
                  />
                </label>
                <Button variant="outline" onClick={() => void send("lookup")}>
                  核对双方身份
                </Button>
                {match && (
                  <div className="space-y-3 rounded border p-3">
                    <p>
                      本地：{match.member_name} · {match.member_email} ·{" "}
                      {match.member_role}
                    </p>
                    <p>
                      目录：{match.entry.name} · {match.entry.email} ·{" "}
                      {match.entry.subject}
                    </p>
                    <p>
                      请用工号或人事记录确认是同一人。绑定会撤销原会话并关闭原登录方式，保留数据和权限。
                    </p>
                    <Button onClick={() => void send("bind")}>
                      已核实为同一人，确认绑定
                    </Button>
                  </div>
                )}
              </>
            )}
          </fieldset>
        </details>
        {message && (
          <p role="status" className="mt-3">
            {message}
          </p>
        )}
      </CardContent>
    </Card>
  )
}
