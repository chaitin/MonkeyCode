/**
 * [INPUT]: 依赖 fields 预览场景与浏览器 Page 的键盘、求值能力。
 * [OUTPUT]: 导出 verifyFieldRelations，检查字段内外控件的焦点圈、错误边框与选中边框。
 * [POS]: UI 浏览器回归的状态断言；由 ui-consistency.browser.mjs 或已连接的浏览器调用。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'

export async function verifyFieldRelations(page) {
  await page.waitForSelector('[data-field-regression]')
  // 先用真实 Tab 建立键盘模态；仅调用 focus() 无法保证 :focus-visible 命中。
  await page.evaluate(() => document.querySelector('[data-focus-start]').focus())
  await page.keyboard.press('Tab')
  const results = await page.evaluate(async () => {
    await document.fonts.ready
    const read = async element => {
      // 等待共享控件的阴影过渡结束，避免比较动画中间值。
      await Promise.all(element.getAnimations().map(animation => animation.finished.catch(() => {})))
      const style = getComputedStyle(element)
      return { focusVisible: element.matches(':focus-visible'), border: style.borderColor, shadow: style.boxShadow }
    }
    const probe = document.createElement('span')
    probe.style.color = 'var(--primary)'
    document.body.append(probe)
    const primary = getComputedStyle(probe).color
    probe.remove()
    const results = []
    for (const row of document.querySelectorAll('[data-field-case]')) {
      const control = row.querySelector('[data-probe-control]')
      const reference = row.querySelector('[data-reference] [data-probe-control]')
      reference.focus()
      const referenceFocus = await read(reference)
      control.focus()
      const focus = await read(control)
      row.querySelector('[data-focus-peer]').focus()
      const peerFocus = await read(control), referenceBlur = await read(reference)
      results.push({ kind: row.dataset.kind, checked: row.dataset.checked === 'true', invalid: row.dataset.invalid === 'true', primary, referenceFocus, focus, peerFocus, referenceBlur })
    }
    return results
  })
  assert.equal(results.length, 12)
  for (const result of results) {
    const label = `${result.kind} checked=${result.checked} invalid=${result.invalid}`
    assert.ok(result.focus.focusVisible && result.referenceFocus.focusVisible, `${label}: 必须实际命中键盘焦点态`)
    assert.match(result.referenceFocus.shadow, /0px 0px 0px 3px/, `${label}: 对照控件必须显示 3px 焦点圈`)
    assert.equal(result.focus.shadow, result.referenceFocus.shadow, `${label}: 字段关系不能清除控件自身的焦点或错误圈`)
    const expectedBorder = result.kind !== 'switch' && result.checked && !result.invalid ? result.primary : result.referenceFocus.border
    assert.equal(result.focus.border, expectedBorder, `${label}: 保留自身焦点、错误与选中边框的覆盖关系`)
    if (result.invalid) assert.equal(result.peerFocus.shadow, result.referenceBlur.shadow, `${label}: 标签内其他元素聚焦不改变控件的错误圈`)
    else assert.doesNotMatch(result.peerFocus.shadow, /0px 0px 0px 3px/, `${label}: 标签内其他元素聚焦不添加控件焦点圈`)
    assert.equal(result.peerFocus.border, result.referenceBlur.border, `${label}: 标签内其他元素聚焦不遮住控件的错误边框`)
  }
  return results.length
}
