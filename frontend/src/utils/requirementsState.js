import { getPersistedAssetSelections } from '../services/projectAssetSelections.js'

export const PAGE_OPTIONS = ['Home', 'About', 'Services', 'Pricing', 'Portfolio', 'Projects', 'Blog', 'FAQ', 'Contact', 'Dashboard', 'Events', 'Resources']
export const DEFAULT_SHOWCASE_MODE = false

const COLORS = [
  { name: 'Blue', value: '#2563EB' },
  { name: 'Violet', value: '#7C3AED' },
  { name: 'Emerald', value: '#059669' },
  { name: 'Amber', value: '#D97706' },
  { name: 'Rose', value: '#E11D48' },
  { name: 'Slate', value: '#334155' },
  { name: 'Cyan', value: '#0891B2' },
  { name: 'Orange', value: '#EA580C' },
]

function hasText(value) {
  return typeof value === 'string' && value.trim().length > 0
}

function getColorLabel(colorName) {
  const color = COLORS.find((item) => item.name === colorName)
  return color ? `${color.name} (${color.value})` : colorName
}

function pushPreference(preferences, label, value) {
  if (hasText(value)) preferences.push(`${label}: ${value.trim()}`)
}

export function normalizeRequirementsPages(value, showcaseMode = DEFAULT_SHOWCASE_MODE) {
  const pages = [...new Set((Array.isArray(value) ? value : [])
    .filter((page) => typeof page === 'string' && page.trim())
    .map((page) => page.trim())
    .filter((page) => PAGE_OPTIONS.includes(page)))]
  return showcaseMode ? pages.slice(0, 1) : pages
}

export function selectRequirementsMode(requirements, showcaseMode) {
  const normalizedMode = showcaseMode === true
  const pages = normalizeRequirementsPages(requirements.pages, normalizedMode)
  return {
    ...requirements,
    showcaseMode: normalizedMode,
    pages: normalizedMode && !pages.length ? [PAGE_OPTIONS[0]] : pages,
  }
}

export function selectRequirementPage(requirements, page) {
  const pages = requirements.showcaseMode
    ? [page]
    : normalizeRequirementsPages(
      requirements.pages.includes(page)
        ? requirements.pages.filter((item) => item !== page)
        : [...requirements.pages, page],
      false,
    )
  return { ...requirements, pages }
}

export function mapRequirementsToProjectPayload(value) {
  const designPreferences = []
  const projectName = value.projectName.trim()

  pushPreference(designPreferences, 'Style', value.style)
  pushPreference(designPreferences, 'Primary Color', getColorLabel(value.primaryColor))
  pushPreference(designPreferences, 'Secondary Color', getColorLabel(value.secondaryColor))

  const payload = {
    requirements: {
      projectType: value.industry,
      targetAudience: hasText(value.targetAudience) ? value.targetAudience.trim() : '',
      designPreferences,
      pages: normalizeRequirementsPages(value.pages, value.showcaseMode),
      features: value.features,
      devices: value.devices,
      notes: value.noAdditionalNotes ? '' : value.notes.trim(),
      assetIds: value.assets
        .filter((asset) => asset.category === 'requirements' && asset.mimeType === 'application/pdf')
        .map((asset) => asset.id)
        .filter(Boolean),
    },
    assetSelections: getPersistedAssetSelections(value.assets, value.assetsSkipped),
    assetsSkipped: value.assetsSkipped === true,
    noAdditionalNotes: value.noAdditionalNotes === true,
    showcaseMode: value.showcaseMode === true,
  }

  if (projectName) payload.projectName = projectName
  return payload
}
