import assert from 'node:assert/strict'
import test from 'node:test'
import {
  mapRequirementsToProjectPayload,
  normalizeRequirementsPages,
  PAGE_OPTIONS,
  selectRequirementPage,
  selectRequirementsMode,
} from '../src/utils/requirementsState.js'

const base = {
  projectName: 'CampusConnect',
  industry: 'Education',
  targetAudience: '  University students and faculty  ',
  style: 'Modern',
  primaryColor: 'Violet',
  secondaryColor: 'Cyan',
  pages: ['Home'],
  features: ['Search'],
  devices: ['Desktop', 'Mobile'],
  assets: [],
  assetsSkipped: true,
  notes: 'Keep the navigation consistent.',
  noAdditionalNotes: false,
  showcaseMode: false,
}

test('new requirements default to multi-page mode and support multiple page selections', () => {
  const multiPage = selectRequirementPage(
    selectRequirementPage(
      selectRequirementPage({ ...base, pages: [] }, 'Dashboard'),
      'Events',
    ),
    'Resources',
  )
  assert.equal(multiPage.showcaseMode, false)
  assert.deepEqual(multiPage.pages, ['Dashboard', 'Events', 'Resources'])
  assert.deepEqual(normalizeRequirementsPages(['Home', 'Home', 'Unknown'], false), ['Home'])
})

test('multi-page payload sends showcaseMode false and preserves selected pages', () => {
  const payload = mapRequirementsToProjectPayload({ ...base, pages: ['Dashboard', 'Events', 'Resources'], assetsSkipped: false, showcaseMode: false })
  assert.equal(payload.showcaseMode, false)
  assert.deepEqual(payload.requirements.pages, ['Dashboard', 'Events', 'Resources'])
  assert.equal(payload.requirements.targetAudience, 'University students and faculty')
  assert.equal(payload.assetsSkipped, false)
  assert.equal(payload.noAdditionalNotes, false)
})

test('empty feature selection remains valid and is preserved in the payload', () => {
  const payload = mapRequirementsToProjectPayload({ ...base, features: [] })
  assert.deepEqual(payload.requirements.features, [])
  assert.equal(payload.requirements.features.includes('Search'), false)

  const reloaded = selectRequirementsMode({ ...base, features: [] }, false)
  assert.deepEqual(reloaded.features, [])
})

test('approved two-page portfolio configuration maps without injecting pages or selections', () => {
  const payload = mapRequirementsToProjectPayload({
    ...base,
    projectName: 'Portfolio Website',
    industry: 'Portfolio',
    pages: ['Home', 'Projects'],
    features: ['Search'],
    devices: ['Desktop'],
    assets: [],
    assetsSkipped: true,
    showcaseMode: false,
  })

  assert.deepEqual(payload.requirements.pages, ['Home', 'Projects'])
  assert.deepEqual(payload.requirements.features, ['Search'])
  assert.deepEqual(payload.requirements.devices, ['Desktop'])
  assert.deepEqual(payload.requirements.assetIds, [])
  assert.deepEqual(payload.assetSelections, [])
  assert.equal(payload.assetsSkipped, true)
  assert.equal(payload.noAdditionalNotes, false)
  assert.equal(payload.showcaseMode, false)
})

test('requirements payload keeps a missing target audience empty', () => {
  const missingPayload = mapRequirementsToProjectPayload({ ...base, targetAudience: undefined })
  const emptyPayload = mapRequirementsToProjectPayload({ ...base, targetAudience: '   ' })
  assert.equal(missingPayload.requirements.targetAudience, '')
  assert.equal(emptyPayload.requirements.targetAudience, '')
})

test('page catalogue retains existing options and includes Events and Resources', () => {
  assert.deepEqual(PAGE_OPTIONS, [
    'Home', 'About', 'Services', 'Pricing', 'Portfolio', 'Projects', 'Blog', 'FAQ', 'Contact', 'Dashboard',
    'Events', 'Resources',
  ])
})

test('showcase mode retains one valid page and sends showcaseMode true', () => {
  const showcase = selectRequirementsMode({ ...base, pages: ['Home', 'About', 'Contact'] }, true)
  assert.equal(showcase.showcaseMode, true)
  assert.deepEqual(showcase.pages, ['Home'])
  const payload = mapRequirementsToProjectPayload(showcase)
  assert.equal(payload.showcaseMode, true)
  assert.deepEqual(payload.requirements.pages, ['Home'])
})

test('entering showcase mode with no pages selects a valid default page', () => {
  const showcase = selectRequirementsMode({ ...base, pages: [] }, true)
  assert.deepEqual(showcase.pages, ['Home'])
})

test('switching back to multi-page preserves the selected showcase page', () => {
  const showcase = selectRequirementsMode({ ...base, pages: ['Portfolio', 'Blog'] }, true)
  const multiPage = selectRequirementsMode(showcase, false)
  assert.deepEqual(multiPage.pages, ['Portfolio'])
  assert.equal(multiPage.showcaseMode, false)
})
