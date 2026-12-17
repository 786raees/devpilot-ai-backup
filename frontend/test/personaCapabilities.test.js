import assert from 'node:assert/strict'
import test from 'node:test'
import { getPersonaCapabilities } from '../src/utils/personaCapabilities.js'

test('beginner keeps AI follow-up, viewing, and export while visual and source editing stay unavailable', () => {
  assert.deepEqual(getPersonaCapabilities('non-technical'), {
    canUseVisualEditor: false,
    canEditSource: false,
    canFollowUp: true,
    canViewSource: true,
    canExport: true,
  })
})

test('designer can use visual editing but source editing remains read-only', () => {
  const capabilities = getPersonaCapabilities('designer')
  assert.equal(capabilities.canUseVisualEditor, true)
  assert.equal(capabilities.canEditSource, false)
  assert.equal(capabilities.canFollowUp, true)
  assert.equal(capabilities.canViewSource, true)
  assert.equal(capabilities.canExport, true)
})

test('technical users retain visual editing, source editing, follow-up, viewing, and export', () => {
  assert.deepEqual(getPersonaCapabilities('technical'), {
    canUseVisualEditor: true,
    canEditSource: true,
    canFollowUp: true,
    canViewSource: true,
    canExport: true,
  })
})
