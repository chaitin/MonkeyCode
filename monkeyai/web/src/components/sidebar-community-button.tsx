import { DiscordIcon, WechatIcon } from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"
import { useEffect, useId, useRef, useState, type PointerEvent } from "react"
import { useTranslation } from "react-i18next"

import discordQRCode from "@/assets/discord-invite.png"
import communityQRCode from "@/assets/wecom-community-qr.png"
import {
  Popover,
  PopoverContent,
  PopoverDescription,
  PopoverHeader,
  PopoverTitle,
  PopoverTrigger,
} from "@/components/ui/popover"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"

export function SidebarCommunityButton() {
  const { t, i18n } = useTranslation()
  const language = i18n.resolvedLanguage ?? i18n.language
  if (language === "zh-CN" || language === "zh-TW") {
    return <WeChatCommunityButton />
  }

  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <a
            href="https://discord.gg/2pPmuyr4pP"
            target="_blank"
            rel="noopener noreferrer"
          />
        }
        className="inline-flex min-h-8 w-full items-center justify-center gap-1 rounded-md border border-sidebar-border px-2.5 py-1 text-center text-sm text-sidebar-foreground outline-none hover:bg-sidebar-accent focus-visible:ring-2 focus-visible:ring-sidebar-ring"
      >
        <HugeiconsIcon
          icon={DiscordIcon}
          className="size-4 shrink-0"
          strokeWidth={2}
          aria-hidden="true"
        />
        {t("navigation.community")}
      </TooltipTrigger>
      <TooltipContent
        sideOffset={8}
        className="w-60 max-w-[calc(100vw-2rem)] flex-col gap-3 bg-popover p-4 text-center text-sm text-popover-foreground shadow-md ring-1 ring-foreground/10 [&>[data-side]]:hidden"
      >
        <div className="flex flex-col gap-1">
          <span className="font-medium">Discord</span>
          <span className="text-muted-foreground">
            {t("navigation.communityHint")}
          </span>
        </div>
        <img
          src={discordQRCode}
          width={370}
          height={370}
          alt=""
          className="block h-auto w-full rounded-sm bg-white"
        />
      </TooltipContent>
    </Tooltip>
  )
}

function WeChatCommunityButton() {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const triggerId = useId()
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(
    () => () => {
      if (closeTimer.current !== null) clearTimeout(closeTimer.current)
    },
    []
  )

  function clearCloseTimer() {
    if (closeTimer.current !== null) {
      clearTimeout(closeTimer.current)
      closeTimer.current = null
    }
  }

  function updateOpen(next: boolean) {
    clearCloseTimer()
    setOpen(next)
  }

  function handlePointerEnter(event: PointerEvent) {
    if (event.pointerType !== "touch") updateOpen(true)
  }

  function handlePointerLeave(event: PointerEvent) {
    if (event.pointerType === "touch") return
    clearCloseTimer()
    // Keep the card open while crossing the gap above the frame.
    closeTimer.current = setTimeout(() => updateOpen(false), 200)
  }

  return (
    <Popover open={open} onOpenChange={updateOpen} triggerId={triggerId}>
      <PopoverTrigger
        id={triggerId}
        onPointerEnter={handlePointerEnter}
        onPointerLeave={handlePointerLeave}
        className="inline-flex h-8 w-full cursor-pointer items-center justify-center gap-1 rounded-md border border-sidebar-border bg-transparent px-2.5 text-sm text-sidebar-foreground outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring"
      >
        <HugeiconsIcon
          icon={WechatIcon}
          className="size-4 shrink-0"
          strokeWidth={2}
          aria-hidden="true"
        />
        {t("navigation.community")}
      </PopoverTrigger>
      <PopoverContent
        side="top"
        align="center"
        sideOffset={8}
        initialFocus={false}
        finalFocus={false}
        onPointerEnter={handlePointerEnter}
        onPointerLeave={handlePointerLeave}
        className="w-60 max-w-[calc(100vw-2rem)] gap-3 text-center"
      >
        <PopoverHeader>
          <PopoverTitle>{t("navigation.community")}</PopoverTitle>
          <PopoverDescription>
            {t("navigation.communityHint")}
          </PopoverDescription>
        </PopoverHeader>
        <img
          src={communityQRCode}
          width={396}
          height={396}
          alt={t("navigation.wechatCommunityQRCode")}
          className="block h-auto w-full rounded-sm bg-white p-2"
        />
      </PopoverContent>
    </Popover>
  )
}
