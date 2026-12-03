import type { communityCopy } from "@/i18n/landing-content"
import { useEffect, useId, useRef, useState, type PointerEvent } from "react"
import { MessageCircle } from "lucide-react"
import { Popover } from "radix-ui"
import { Button, ButtonLink } from "@/components/ui/button"

export function CommunityButton({ buttonLabel, title, image, alt, hint, inviteUrl }: ReturnType<typeof communityCopy>) {
  const [open, setOpen] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const id = useId()

  function clearCloseTimer() {
    if (closeTimer.current !== null) {
      clearTimeout(closeTimer.current)
      closeTimer.current = null
    }
  }

  useEffect(() => () => clearCloseTimer(), [])

  function updateOpen(next: boolean) {
    clearCloseTimer()
    setOpen(next)
  }

  function handlePointerEnter(event: PointerEvent) {
    if (event.pointerType !== "touch") updateOpen(true)
  }

  function handlePointerLeave(event: PointerEvent) {
    if (event.pointerType === "touch" || document.activeElement === trigger.current) return
    clearCloseTimer()
    // Allow the pointer to cross the gap between the button and the card.
    closeTimer.current = setTimeout(() => updateOpen(false), 160)
  }

  return (
    <Popover.Root open={open} onOpenChange={updateOpen}>
      {inviteUrl ? (
        <Popover.Anchor asChild>
          <ButtonLink href={inviteUrl} target="_blank" rel="noopener noreferrer" variant="outline" size="lg" className="studio-community-trigger"
            onPointerEnter={handlePointerEnter} onPointerLeave={handlePointerLeave}
            onFocus={() => updateOpen(true)} onBlur={() => updateOpen(false)}>
            <MessageCircle aria-hidden="true" />{buttonLabel}
          </ButtonLink>
        </Popover.Anchor>
      ) : (
        <Popover.Trigger asChild>
          <Button ref={trigger} variant="outline" size="lg" className="studio-community-trigger"
            onPointerEnter={handlePointerEnter} onPointerLeave={handlePointerLeave}>
            <MessageCircle aria-hidden="true" />{buttonLabel}
          </Button>
        </Popover.Trigger>
      )}
      <Popover.Portal>
        <Popover.Content className="studio-community-card" side="bottom" align="center" sideOffset={12} collisionPadding={16}
          aria-labelledby={`${id}-title`} aria-describedby={`${id}-hint`}
          onPointerEnter={handlePointerEnter} onPointerLeave={handlePointerLeave}
          onOpenAutoFocus={(event) => event.preventDefault()}
          onCloseAutoFocus={(event) => event.preventDefault()}>
          <h3 id={`${id}-title`} className="studio-community-title">{title}</h3>
          <img src={import.meta.env.BASE_URL + image} width="200" height="200" alt={alt} />
          <p id={`${id}-hint`} className="studio-community-hint">{hint}</p>
          <Popover.Arrow className="studio-community-arrow" width={12} height={6} />
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}
