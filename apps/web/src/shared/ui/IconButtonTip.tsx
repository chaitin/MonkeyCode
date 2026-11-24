import type { ReactElement, ReactNode } from 'react'
import { Tooltip, TooltipContent, TooltipTrigger } from '@monkeyai/ui/components/tooltip'

export function IconButtonTip({ label, side = 'right', children }: { label: ReactNode; side?: 'right' | 'top' | 'bottom'; children: ReactElement }) {
  return <Tooltip>
    <TooltipTrigger delay={250} render={children} />
    <TooltipContent side={side} sideOffset={8}>{label}</TooltipContent>
  </Tooltip>
}
