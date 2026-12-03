import { useEffect, useRef, useState } from "react"
import { HugeiconsIcon } from "@hugeicons/react"
import { AiVideo01Icon, ArrowRight01Icon, AudioWaveformIcon, Copy01Icon, Doc01Icon, DocumentCodeIcon, DocumentValidationIcon, Download04Icon, File01Icon, FileAudioIcon, FileChartPieIcon, FileCodeIcon, FileCogIcon, FileImageIcon, FileSpreadsheetIcon, FileTerminalIcon, FileTextIcon, FileVideoIcon, FileZipIcon, FolderOpenIcon, HtmlFile01Icon, Image02Icon, MoreHorizontalIcon, Pdf01Icon, Xls01Icon } from "@hugeicons/core-free-icons"
import { Button } from "@/components/ui/button"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import type { ChatFile } from "@/lib/device-chat-files"
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog"

export type ChatFileActions = {
  open(file: ChatFile): Promise<void>
  download(file: ChatFile): Promise<void>
  thumbnail(file: ChatFile): Promise<string | undefined>
  showAll(files: ChatFile[]): void
}

const iconKinds = {
  file: [File01Icon, DocumentValidationIcon], text: [FileTextIcon, DocumentValidationIcon],
  code: [FileCodeIcon, DocumentCodeIcon], config: [FileCogIcon, DocumentCodeIcon],
  terminal: [FileTerminalIcon, DocumentCodeIcon], pdf: [Pdf01Icon, Pdf01Icon],
  sheet: [FileSpreadsheetIcon, Xls01Icon], slides: [FileChartPieIcon, DocumentValidationIcon],
  image: [FileImageIcon, Image02Icon], video: [FileVideoIcon, AiVideo01Icon],
  audio: [FileAudioIcon, AudioWaveformIcon], archive: [FileZipIcon, DocumentValidationIcon],
} as const
const extensions: [keyof typeof iconKinds, string][] = [
  ["pdf", "pdf"], ["sheet", "csv tsv xls xlsx ods"], ["slides", "ppt pptx odp"],
  ["text", "md markdown mdx txt log rtf doc docx odt"], ["archive", "zip gz tar rar 7z bz2 xz tgz"],
  ["image", "png jpg jpeg gif webp svg ico avif bmp tif tiff heic"], ["video", "mp4 webm mov mkv avi m4v"],
  ["audio", "mp3 wav flac aac ogg m4a aiff"], ["terminal", "sh bash zsh fish ps1 bat cmd"],
  ["config", "json jsonc json5 yaml yml toml ini xml conf config lock"],
  ["code", "js mjs cjs jsx ts mts cts tsx py go rs java kt kts swift rb php c h cc cpp hpp cs dart lua r sql html htm vue svelte css scss sass less graphql gql proto diff patch"],
]
const kindsByExtension = new Map(extensions.flatMap(([kind, list]) => list.split(" ").map(ext => [ext, kind] as const)))

function FileIcon({ path, delivery = false }: { path: string; delivery?: boolean }) {
  const name = path.replaceAll("\\", "/").split("/").at(-1)!.toLowerCase()
  const kind = /^(?:dockerfile|containerfile|\.env)(?:\.|$)|^(?:gnumakefile|makefile|\.(?:gitignore|gitattributes|editorconfig|npmrc|prettierrc|eslintrc))$/.test(name)
    ? "config" : kindsByExtension.get(name.includes(".") ? name.split(".").at(-1)! : "") ?? "file"
  const icon = delivery && /\.html?$/.test(name) ? HtmlFile01Icon
    : delivery && /\.(?:docx?|odt|rtf)$/.test(name) ? Doc01Icon : iconKinds[kind][delivery ? 1 : 0]
  return <span className="dc-file-icon" data-kind={delivery && name.endsWith(".schema.json") ? "schema" : kind}>
    <HugeiconsIcon icon={icon} size={delivery ? 24 : 16} aria-hidden="true" />
  </span>
}

function ImageAttachment({ file, thumbnail, open }: { file: ChatFile; thumbnail: ChatFileActions["thumbnail"]; open(): void }) {
  const element = useRef<HTMLButtonElement>(null)
  const source = useRef(file)
  const [image, setImage] = useState<string>()
  const [zoom, setZoom] = useState(false)
  useEffect(() => {
    let active = true
    const observer = new IntersectionObserver(entries => {
      if (!entries.some(entry => entry.isIntersecting)) return
      observer.disconnect()
      void thumbnail(source.current).then(url => { if (active) setImage(url) }).catch(() => {})
    })
    if (element.current) observer.observe(element.current)
    return () => { active = false; observer.disconnect() }
  }, [thumbnail])
  return <><button type="button" className="dc-file-main" ref={element} title={file.title} onClick={() => image ? setZoom(true) : open()}>
    {image ? <img className="dc-file-thumb" alt="" src={image} onError={() => setImage(undefined)} /> : <FileIcon path={file.title} />}<span className="dc-file-name">{file.title}</span>
  </button>{image && <Dialog open={zoom} onOpenChange={setZoom}><DialogContent className="w-auto max-w-[90vw] sm:max-w-[90vw]"><DialogTitle>{file.title}</DialogTitle><img src={image} alt={file.title} className="max-h-[75vh] max-w-full object-contain" /></DialogContent></Dialog>}</>
}

export function ChatFileCard({ file, actions, delivery = false, userAttachment = false }: { file: ChatFile; actions?: ChatFileActions; delivery?: boolean; userAttachment?: boolean }) {
  const [status, setStatus] = useState("")
  const [busy, setBusy] = useState(false)
  async function run(job: () => Promise<void>, success = "") {
    if (busy) return
    setBusy(true); setStatus("")
    try { await job(); setStatus(success) }
    catch (e) { setStatus(e instanceof Error ? e.message : "文件操作失败，请重试。") }
    finally { setBusy(false) }
  }
  const available = !!actions && !!(file.fileRef || file.target)
  return <div className={delivery ? "dc-result-file" : "dc-message-file"}>
    <div className="dc-file-card" aria-busy={busy}>
      {userAttachment && available && /\.(png|jpe?g|gif|webp|bmp|avif)$/i.test(file.title) ? <ImageAttachment key={JSON.stringify([file.target, file.fileRef])} file={file} thumbnail={actions.thumbnail} open={() => void run(() => actions.open(file))} /> : <button className="dc-file-main" type="button" title={file.target || file.title} disabled={!available || busy || (userAttachment && !/\.(docx|pptx|xlsx|pdf)$/i.test(file.title))} onClick={() => void run(() => actions!.open(file))}>
        <FileIcon path={delivery ? file.target || file.title : file.title} delivery={delivery} /><span className="dc-file-name">{file.title}</span>
      </button>}
      {delivery && <DropdownMenu><DropdownMenuTrigger render={<Button type="button" variant="ghost" size="icon-xs" className="dc-file-more" />} title="更多操作" aria-label={"更多操作：" + file.title} disabled={busy}>
        <HugeiconsIcon icon={MoreHorizontalIcon} size={18} className="size-[18px]" aria-hidden="true" />
      </DropdownMenuTrigger><DropdownMenuContent side="bottom" align="start" className="dc-file-menu">
        <DropdownMenuItem disabled={!available} onClick={() => void run(() => actions!.open(file))}><HugeiconsIcon icon={FolderOpenIcon} size={16} />在文件面板中打开</DropdownMenuItem>
        <DropdownMenuItem disabled={!available} onClick={() => void run(() => actions!.download(file))}><HugeiconsIcon icon={Download04Icon} size={16} />下载到本地</DropdownMenuItem>
        <DropdownMenuItem disabled={!file.target} onClick={() => void run(() => navigator.clipboard.writeText(file.target), "已复制文件路径")}><HugeiconsIcon icon={Copy01Icon} size={16} />复制路径</DropdownMenuItem>
      </DropdownMenuContent></DropdownMenu>}
    </div>
    {status && <small role="status">{status}</small>}
  </div>
}

export function ChatDeliveries({ files, actions }: { files: ChatFile[]; actions?: ChatFileActions }) {
  return <section className="dc-deliveries" aria-label="交付成果">
    <ChatFileCard file={files[0]} actions={actions} delivery />
    {files.length > 1 && <Button className="dc-files-all" type="button" variant="link" size="sm" disabled={!actions} onClick={() => actions?.showAll(files)}>
      <span>查看更多产物（{files.length}）</span><HugeiconsIcon icon={ArrowRight01Icon} size={14} className="size-3.5" aria-hidden="true" />
    </Button>}
  </section>
}
