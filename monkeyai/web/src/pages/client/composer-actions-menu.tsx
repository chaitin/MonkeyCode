import { HugeiconsIcon } from "@hugeicons/react"
import {
  Attachment01Icon,
  AtIcon,
  BookOpen01Icon,
  CodeIcon,
  GraduationCapIcon,
  LibraryIcon,
  McpServerIcon,
  PlusSignIcon,
  Shield01Icon,
} from "@hugeicons/core-free-icons"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip"
import { useUserMarkdown, setUserMarkdown } from "./user-markdown-preference"

const resources = [
  ["规则", Shield01Icon],
  ["专家", GraduationCapIcon],
  ["技能", BookOpen01Icon],
  ["知识库", LibraryIcon],
  ["连接器", McpServerIcon],
] as const

export function ComposerActionsMenu({
  showMention,
  pickFiles,
  fileHint,
}: {
  showMention: boolean
  pickFiles?: () => void
  fileHint?: string
}) {
  const markdown = useUserMarkdown()
  return (
    <DropdownMenu modal={false}>
      <Tooltip>
        <TooltipTrigger
          render={
            <DropdownMenuTrigger
              aria-label="更多操作"
              render={
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  className="dc-chip dc-plus"
                />
              }
            />
          }
        >
          <HugeiconsIcon
            icon={PlusSignIcon}
            size={16}
            strokeWidth={1.8}
            className="dc-plus-icon size-4"
            aria-hidden="true"
          />
        </TooltipTrigger>
        <TooltipContent align="start" side="top" sideOffset={8}>
          更多操作
        </TooltipContent>
      </Tooltip>
      <DropdownMenuContent
        side="top"
        align="start"
        sideOffset={8}
        aria-label="更多操作"
        className="dc-menu dc-plus-menu"
      >
        <DropdownMenuItem
          disabled={!pickFiles}
          onClick={pickFiles}
          title={fileHint}
        >
          <HugeiconsIcon icon={Attachment01Icon} size={16} />
          {fileHint || "添加附件"}
        </DropdownMenuItem>
        <DropdownMenuItem disabled>
          <svg
            width="16"
            height="16"
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.35"
            aria-hidden="true"
          >
            <circle cx="8" cy="8" r="5.6" />
            <circle cx="8" cy="8" r="2.5" />
            <path d="M8 8 13.5 2.5M10.5 2.5h3v3" />
          </svg>
          目标
        </DropdownMenuItem>
        {showMention && (
          <DropdownMenuItem disabled>
            <HugeiconsIcon icon={AtIcon} size={16} />
            添加引用
          </DropdownMenuItem>
        )}
        <DropdownMenuSeparator />
        {resources.map(([label, icon]) => (
          <DropdownMenuSub key={label}>
            <DropdownMenuSubTrigger disabled label={label}>
              <HugeiconsIcon icon={icon} size={16} />
              <span>{label}</span>
            </DropdownMenuSubTrigger>
          </DropdownMenuSub>
        ))}
        <DropdownMenuSeparator />
        <DropdownMenuCheckboxItem
          checked={markdown}
          onCheckedChange={setUserMarkdown}
          closeOnClick={false}
          title="气泡里显示标题、加粗、行内代码和代码块，已发送的也跟着变。不改变发出去的原文。"
        >
          <HugeiconsIcon icon={CodeIcon} size={16} />
          Markdown 排版
        </DropdownMenuCheckboxItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
