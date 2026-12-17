export const SUPPORTED_PREVIEW_PACKAGES = new Set([
  'react', 'react-dom', 'lucide-react', 'framer-motion', 'motion', 'react-router-dom',
  'clsx', 'tailwind-merge', 'date-fns', 'recharts', 'axios', 'zustand', 'prop-types',
])

export const PREVIEW_PACKAGE_DEFAULT_VERSIONS = Object.freeze({
  'prop-types': '15.8.1',
})

export function isSupportedPreviewPackage(name) {
  return SUPPORTED_PREVIEW_PACKAGES.has(name) || name.startsWith('@radix-ui/')
}

export function getPreviewPackageDefaultVersion(name) {
  return PREVIEW_PACKAGE_DEFAULT_VERSIONS[name] || null
}
