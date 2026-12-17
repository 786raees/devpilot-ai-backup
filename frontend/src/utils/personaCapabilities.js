const VISUAL_PERSONAS = new Set(['designer', 'technical'])

export function getPersonaCapabilities(userType) {
  const technical = userType === 'technical'
  const visualEditing = VISUAL_PERSONAS.has(userType)

  return {
    canUseVisualEditor: visualEditing,
    canEditSource: technical,
    canFollowUp: true,
    canViewSource: true,
    canExport: true,
  }
}
