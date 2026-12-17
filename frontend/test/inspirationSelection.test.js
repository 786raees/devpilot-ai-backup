import assert from 'node:assert/strict'
import test from 'node:test'
import { buildInspirationPersistence, mapSelectedInspirations } from '../src/utils/inspirationSelection.js'

test('empty selection mapping clears prior gallery asset selections', () => {
  const result = buildInspirationPersistence({
    inspirations: [{ source: 'userAsset', assetId: 'gallery-asset' }],
    assetSelections: [{ assetId: 'gallery-asset', purpose: 'design-reference' }],
  }, [])

  assert.deepEqual(result, { inspirations: [], assetSelections: [] })
})

test('empty selection mapping preserves unrelated project asset selections', () => {
  const result = buildInspirationPersistence({
    inspirations: [{ source: 'userAsset', assetId: 'gallery-asset' }],
    assetSelections: [
      { assetId: 'gallery-asset', purpose: 'design-reference' },
      { assetId: 'content-asset', purpose: 'content-image' },
    ],
  }, [])

  assert.deepEqual(result.inspirations, [])
  assert.deepEqual(result.assetSelections, [{ assetId: 'content-asset', purpose: 'content-image' }])
})

test('selected gallery and uploaded inspirations still persist with their existing roles', () => {
  const result = buildInspirationPersistence({}, [
    { id: 'gallery-1', galleryPreview: '/inspirations/gallery.png' },
    { id: 'uploaded-1', assetId: 'asset-1', purpose: 'logo', placement: 'header', instructions: 'Keep visible' },
  ])

  assert.deepEqual(result.inspirations, [
    { source: 'devpilot', inspirationId: 'gallery-1', imageUrl: '/inspirations/gallery.png' },
    { source: 'userAsset', assetId: 'asset-1' },
  ])
  assert.deepEqual(result.assetSelections, [{
    assetId: 'asset-1',
    purpose: 'logo',
    customPurpose: '',
    placement: 'header',
    placementDetails: '',
    instructions: 'Keep visible',
  }])
})

test('invalid or empty selection maps to no inspiration records', () => {
  assert.deepEqual(mapSelectedInspirations([]), [])
  assert.deepEqual(mapSelectedInspirations([{}, { id: '   ' }]), [])
})
