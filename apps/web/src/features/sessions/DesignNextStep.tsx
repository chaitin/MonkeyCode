import { useState } from 'react'
import { ArrowDown01Icon, ArrowRight01Icon, Cancel01Icon, SparklesIcon } from '@hugeicons/core-free-icons'
import { HugeiconsIcon } from '@hugeicons/react'
import { useTranslation } from 'react-i18next'
import './design-next-step.css'

interface ActionDefinition {
  id: string
  titleKey: string
  descriptionKey: string
  promptKey: string
}

const action = (id: string): ActionDefinition => ({
  id,
  titleKey: `design.nextStep.actions.${id}.title`,
  descriptionKey: `design.nextStep.actions.${id}.description`,
  promptKey: `design.nextStep.prompts.${id}`,
})

export const FEATURED_DESIGN_NEXT_STEPS = [action('autoMatch'), action('visualPolish')]

export const MORE_DESIGN_NEXT_STEPS = [
  action('assetSearch'),
  action('iconWorkflow'),
  action('imageReplace'),
  action('referenceExtract'),
  action('motion'),
  action('motionPolish'),
  action('transitionMotion'),
  action('planOutline'),
  action('threejsScene'),
  action('antiAiPolish'),
  action('chartGen'),
]

const MORE_DESIGN_NEXT_STEP_GROUPS = [
  { id: 'visual', items: MORE_DESIGN_NEXT_STEPS.slice(0, 4) },
  { id: 'motion', items: MORE_DESIGN_NEXT_STEPS.slice(4, 7).concat(MORE_DESIGN_NEXT_STEPS.slice(8, 9)) },
  { id: 'refine', items: MORE_DESIGN_NEXT_STEPS.slice(7, 8).concat(MORE_DESIGN_NEXT_STEPS.slice(9)) },
]

export function DesignNextStep({ disabled, onSelect }: {
  disabled?: boolean
  onSelect(prompt: string): void
}) {
  const { t } = useTranslation()
  const [dismissed, setDismissed] = useState(false)
  const [moreOpen, setMoreOpen] = useState(false)

  if (dismissed) return null
  const chooseAction = (item: ActionDefinition) => {
    onSelect(t(item.promptKey))
    setMoreOpen(false)
  }

  return <section className="design-next-step" aria-label={t('design.nextStep.ariaLabel')}>
    <header className="design-next-step-header">
      <span className="design-next-step-kicker"><HugeiconsIcon icon={SparklesIcon} size={15} strokeWidth={1.7} aria-hidden="true" />{t('design.nextStep.kicker')}</span>
      <button type="button" className="design-next-step-close" aria-label={t('design.nextStep.dismiss')} onClick={() => setDismissed(true)}><HugeiconsIcon icon={Cancel01Icon} size={14} strokeWidth={1.8} aria-hidden="true" /></button>
    </header>
    <div className="design-next-step-list">
      {FEATURED_DESIGN_NEXT_STEPS.map(item => <button type="button" className="design-next-step-action" key={item.id} disabled={disabled} onClick={() => chooseAction(item)}><span className="design-next-step-copy"><span>{t(item.titleKey)}</span><small>{t(item.descriptionKey)}</small></span><HugeiconsIcon icon={ArrowRight01Icon} size={15} strokeWidth={1.7} aria-hidden="true" /></button>)}
      <button type="button" className="design-next-step-action design-next-step-more" aria-expanded={moreOpen} disabled={disabled} onClick={() => setMoreOpen(value => !value)}><span className="design-next-step-copy"><span>{t('design.nextStep.more')}</span><small>{t('design.nextStep.followupSection')}</small></span><span className="design-next-step-more-meta"><span className="design-next-step-count">{MORE_DESIGN_NEXT_STEPS.length}</span><HugeiconsIcon className={moreOpen ? 'is-open' : undefined} icon={ArrowDown01Icon} size={15} strokeWidth={1.7} aria-hidden="true" /></span></button>
    </div>
    {moreOpen && <div className="design-next-step-expanded" aria-label={t('design.nextStep.moreAria')}>
      {MORE_DESIGN_NEXT_STEP_GROUPS.map(group => <section className="design-next-step-group" key={group.id}>
        <span className="design-next-step-group-title">{t(`design.nextStep.groups.${group.id}`)}</span>
        <div className="design-next-step-grid">
          {group.items.map(item => <button type="button" key={item.id} disabled={disabled} title={t(item.descriptionKey)} onClick={() => chooseAction(item)}><span>{t(item.titleKey)}</span><small>{t(item.descriptionKey)}</small><HugeiconsIcon icon={ArrowRight01Icon} size={14} strokeWidth={1.7} aria-hidden="true" /></button>)}
        </div>
      </section>)}
    </div>}
  </section>
}
