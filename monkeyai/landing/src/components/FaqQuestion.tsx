import { useEffect, useState } from "react"
import { Plus, MessagesSquare, ShieldCheck, Bot, Server, Code, Blocks, MonitorSmartphone, ClipboardList, Sparkles, KeyRound } from "lucide-react"
import { BouncyAccordion } from "@/components/motion/bouncy-accordion"
import type { FaqAnswerPart } from "../i18n/landing-content"

type FaqItem = { id: string; question: string; answer: FaqAnswerPart[] }
const icons = [MessagesSquare, ShieldCheck, Bot, Server, Code, Blocks, MonitorSmartphone, ClipboardList, Sparkles, KeyRound]

function renderAnswer({ answer }: FaqItem) {
  return answer.map((part, index) => typeof part === "string" ? part : (
    <a key={index} className="studio-faq-link" href={part.href} target={part.href.startsWith("#") ? undefined : "_blank"} rel="noopener noreferrer">{part.label}</a>
  ))
}

export function FaqAccordion({ items }: { items: FaqItem[] }) {
  const [hydrated, setHydrated] = useState(false)
  useEffect(() => setHydrated(true), [])

  // Preserve native disclosure controls until the interactive accordion is ready.
  if (!hydrated) return (
    <div className="studio-faq-list">
      {items.map((item, index) => (
        <details key={item.id} name="homepage-faq" open={index === 0}>
          <FaqQuestion question={item.question} /><p>{renderAnswer(item)}</p>
        </details>
      ))}
    </div>
  )

  return <BouncyAccordion defaultValue={items[0]?.id} items={items.map((item, index) => {
    const Icon = icons[index % icons.length]
    return { id: item.id, title: item.question, description: renderAnswer(item), icon: <Icon size={18} /> }
  })} />
}

export function FaqQuestion({ question }: { question: string }) {
  return (
    <summary>
      <span>{question}</span><Plus size={20} aria-hidden="true" />
    </summary>
  )
}
