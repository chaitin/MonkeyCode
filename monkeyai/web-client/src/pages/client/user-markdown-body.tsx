import { Fragment, memo } from "react"
import { parseUserMarkdown, type UserMarkdownInline } from "@/lib/user-markdown"

function inlines(nodes: UserMarkdownInline[]) {
  return nodes.map((node, i) => {
    if (node.type === "code")
      return (
        <code
          key={i}
          className="bg-current/10 rounded px-1 font-mono text-[.9em]"
        >
          {node.text}
        </code>
      )
    if (node.type === "strong")
      return <strong key={i}>{inlines(node.children)}</strong>
    return node.text
  })
}
export const UserMarkdownBody = memo(function UserMarkdownBody({
  text,
}: {
  text: string
}) {
  return parseUserMarkdown(text).map((block, i) => {
    if (block.type === "code")
      return (
        <pre
          key={i}
          data-language={block.language}
          className="bg-current/10 my-1 max-w-full overflow-x-auto whitespace-pre rounded-lg px-2.5 py-1.5 text-[.85em] leading-normal"
        >
          <code>{block.text}</code>
        </pre>
      )
    if (block.type === "heading")
      return (
        <div
          key={i}
          role="heading"
          aria-level={block.level}
          className="font-semibold leading-snug aria-[level=1]:text-[1.15em] aria-[level=2]:text-[1.08em]"
        >
          {inlines(block.children)}
        </div>
      )
    return (
      <div key={i}>
        {block.lines.map((line, j) => (
          <Fragment key={j}>
            {j > 0 && "\n"}
            {inlines(line)}
          </Fragment>
        ))}
      </div>
    )
  })
})
