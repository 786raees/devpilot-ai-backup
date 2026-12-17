export function mapSelectedInspirations(items) {
  return (Array.isArray(items) ? items : [])
    .filter((item) => typeof item?.id === 'string' && item.id.trim())
    .map((item) => item.assetId
      ? { source: 'userAsset', assetId: item.assetId }
      : { source: 'devpilot', inspirationId: item.id.trim(), imageUrl: item.galleryPreview || item.thumbnail || item.fullPage || '' })
}

export function buildInspirationPersistence(project = {}, selectedInspirations = []) {
  const selected = Array.isArray(selectedInspirations) ? selectedInspirations : []
  const previousGalleryAssetIds = new Set((Array.isArray(project.inspirations) ? project.inspirations : [])
    .filter((item) => item?.source === 'userAsset')
    .map((item) => String(item.assetId)))
  const retainedSelections = (Array.isArray(project.assetSelections) ? project.assetSelections : [])
    .filter((item) => !previousGalleryAssetIds.has(String(item.assetId)))
  const selectedAssetSelections = selected
    .filter((item) => item?.assetId)
    .map((item) => ({
      assetId: item.assetId,
      purpose: item.purpose || 'design-reference',
      customPurpose: item.customPurpose || '',
      placement: item.placement || 'ai',
      placementDetails: item.placementDetails || '',
      instructions: item.instructions || '',
    }))

  return {
    inspirations: mapSelectedInspirations(selected),
    assetSelections: Array.from(new Map([...retainedSelections, ...selectedAssetSelections]
      .map((item) => [String(item.assetId), item])).values()),
  }
}
