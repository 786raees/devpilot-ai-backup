const COMPANY_TITLE = 'Code Nova'
const APP_TITLE = 'DevPilot AI'

const DEV_APP_ROUTE_TITLES = {
  '/login': 'Login',
  '/forgot-password': 'Reset Password',
  '/signup': 'Sign Up',
  '/verify-email': 'Verify Email',
  '/prompt': 'Prompt Builder',
  '/requirements': 'Requirements',
  '/inspiration': 'Inspiration',
  '/generation': 'Generation',
  '/workspace': 'Workspace',
  '/preview': 'Preview',
  '/dashboard': 'Dashboard',
  '/dashboard/projects': 'My Projects',
  '/dashboard/assets': 'My Assets',
  '/dashboard/inspiration': 'Inspiration Gallery',
  '/dashboard/pricing': 'Pricing',
  '/dashboard/settings': 'Settings',
  '/dashboard/profile': 'Profile',
  '/checkout': 'Secure Checkout',
}

const COMPANY_ROUTE_TITLES = {
  '/about': 'About',
  '/products': 'Products',
  '/business': 'Business',
  '/pricing': 'Pricing',
  '/contact': 'Contact',
}

const PROJECT_TITLE_ROUTES = new Set([
  '/requirements',
  '/inspiration',
  '/generation',
  '/workspace',
  '/preview',
])

const PLACEHOLDER_PROJECT_NAMES = new Set([
  'null',
  'undefined',
  'untitled',
  'untitled project',
  'untitled website',
])

export function formatCompanyTitle(pageName) {
  return pageName ? `${pageName} · ${COMPANY_TITLE}` : COMPANY_TITLE
}

export function formatDevPilotTitle(pageName) {
  return pageName ? `${pageName} · ${APP_TITLE}` : APP_TITLE
}

export function getMeaningfulProjectName(value) {
  if (typeof value !== 'string') {
    return ''
  }

  const projectName = value.trim()

  if (!projectName || PLACEHOLDER_PROJECT_NAMES.has(projectName.toLowerCase())) {
    return ''
  }

  return projectName
}

export function getStoredProjectName() {
  try {
    const storedRequirements = sessionStorage.getItem('devpilot-requirements')
    const requirements = storedRequirements ? JSON.parse(storedRequirements) : null
    return getMeaningfulProjectName(requirements?.projectName)
  } catch {
    return ''
  }
}

export function getDocumentTitle(pathname) {
  if (pathname === '/') {
    return formatCompanyTitle()
  }

  const normalizedPath = pathname.replace(/\/+$/, '') || '/'
  const companyRouteTitle = COMPANY_ROUTE_TITLES[normalizedPath]

  if (companyRouteTitle) {
    return formatCompanyTitle(companyRouteTitle)
  }

  const routeTitle = DEV_APP_ROUTE_TITLES[normalizedPath]

  if (!routeTitle) {
    return formatCompanyTitle()
  }

  if (PROJECT_TITLE_ROUTES.has(normalizedPath)) {
    const projectName = getStoredProjectName()

    if (projectName) {
      return formatDevPilotTitle(projectName)
    }
  }

  return formatDevPilotTitle(routeTitle)
}
