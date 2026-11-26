import { useEffect, useRef, useState } from "react"
import { Download01Icon } from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"
import { useTranslation } from "react-i18next"
import { Button } from "@/components/ui/button"
import { useAppToast } from "@/components/animated-toast-provider"
import { api } from "@/lib/api"
import {
  tableCsv,
  tableExportPath,
  type CsvColumn,
  type ExportPage,
} from "@/lib/table-export"

export function TableExportButton<T>({
  path,
  name,
  columns,
}: {
  path: string
  name: string
  columns: readonly CsvColumn<T>[]
}) {
  const { t } = useTranslation()
  const { showToast } = useAppToast()
  const active = useRef<AbortController | null>(null)
  const [busy, setBusy] = useState(false)
  useEffect(() => () => active.current?.abort(), [])

  async function download() {
    if (active.current) return
    const controller = new AbortController()
    active.current = controller
    setBusy(true)
    try {
      const page = await api<ExportPage<T>>(tableExportPath(path), {
        signal: controller.signal,
      })
      if (controller.signal.aborted) return
      if (!page.items.length) {
        showToast({
          status: "info",
          title: t("common.exportEmpty"),
        })
        return
      }
      const { csv, count, truncated } = tableCsv(page, columns)
      const url = URL.createObjectURL(
        new Blob([csv], { type: "text/csv;charset=utf-8" })
      )
      const link = document.createElement("a")
      try {
        link.href = url
        link.download = name + ".csv"
        document.body.append(link)
        link.click()
      } finally {
        link.remove()
        window.setTimeout(() => URL.revokeObjectURL(url), 1000)
      }
      showToast({
        status: "success",
        title: t(truncated ? "common.exportLimited" : "common.exportDone", { rows: count }),
      })
    } catch (error) {
      if (!controller.signal.aborted)
        showToast({
          status: "error",
          title: t("common.exportFailed"),
          description: error instanceof Error ? error.message : undefined,
        })
    } finally {
      active.current = null
      if (!controller.signal.aborted) setBusy(false)
    }
  }
  return (
    <Button
      type="button"
      variant="outline"
      className="ms-auto"
      loading={busy}
      onClick={download}
    >
      {!busy && (
        <HugeiconsIcon
          icon={Download01Icon}
          data-icon="inline-start"
          aria-hidden="true"
        />
      )}
      {t("common.export")}
    </Button>
  )
}
