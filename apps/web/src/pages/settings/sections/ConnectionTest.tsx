/**
 * [INPUT]: 本机 MCP 配置、连接器测试接口和原始工具目录。
 * [OUTPUT]: 连接测试反馈与单行工具目录，完整名称和说明按需展开。
 * [POS]: 编辑弹窗与列表操作共用的连接测试界面。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import type { LocalMcpTestResult } from '@monkeyai/protocol'
import { Button } from '@monkeyai/ui/components/button'
import { Spinner } from '@monkeyai/ui/components/spinner'
import { useSettings, type McpServer, type ServerConnector } from '@/features/settings/store'
import { errorMessage } from '@/shared/errors'
import { ToolCatalogItem } from '@/entities/tool-call/ToolCatalogItem'

// 连接测试的两个入口共用这里：编辑弹窗里按当前填写的内容测并把结果摆在表单下面；列表行菜单里对已保存的配置测并用 toast 报结果。
// 本机 MCP 由运行时直接握手（_monkeyai/config/mcp/test），服务端连接器仍走控制面的测试接口。

type Translate = ReturnType<typeof useTranslation>['t']

/** 结果的一句话摘要：成功报工具数，失败报分类原因；原始错误文本另行展示 */
export function mcpTestSummary(t: Translate, result: LocalMcpTestResult): string {
  if (result.ok) return result.tools.length ? t('settings.tools.tested', { count: result.tools.length }) : t('settings.tools.testedEmpty')
  const reason = result.code && result.code !== 'unknown' ? t('settings.tools.testErrors.' + result.code, { defaultValue: '' }) : ''
  return reason ? `${t('settings.tools.testFailed')}: ${reason}` : t('settings.tools.testFailed')
}

/** 行菜单用：测已保存的本机 MCP（视图里的空值由运行时用磁盘上的值补齐） */
export function useLocalMcpTest() {
  const { t } = useTranslation()
  const test = useSettings((s) => s.testMcp)
  const busy = useRef(false)
  return async (server: McpServer) => {
    if (busy.current) return
    busy.current = true
    try {
      const result = await test(server)
      if (result.ok) toast.success(mcpTestSummary(t, result))
      else toast.error(result.error ? `${mcpTestSummary(t, result)}\n${result.error}` : mcpTestSummary(t, result))
    } catch (error) {
      toast.error(errorMessage(error))
    } finally {
      busy.current = false
    }
  }
}

/** 行菜单用：无需授权的服务端连接器直接测；需要凭证的在"凭证与工具"里按凭证测 */
export function useServerConnectorTest() {
  const { t } = useTranslation()
  const test = useSettings((s) => s.testConnector)
  const busy = useRef(false)
  return async (connector: ServerConnector) => {
    if (busy.current) return
    busy.current = true
    try {
      const result = await test(connector.id)
      toast.success(t('settings.tools.tested', { count: result.tool_count }))
    } catch (error) {
      toast.error(errorMessage(error))
    } finally {
      busy.current = false
    }
  }
}

/** 编辑弹窗里的测试区：按钮 + 结果。表单内容一变就清掉上次的结果，免得旧结果被当成现在的 */
export function LocalMcpTestPanel({ server, valid }: { server: McpServer; valid: boolean }) {
  const { t } = useTranslation()
  const test = useSettings((s) => s.testMcp)
  const [testing, setTesting] = useState(false)
  const [outcome, setOutcome] = useState<{ result: LocalMcpTestResult } | { error: unknown } | null>(null)
  const busy = useRef(false), active = useRef(true)
  const fingerprint = JSON.stringify(server)
  // 表单在测试进行中又改了：回来的结果说的是旧配置，丢掉
  const latest = useRef(fingerprint)
  latest.current = fingerprint
  useEffect(() => { setOutcome(null) }, [fingerprint])
  useEffect(() => {
    active.current = true
    return () => { active.current = false }
  }, [])
  const run = async () => {
    if (busy.current) return
    busy.current = true
    const tested = fingerprint
    setTesting(true)
    setOutcome(null)
    try {
      const result = await test(server)
      if (active.current && latest.current === tested) setOutcome({ result })
    } catch (error) {
      if (active.current && latest.current === tested) setOutcome({ error })
    } finally {
      busy.current = false
      if (active.current) setTesting(false)
    }
  }
  const result = outcome && 'result' in outcome ? outcome.result : null
  return (
    <section aria-label={t('settings.tools.test')} className="space-y-3 rounded-md border p-3">
      <div className="flex items-start justify-between gap-3">
        <p className="text-xs leading-relaxed text-muted-foreground">{t('settings.tools.testHint')}</p>
        <Button type="button" size="sm" variant="outline" className="shrink-0" disabled={!valid || testing} onClick={() => void run()}>
          {testing && <Spinner />}
          {t(testing ? 'settings.tools.testing' : 'settings.tools.test')}
        </Button>
      </div>
      {outcome && 'error' in outcome && <p role="alert" className="text-sm break-words text-destructive">{errorMessage(outcome.error)}</p>}
      {result && result.ok && (
        <div className="space-y-2">
          <p role="status" className="text-sm">{mcpTestSummary(t, result)}</p>
          {result.server && <p className="text-xs text-muted-foreground">{t('settings.tools.testServer', { name: result.server.name, version: result.server.version })}</p>}
          {result.tools.length > 0 && (
            <ul className="max-h-40 divide-y overflow-auto rounded-md border">
              {result.tools.map((tool) => (
                <li key={tool.name} className="min-w-0 px-3">
                  <ToolCatalogItem name={tool.name} description={tool.description} />
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      {result && !result.ok && (
        <div role="alert" className="space-y-2">
          <p className="text-sm text-destructive">{mcpTestSummary(t, result)}</p>
          {result.error && <pre className="max-h-32 overflow-auto rounded-md bg-muted/50 p-2 font-mono text-xs break-words whitespace-pre-wrap">{result.error}</pre>}
          {result.stderr && (
            <details className="text-xs">
              <summary className="cursor-pointer text-muted-foreground">{t('settings.tools.stderr')}</summary>
              <pre className="mt-2 max-h-32 overflow-auto rounded-md bg-muted/50 p-2 font-mono break-words whitespace-pre-wrap">{result.stderr}</pre>
            </details>
          )}
        </div>
      )}
    </section>
  )
}
