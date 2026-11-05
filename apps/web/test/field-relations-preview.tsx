/**
 * [INPUT]: 依赖真实 FieldLabel、Checkbox、RadioGroup 与 Switch。
 * [OUTPUT]: 提供字段内外成对控件，覆盖选中与错误状态。
 * [POS]: ui-consistency-preview 的 fields 场景；供浏览器比较关系样式与控件自身状态。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { Checkbox } from '@monkeyai/ui/components/checkbox'
import { FieldLabel } from '@monkeyai/ui/components/field'
import { RadioGroup, RadioGroupItem } from '@monkeyai/ui/components/radio-group'
import { Switch } from '@monkeyai/ui/components/switch'

function Control({ kind, checked, invalid }: { kind: string; checked: boolean; invalid: boolean }) {
  const props = { 'aria-label': kind, 'aria-invalid': invalid, 'data-probe-control': '' }
  if (kind === 'checkbox') return <Checkbox {...props} checked={checked} />
  if (kind === 'switch') return <Switch {...props} checked={checked} />
  return <RadioGroup value={checked ? 'choice' : ''}><RadioGroupItem {...props} value="choice" /></RadioGroup>
}

export function FieldRelationsPreview() {
  return <main className="flex flex-col gap-6 p-8" data-field-regression>
    <button type="button" data-focus-start>开始键盘检查</button>
    {['checkbox', 'radio', 'switch'].flatMap(kind => [false, true].flatMap(checked => [false, true].map(invalid =>
      <div key={`${kind}-${checked}-${invalid}`} data-field-case data-kind={kind} data-checked={String(checked)} data-invalid={String(invalid)} className="flex items-center gap-8">
        <FieldLabel>
          <Control kind={kind} checked={checked} invalid={invalid} />
          <span>{kind} / {String(checked)} / {String(invalid)}</span>
          <button type="button" data-focus-peer>标签内的其他焦点</button>
        </FieldLabel>
        <div data-reference><Control kind={kind} checked={checked} invalid={invalid} /></div>
      </div>,
    )))}
  </main>
}
