import assert from 'node:assert/strict'
import test from 'node:test'
import {
  buildRequirementsDraft,
  getProjectResumeRoute,
  resetNewProjectSession,
  restoreProjectSession,
} from '../src/utils/projectResume.js'

function createSessionStorage(initial = {}) {
  const values = new Map(Object.entries(initial))
  return {
    getItem(key) {
      return values.has(key) ? values.get(key) : null
    },
    setItem(key, value) {
      values.set(key, String(value))
    },
    removeItem(key) {
      values.delete(key)
    },
  }
}

function withSessionStorage(initial, callback) {
  const previousSessionStorage = globalThis.sessionStorage
  const previousWindow = globalThis.window
  globalThis.sessionStorage = createSessionStorage(initial)
  globalThis.window = { dispatchEvent() {} }

  try {
    return callback(globalThis.sessionStorage)
  } finally {
    globalThis.sessionStorage = previousSessionStorage
    globalThis.window = previousWindow
  }
}

test('completed saved projects resume in the unified workspace', () => {
  assert.equal(getProjectResumeRoute({ _id: 'project-123', generationStatus: 'completed' }), '/workspace?project=project-123')
})

test('ready and generating projects resume in the workspace without losing the project id', () => {
  const project = { _id: 'project-123', generationStatus: 'ready', prompt: 'A portfolio', inspirations: [{ inspirationId: 'reference-1' }] }
  assert.equal(getProjectResumeRoute(project), '/workspace?project=project-123')
  assert.equal(getProjectResumeRoute({ ...project, generationStatus: 'generating' }), '/workspace?project=project-123')
})

test('projects without inspiration remain in the existing setup flow', () => {
  assert.equal(getProjectResumeRoute({ _id: 'project-123', generationStatus: 'draft', prompt: 'A portfolio', requirements: { pages: ['Home'] } }), '/inspiration')
})

test('saved showcase and multi-page projects restore their mode and pages', () => {
  const showcase = buildRequirementsDraft({ showcaseMode: true, requirements: { pages: ['Home'] } })
  const multiPage = buildRequirementsDraft({ showcaseMode: false, requirements: { pages: ['Dashboard', 'Events', 'Resources'] } })
  assert.equal(showcase.showcaseMode, true)
  assert.deepEqual(showcase.pages, ['Home'])
  assert.equal(multiPage.showcaseMode, false)
  assert.deepEqual(multiPage.pages, ['Dashboard', 'Events', 'Resources'])
})

test('starting a new project clears stale setup requirements and inspiration state', () => {
  withSessionStorage({
    'devpilot-current-project-id': 'old-project',
    'devpilot-prompt': 'Old prompt',
    'devpilot-requirements': JSON.stringify({ pages: ['Home', 'About', 'Services'] }),
    'devpilot-inspirations': JSON.stringify([{ id: 'old-inspiration' }]),
  }, (storage) => {
    resetNewProjectSession()

    assert.equal(storage.getItem('devpilot-current-project-id'), null)
    assert.equal(storage.getItem('devpilot-prompt'), null)
    assert.equal(storage.getItem('devpilot-requirements'), null)
    assert.equal(storage.getItem('devpilot-inspirations'), null)
  })
})

test('opening an existing project restores its saved requirements and navigation state', () => {
  withSessionStorage({
    'devpilot-requirements': JSON.stringify({ pages: ['Home', 'About', 'Services'] }),
    'devpilot-inspirations': JSON.stringify([{ id: 'stale-inspiration' }]),
  }, (storage) => {
    const route = restoreProjectSession({
      _id: 'saved-project',
      projectName: 'Portfolio Website',
      prompt: 'Saved prompt',
      requirements: {
        projectType: 'Portfolio',
        pages: ['Home', 'Projects'],
        features: ['Search'],
        devices: ['Desktop'],
      },
      inspirations: [{ inspirationId: 'inspirations-10' }],
      generationStatus: 'draft',
    })

    assert.equal(route, '/workspace?project=saved-project')
    assert.deepEqual(JSON.parse(storage.getItem('devpilot-requirements')).pages, ['Home', 'Projects'])
    assert.deepEqual(JSON.parse(storage.getItem('devpilot-inspirations')), [{ inspirationId: 'inspirations-10' }])
    assert.equal(storage.getItem('devpilot-current-project-id'), 'saved-project')
    assert.equal(storage.getItem('devpilot-prompt'), 'Saved prompt')
  })
})
