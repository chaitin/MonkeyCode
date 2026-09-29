import { useMemo, useState } from 'react'
import type { CanvasNode, SkillCommand } from '@monkeyai/protocol'
import { useTranslation } from 'react-i18next'
import './design-next-step.css'

interface Step {
  id: string
  title: string
  description: string
  prompt: string
}

export function DesignNextStep({ nodes, skillCommands, disabled, onSelect }: {
  nodes: CanvasNode[]
  skillCommands: SkillCommand[]
  disabled?: boolean
  onSelect(prompt: string): void
}) {
  const { t } = useTranslation()
  const [dismissed, setDismissed] = useState(false)
  const steps = useMemo<Step[]>(() => {
    const hasImages = nodes.some(node => node.type === 'image')
    const skills = skillCommands.filter(command => /image|图片|motion|动画|动效|responsive|响应|accessib|无障碍/i.test(`${command.name} ${command.description}`)).slice(0, 2)
    return [
      ...(hasImages ? [] : [{ id: 'images', title: t('design.nextStep.images.title'), description: t('design.nextStep.images.description'), prompt: t('design.nextStep.prompts.images') }]),
      { id: 'motion', title: t('design.nextStep.motion.title'), description: t('design.nextStep.motion.description'), prompt: t('design.nextStep.prompts.motion') },
      { id: 'responsive', title: t('design.nextStep.responsive.title'), description: t('design.nextStep.responsive.description'), prompt: t('design.nextStep.prompts.responsive') },
      ...skills.map(command => ({ id: `skill:${command.name}`, title: command.name, description: command.description || t('design.nextStep.skill.description'), prompt: `/${command.name} ` })),
    ]
  }, [nodes, skillCommands, t])
  if (steps.length === 0 || dismissed) return null

  return <section className="design-next-step" aria-label={t('design.nextStep.ariaLabel')}>
    <span className="design-next-step-kicker">{t('design.nextStep.kicker')}</span>
    <div className="design-next-step-chips">
      {steps.map((step, index) => <button type="button" className={index === 0 ? 'is-primary' : undefined} key={step.id} title={step.description} disabled={disabled} onClick={() => onSelect(step.prompt)}>{step.title}</button>)}
    </div>
    <button type="button" className="design-next-step-close" aria-label={t('design.nextStep.dismiss')} onClick={() => setDismissed(true)}>×</button>
  </section>
}
