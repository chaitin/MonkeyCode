/**
 * [INPUT]: 依赖六档界面缩放定义、本机外观偏好和设置文案。
 * [OUTPUT]: 提供限宽的界面大小滑块；当前档位与恢复默认就近排列，拖动结束后应用，支持键盘。
 * [POS]: 桌面外观设置的界面大小控件，统一缩放仍由宿主负责。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useId, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { DEFAULT_UI_SCALE, UI_SCALES, type UiScale } from '@monkeyai/host-bridge'
import { Button } from '@monkeyai/ui/components/button'
import { usePrefs } from '@/shared/prefs/store'

const DEFAULT_INDEX = UI_SCALES.indexOf(DEFAULT_UI_SCALE)

export function InterfaceSizeControl() {
  const { t } = useTranslation()
  const id = useId()
  const input = useRef<HTMLInputElement>(null)
  const uiScale = usePrefs(s => s.uiScale)
  const update = usePrefs(s => s.update)
  const [draft, setDraft] = useState<UiScale | null>(null)
  const value = draft ?? uiScale
  const label = t(`settings.appearance.uiScaleSizes.${value}`)
  const valueText = value === DEFAULT_UI_SCALE ? t('settings.appearance.uiScaleDefault', { label }) : label

  useEffect(() => {
    const slider = input.current!
    // React onChange 在拖动中连续触发；原生 change 在松开或键盘调整时提交，
    // 避免页面缩放改变滑块位置，导致指针拖动过程中档位来回跳。
    const commit = () => {
      update({ uiScale: UI_SCALES[slider.valueAsNumber]! })
      setDraft(null)
    }
    slider.addEventListener('change', commit)
    return () => slider.removeEventListener('change', commit)
  }, [update])

  return (
    <section className="flex flex-col gap-3">
      <div className="space-y-1">
        <h3 className="text-sm font-medium"><label htmlFor={id}>{t('settings.appearance.uiScale')}</label></h3>
        <p id={`${id}-hint`} className="text-sm text-muted-foreground">{t('settings.appearance.uiScaleHint')}</p>
      </div>
      <div className="flex flex-wrap items-start gap-x-5 gap-y-2">
        <div className="w-80 max-w-full shrink-0">
          <input
            ref={input}
            id={id}
            type="range"
            min={0}
            max={UI_SCALES.length - 1}
            step={1}
            value={UI_SCALES.indexOf(value)}
            list={`${id}-ticks`}
            aria-valuetext={valueText}
            aria-describedby={`${id}-hint`}
            className="block h-8 w-full cursor-pointer accent-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
            onChange={event => setDraft(UI_SCALES[event.currentTarget.valueAsNumber]!)}
            onPointerCancel={() => setDraft(null)}
            onBlur={() => setDraft(null)}
          />
          <datalist id={`${id}-ticks`}>
            {UI_SCALES.map((scale, index) => <option key={scale} value={index} label={t(`settings.appearance.uiScaleSizes.${scale}`)} />)}
          </datalist>
          <div className="relative flex justify-between text-xs text-muted-foreground" aria-hidden="true">
            <span>{t('settings.appearance.uiScaleSmall')}</span>
            <span className="absolute -translate-x-1/2" style={{ left: `${DEFAULT_INDEX / (UI_SCALES.length - 1) * 100}%` }}>{t(`settings.appearance.uiScaleSizes.${DEFAULT_UI_SCALE}`)}</span>
            <span>{t('settings.appearance.uiScaleLarge')}</span>
          </div>
        </div>
        <div className="flex min-h-8 items-center gap-3">
          <output htmlFor={id} className="text-sm text-muted-foreground">{valueText}</output>
          <Button size="sm" variant="link" className="px-0" disabled={value === DEFAULT_UI_SCALE && uiScale === DEFAULT_UI_SCALE} onClick={() => {
            setDraft(null)
            update({ uiScale: DEFAULT_UI_SCALE })
          }}>{t('settings.appearance.uiScaleReset')}</Button>
        </div>
      </div>
    </section>
  )
}
