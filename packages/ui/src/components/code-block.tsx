/** shadcn/ui Base UI Code Block (MIT), adapted for the app's themes and Chromium 108.
 * https://ui.shadcn.com/docs/components/base/code-block
 */
import type { ComponentProps } from 'react'
import { cn } from 'cn'

export function CodeBlock({ className, ...props }: ComponentProps<'div'>) {
  return <div data-slot="code-block" className={cn('relative flex w-full min-w-0 flex-col overflow-hidden rounded-xl bg-muted text-sm text-foreground', className)} {...props} />
}

export function CodeBlockHeader({ className, ...props }: ComponentProps<'div'>) {
  return <div data-slot="code-block-header" data-search-ignore="" className={cn('flex min-w-0 shrink-0 select-none items-center gap-2 px-4 pt-3 text-muted-foreground', className)} {...props} />
}

export function CodeBlockTitle({ className, ...props }: ComponentProps<'div'>) {
  return <div data-slot="code-block-title" className={cn('min-w-0 truncate font-sans text-sm font-medium text-foreground', className)} {...props} />
}

export function CodeBlockActions({ className, ...props }: ComponentProps<'div'>) {
  return <div data-slot="code-block-actions" className={cn('ms-auto flex shrink-0 items-center gap-1', className)} {...props} />
}

export function CodeBlockContent({ className, children, wrap = false, ...props }: ComponentProps<'pre'> & { wrap?: boolean }) {
  return <pre data-slot="code-block-content" data-wrap={wrap || undefined} dir="ltr" tabIndex={0}
    className={cn('m-0 min-h-0 min-w-0 overflow-auto px-4 pt-2 pb-4 text-start font-mono leading-relaxed focus-visible:outline-ring', wrap ? 'whitespace-pre-wrap break-words' : 'whitespace-pre', className)} {...props}>
    <code data-slot="code-block-code" className={cn('block font-inherit', !wrap && 'min-w-max')}>{children}</code>
  </pre>
}

/** The number lives outside the text stream so DOM ranges still map to the original source. */
export function CodeBlockLine({ number, variant, children, ...props }: ComponentProps<'span'> & { number: number; variant?: 'added' | 'removed' | 'highlighted' }) {
  return <span data-slot="code-block-line" data-variant={variant} {...props}><span data-gutter="" aria-hidden="true" data-number={number} />{children}</span>
}

export function CodeBlockFooter(props: ComponentProps<'div'>) {
  return <div data-slot="code-block-footer" data-search-ignore="" {...props} />
}
