import assert from 'node:assert/strict'
import test from 'node:test'
import { selectBrowserVerificationState, verificationStatusLabel } from '../src/services/browserVerification.js'

const currentHash = 'c'.repeat(64)

function run(overrides = {}) {
  return {
    generationId: 'generation-1',
    startedAt: '2026-12-05T11:59:00.000Z',
    endedAt: '2026-12-05T12:00:00.000Z',
    status: 'completed',
    diagnostics: { events: [], },
    ...overrides,
  }
}

function event(overrides = {}) {
  return {
    phase: 'browser-verification',
    scope: 'browser-verification',
    event: 'completed',
    verificationGenerationId: 'generation-1',
    generatedFilesHash: currentHash,
    verificationOutcome: 'passed',
    verifiedAt: '2026-12-05T12:00:10.000Z',
    verificationViewports: [
      { name: 'Desktop', outcome: 'passed', issueCodes: [] },
      { name: 'Mobile', outcome: 'passed', issueCodes: [] },
    ],
    ...overrides,
  }
}

test('selects passed Desktop and Mobile verification for the current generated-files hash', () => {
  const state = selectBrowserVerificationState({
    project: { generationStatus: 'completed' },
    runs: [run({ diagnostics: { events: [event()] } })],
    currentHash,
  })
  assert.equal(state.status, 'passed')
  assert.deepEqual(state.viewports.map((viewport) => viewport.name), ['Desktop', 'Mobile'])
  assert.equal(state.generationId, 'generation-1')
})

test('does not reuse an older successful run when the newest run has an identical file hash', () => {
  const state = selectBrowserVerificationState({
    project: { generationStatus: 'completed' },
    runs: [
      run({
        generationId: 'generation-2',
        startedAt: '2026-12-05T12:01:00.000Z',
        endedAt: '2026-12-05T12:01:05.000Z',
      }),
      run({
        generationId: 'generation-1',
        diagnostics: { events: [event()] },
      }),
    ],
    currentHash,
    now: Date.parse('2026-12-05T12:01:10.000Z'),
  })
  assert.equal(state.status, 'pending')
  assert.equal(state.generationId, 'generation-2')
})

test('identifies the newest run by timestamp regardless of input order', () => {
  const state = selectBrowserVerificationState({
    project: { generationStatus: 'completed' },
    runs: [
      run({
        generationId: 'generation-1',
        diagnostics: { events: [event()] },
      }),
      run({
        generationId: 'generation-2',
        startedAt: '2026-12-05T12:01:00.000Z',
        endedAt: '2026-12-05T12:01:05.000Z',
      }),
    ],
    currentHash,
    now: Date.parse('2026-12-05T12:01:10.000Z'),
  })
  assert.equal(state.status, 'pending')
  assert.equal(state.generationId, 'generation-2')
})

test('does not reuse an older successful run when the newest run has a different file hash', () => {
  const state = selectBrowserVerificationState({
    project: { generationStatus: 'completed' },
    runs: [
      run({
        generationId: 'generation-2',
        startedAt: '2026-12-05T12:01:00.000Z',
        endedAt: '2026-12-05T12:01:05.000Z',
      }),
      run({
        generationId: 'generation-1',
        diagnostics: { events: [event()] },
      }),
    ],
    currentHash: 'd'.repeat(64),
    now: Date.parse('2026-12-05T12:05:00.000Z'),
  })
  assert.equal(state.status, 'unavailable')
  assert.equal(state.generationId, '')
})

test('selects matching evidence from the newest run only', () => {
  const state = selectBrowserVerificationState({
    project: { generationStatus: 'completed' },
    runs: [
      run({
        generationId: 'generation-2',
        startedAt: '2026-12-05T12:01:00.000Z',
        endedAt: '2026-12-05T12:01:05.000Z',
        diagnostics: { events: [event({ verificationGenerationId: 'generation-2' })] },
      }),
      run({
        generationId: 'generation-1',
        diagnostics: { events: [event()] },
      }),
    ],
    currentHash,
  })
  assert.equal(state.status, 'passed')
  assert.equal(state.generationId, 'generation-2')
})

test('reports pending while the newest completed run awaits verification', () => {
  const state = selectBrowserVerificationState({
    project: { generationStatus: 'completed' },
    runs: [run({
      generationId: 'generation-2',
      startedAt: '2026-12-05T12:01:00.000Z',
      endedAt: '2026-12-05T12:01:05.000Z',
    })],
    currentHash,
    now: Date.parse('2026-12-05T12:01:10.000Z'),
  })
  assert.equal(state.status, 'pending')
  assert.equal(state.generationId, 'generation-2')
})

test('suppresses stale verification evidence', () => {
  const state = selectBrowserVerificationState({
    project: { generationStatus: 'completed' },
    runs: [run({ diagnostics: { events: [event({ generatedFilesHash: 'd'.repeat(64) })] } })],
    currentHash,
    now: Date.parse('2026-12-05T12:05:00.000Z'),
  })
  assert.equal(state.status, 'unavailable')
  assert.equal(state.viewports.length, 0)
})

test('associates follow-up verification with the follow-up generation run', () => {
  const followUpEvent = event({ verificationGenerationId: 'follow-up-2' })
  const state = selectBrowserVerificationState({
    project: { generationStatus: 'completed' },
    runs: [run({
      generationId: 'follow-up-2',
      kind: 'follow-up',
      diagnostics: { events: [followUpEvent] },
    })],
    currentHash,
  })
  assert.equal(state.status, 'passed')
  assert.equal(state.generationId, 'follow-up-2')
})

test('reports pending, issues, inconclusive and unavailable states', () => {
  assert.equal(selectBrowserVerificationState({ project: { generationStatus: 'generating' }, runs: [], currentHash }).status, 'pending')
  assert.equal(selectBrowserVerificationState({
    project: { generationStatus: 'completed' },
    runs: [run({ diagnostics: { events: [event({ verificationOutcome: 'advisory', verificationViewports: [{ name: 'Desktop', outcome: 'advisory', issueCodes: ['BROWSER_RUNTIME_ERRORS'] }] })] } })],
    currentHash,
  }).status, 'issues')
  assert.equal(selectBrowserVerificationState({
    project: { generationStatus: 'completed' },
    runs: [run({ diagnostics: { events: [event({ verificationOutcome: 'inconclusive' })] } })],
    currentHash,
  }).status, 'inconclusive')
  assert.equal(selectBrowserVerificationState({ project: { generationStatus: 'completed' }, runs: [], currentHash }).status, 'unavailable')
})

test('verification labels remain distinct from iframe runtime diagnostics', () => {
  assert.equal(verificationStatusLabel('issues'), 'Issues detected')
  assert.equal(verificationStatusLabel('pending'), 'Pending')
  assert.equal(verificationStatusLabel('inconclusive'), 'Inconclusive')
})
