import test from 'node:test'
import assert from 'node:assert/strict'
import { registerDeliveryPreview, requestDeliveryPreview } from '../src/features/design-canvas/delivery-preview.ts'

test('unmounting an older canvas does not unregister the current preview handler', () => {
  const closeOld = registerDeliveryPreview(() => { throw new Error('旧画布不能再打开预览') })
  let opened = 0
  const closeCurrent = registerDeliveryPreview(() => { opened++ })
  closeOld()
  assert.equal(requestDeliveryPreview(), true)
  assert.equal(opened, 1)
  closeCurrent()
  assert.equal(requestDeliveryPreview(), false)
})

test('deck preview request does not fall through when a handler is registered', () => {
  assert.equal(requestDeliveryPreview(), false)
  let opened = 0
  const unregister = registerDeliveryPreview(() => { opened += 1 })
  assert.equal(requestDeliveryPreview(), true)
  unregister()
  assert.equal(opened, 1)
  assert.equal(requestDeliveryPreview(), false)
})
