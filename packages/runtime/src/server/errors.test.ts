import { test } from 'node:test'
import assert from 'node:assert/strict'
import { CodedError, ErrorCode, errorCode, isErrorCode } from '@monkeyai/protocol'

test('error codes are unique snake_case strings', () => {
  const values = Object.values(ErrorCode)
  assert.equal(new Set(values).size, values.length)
  for (const value of values) assert.match(value, /^[a-z]+(_[a-z]+)*$/)
})

test('errorCode recognises codes in strings, code properties, messages and Electron IPC wrappers', () => {
  assert.equal(errorCode('runtime_failed'), ErrorCode.runtimeFailed)
  assert.equal(errorCode(new Error('runtime_failed')), ErrorCode.runtimeFailed)
  assert.equal(errorCode(new CodedError(ErrorCode.loginCancelled)), ErrorCode.loginCancelled)
  assert.equal(errorCode({ code: 'invalid_sender' }), ErrorCode.invalidSender)
  assert.equal(errorCode(new Error("Error invoking remote method 'acp:connect': Error: runtime_failed")), ErrorCode.runtimeFailed)
  assert.equal(errorCode(new Error("Error invoking remote method 'auth:login': Error: login_cancelled ")), ErrorCode.loginCancelled)
})

test('errorCode returns null for anything that is not a known code', () => {
  assert.equal(errorCode(new Error('MONKEYAI_WEB_URL must be an HTTP(S) URL')), null)
  assert.equal(errorCode(new Error('登录已取消')), null)
  assert.equal(errorCode(new Error("Error invoking remote method 'x': Error: something else")), null)
  assert.equal(errorCode(null), null)
  assert.equal(errorCode(42), null)
  assert.equal(errorCode({ code: 'not_a_code', message: 'runtime_failed_x' }), null)
  assert.equal(isErrorCode('runtime_failed'), true)
  assert.equal(isErrorCode('runtime failed'), false)
})

test('CodedError keeps the code as message and preserves the cause', () => {
  const cause = new Error('boom')
  const error = new CodedError(ErrorCode.attachmentPasteFailed, cause)
  assert.equal(error.message, 'attachment_paste_failed')
  assert.equal(error.code, ErrorCode.attachmentPasteFailed)
  assert.equal(error.cause, cause)
  assert.equal(new CodedError(ErrorCode.acpTimeout).cause, undefined)
})
