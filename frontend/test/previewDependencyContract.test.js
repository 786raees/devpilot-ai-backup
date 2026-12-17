import test from 'node:test'
import assert from 'node:assert/strict'
import {
  getPreviewPackageDefaultVersion,
  isSupportedPreviewPackage,
  SUPPORTED_PREVIEW_PACKAGES,
} from '../src/services/previewDependencyContract.js'

test('preview dependency contract includes generated optional packages and Radix scope', () => {
  assert.equal(isSupportedPreviewPackage('lucide-react'), true)
  assert.equal(isSupportedPreviewPackage('prop-types'), true)
  assert.equal(isSupportedPreviewPackage('react-router-dom'), true)
  assert.equal(isSupportedPreviewPackage('@radix-ui/react-dialog'), true)
  assert.equal(isSupportedPreviewPackage('some-unapproved-package'), false)
  assert.ok(SUPPORTED_PREVIEW_PACKAGES.has('lucide-react'))
  assert.ok(SUPPORTED_PREVIEW_PACKAGES.has('prop-types'))
  assert.equal(getPreviewPackageDefaultVersion('prop-types'), '15.8.1')
  assert.equal(getPreviewPackageDefaultVersion('some-unapproved-package'), null)
})
