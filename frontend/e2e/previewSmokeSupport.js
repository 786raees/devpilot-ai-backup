export const SMOKE_VIEWPORTS = Object.freeze([
  Object.freeze({ name: 'Desktop', width: 1440, height: 900 }),
  Object.freeze({ name: 'Tablet', width: 768, height: 1024 }),
  Object.freeze({ name: 'Mobile', width: 390, height: 844 }),
])

const SCENARIOS = new Set(['valid', 'runtime-error', 'overflow', 'broken-image', 'blocked-api'])

function scenarioSource(scenario) {
  const mode = SCENARIOS.has(scenario) ? scenario : 'valid'
  return `
import React from 'react';
window.__DEVPILOT_SMOKE_REACT__ = typeof React;
const root = document.getElementById('root');
const main = document.createElement('main');
main.dataset.smokeMeasure = 'main';
main.style.padding = '24px';
main.style.boxSizing = 'border-box';
const heading = document.createElement('h1');
heading.textContent = 'Preview smoke fixture';
main.appendChild(heading);
const copy = document.createElement('p');
copy.textContent = 'A deterministic generated page used only by the isolated Preview smoke harness.';
main.appendChild(copy);
const menuButton = document.createElement('button');
menuButton.type = 'button';
menuButton.textContent = 'Menu';
menuButton.setAttribute('aria-expanded', 'true');
main.appendChild(menuButton);
const navigation = document.createElement('nav');
navigation.setAttribute('aria-label', 'Fixture navigation');
navigation.style.display = 'flex';
navigation.style.flexWrap = 'wrap';
navigation.style.gap = '8px';
const pageStatus = document.createElement('p');
pageStatus.textContent = 'Dashboard';
const changePage = (name) => { heading.textContent = name; pageStatus.textContent = name; };
for (const name of ['Dashboard', 'Events', 'Resources']) {
  const link = document.createElement('a');
  link.href = '/' + name.toLowerCase();
  link.textContent = name;
  link.addEventListener('click', (event) => { event.preventDefault(); changePage(name); });
  navigation.appendChild(link);
}
menuButton.addEventListener('click', () => {
  navigation.hidden = !navigation.hidden;
  menuButton.setAttribute('aria-expanded', String(!navigation.hidden));
});
main.appendChild(navigation);
main.appendChild(pageStatus);
const actionButton = document.createElement('button');
actionButton.type = 'button';
actionButton.textContent = 'Complete action';
actionButton.addEventListener('click', () => { pageStatus.textContent = 'Action complete'; });
main.appendChild(actionButton);
const searchForm = document.createElement('form');
const searchInput = document.createElement('input');
searchInput.name = 'resource-search';
searchInput.setAttribute('aria-label', 'Resource search');
const searchButton = document.createElement('button');
searchButton.type = 'submit';
searchButton.textContent = 'Search resources';
searchForm.append(searchInput, searchButton);
const showSearchResults = () => { pageStatus.textContent = 'Results for ' + searchInput.value; };
searchButton.addEventListener('click', showSearchResults);
searchForm.addEventListener('submit', (event) => { event.preventDefault(); showSearchResults(); });
main.appendChild(searchForm);
${mode === 'overflow' ? "const wide = document.createElement('div'); wide.dataset.smokeMeasure = 'wide'; wide.style.width = '1400px'; wide.style.height = '12px'; wide.style.background = '#111'; main.appendChild(wide);" : ''}
  ${mode === 'broken-image' ? "const image = document.createElement('img'); image.dataset.smokeMeasure = 'broken-image'; image.src = '/missing-smoke-image.png'; image.alt = 'Broken smoke fixture image'; image.width = 320; image.height = 180; main.appendChild(image);" : "const image = document.createElement('img'); image.dataset.smokeMeasure = 'valid-image'; image.src = 'data:image/svg+xml,%3Csvg xmlns=\"http://www.w3.org/2000/svg\" width=\"320\" height=\"180\"%3E%3Crect width=\"320\" height=\"180\" fill=\"%23e8ece9\"/%3E%3C/svg%3E'; image.alt = 'Valid smoke fixture image'; image.width = 320; image.height = 180; image.style.maxWidth = '100%'; image.style.height = 'auto'; main.appendChild(image);"}
root.appendChild(main);
${mode === 'runtime-error' ? "setTimeout(() => { throw new Error('deliberate preview smoke runtime exception'); }, 80);" : ''}
${mode === 'blocked-api' ? "window.__DEVPILOT_SMOKE_API__ = { attempted: true, blocked: false }; window.__DEVPILOT_SMOKE_CSP__ = []; document.addEventListener('securitypolicyviolation', (event) => { window.__DEVPILOT_SMOKE_CSP__.push(String(event.violatedDirective || '').slice(0, 80)); }); fetch('/api/smoke-check').then(() => { window.__DEVPILOT_SMOKE_API__.completed = true; }).catch(() => { window.__DEVPILOT_SMOKE_API__.blocked = true; });" : ''}
`
}

export function buildSmokeProject(scenario = 'valid') {
  const mode = SCENARIOS.has(scenario) ? scenario : 'valid'
  return {
    _id: 'preview-smoke-project',
    projectName: 'Preview smoke fixture',
    generationStatus: 'completed',
    generatedFiles: [
      {
        path: 'frontend/index.html',
        language: 'html',
        content: '<!doctype html><html><head><title>Smoke fixture</title></head><body><div id="root"></div></body></html>',
      },
      {
        path: 'frontend/package.json',
        language: 'json',
        content: JSON.stringify({ name: 'preview-smoke-fixture', version: '1.0.0', dependencies: { react: '19.2.8' } }),
      },
      {
        path: 'frontend/src/main.jsx',
        language: 'jsx',
        content: scenarioSource(mode),
      },
      {
        path: 'frontend/public/smoke-ok.svg',
        language: 'svg',
        content: '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180" viewBox="0 0 320 180"><rect width="320" height="180" fill="#e8ece9"/><text x="16" y="96" font-family="sans-serif" font-size="18" fill="#171918">Smoke asset</text></svg>',
      },
    ],
  }
}

export function classifyPreviewRequest(url) {
  try {
    const parsed = new URL(url)
    if (parsed.pathname === '/api' || parsed.pathname.startsWith('/api/')) return 'blocked-api'
    if (parsed.hostname === 'esm.sh') return 'external-dependency'
    return 'other'
  } catch {
    return 'other'
  }
}

export function sanitizeSmokeResult(result = {}) {
  const errors = (Array.isArray(result.errors) ? result.errors : [])
    .filter((value) => typeof value === 'string')
    .slice(0, 8)
    .map((value) => value.replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, 240))
  const measurements = (Array.isArray(result.layoutMeasurements) ? result.layoutMeasurements : [])
    .slice(0, 8)
    .filter((value) => value && typeof value === 'object')
    .map((value) => ({
      label: typeof value.label === 'string' ? value.label.slice(0, 64) : 'unknown',
      width: Number.isFinite(value.width) ? Math.max(0, Math.min(10000, Math.round(value.width))) : 0,
      height: Number.isFinite(value.height) ? Math.max(0, Math.min(10000, Math.round(value.height))) : 0,
    }))
  return {
    viewport: typeof result.viewport === 'string' ? result.viewport.slice(0, 16) : 'unknown',
    dependencyRequestCount: Number.isFinite(result.dependencyRequestCount)
      ? Math.max(0, Math.min(16, Math.round(result.dependencyRequestCount)))
      : 0,
    mounted: result.mounted === true,
    horizontalOverflow: result.horizontalOverflow === true,
    failedImageCount: Number.isFinite(result.failedImageCount) ? Math.max(0, Math.min(32, Math.round(result.failedImageCount))) : 0,
    errors,
    layoutMeasurements: measurements,
    api: {
      attempted: result.api?.attempted === true,
      blocked: result.api?.blocked === true,
      cspBlocked: result.api?.cspBlocked === true,
    },
  }
}
