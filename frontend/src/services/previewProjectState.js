export const PREVIEW_PROJECT_ID_KEY = 'devpilot-current-project-id'

export function resolvePreviewProjectId(searchParams, storage) {
  const queryProjectId = searchParams?.get?.('project')
  return queryProjectId || storage?.getItem?.(PREVIEW_PROJECT_ID_KEY) || null
}

export function getPreviewProjectFromResponse(data) {
  return data?.project || data?.data?.project || data?.data || null
}
