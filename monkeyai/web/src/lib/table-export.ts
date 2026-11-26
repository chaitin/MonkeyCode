export const TABLE_EXPORT_LIMIT = 5000

export type CsvColumn<T> = readonly [
  string,
  (item: T) => string | number | null | undefined,
]
export type ExportPage<T> = { items: T[]; total?: number; has_next?: boolean }

export function tableExportPath(listPath: string) {
  const [path, search] = listPath.split("?")
  const query = new URLSearchParams(search)
  query.set("page", "1")
  query.set("page_size", String(TABLE_EXPORT_LIMIT))
  return path + "?" + query.toString()
}

function csvCell(value: string | number | null | undefined) {
  let text = String(value ?? "")
  // Quoting alone does not prevent spreadsheet software from evaluating formulas.
  if (
    /^[\s\p{Cc}]*[=+@\-＝＋＠－]/u.test(text) &&
    !/^-?\d+(?:\.\d+)?$/.test(text)
  )
    text = "'" + text
  return '"' + text.replaceAll('"', '""') + '"'
}

export function tableCsv<T>(
  page: ExportPage<T>,
  columns: readonly CsvColumn<T>[]
) {
  const items = page.items.slice(0, TABLE_EXPORT_LIMIT)
  const rows = [columns.map(([label]) => csvCell(label)).join(",")]
  for (const item of items)
    rows.push(columns.map(([, read]) => csvCell(read(item))).join(","))
  return {
    csv: "\uFEFF" + rows.join("\r\n") + "\r\n",
    count: items.length,
    truncated:
      Boolean(page.has_next) ||
      (page.total ?? page.items.length) > items.length,
  }
}
