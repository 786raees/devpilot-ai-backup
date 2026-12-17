import { useState } from 'react'
import AssetUploader from './AssetUploader'
import { listAssets, formatAssetSize, searchUnsplashAssets, selectUnsplashAsset } from '../services/assetService'
import { ASSET_PURPOSES, createAssetSelection, getAssetPlacements, removeAssetSelection, updateAssetSelection } from '../services/projectAssetSelections'

const controlClass = 'w-full rounded-lg border border-dp-line bg-white px-3 py-2 text-sm text-dp-black'

export default function ProjectAssetPicker({ selections = [], onChange, category = 'requirements', searchCategory = '', projectId, enableExternalSearch = false, accept = 'image/png,image/jpeg,image/gif,image/webp,application/pdf', emptyMessage = 'No files selected yet.' }) {
  const [libraryOpen, setLibraryOpen] = useState(false)
  const [library, setLibrary] = useState([])
  const [libraryState, setLibraryState] = useState('idle')
  const [libraryError, setLibraryError] = useState('')
  const [externalOpen, setExternalOpen] = useState(false)
  const [externalQuery, setExternalQuery] = useState('')
  const [externalResults, setExternalResults] = useState([])
  const [externalState, setExternalState] = useState('idle')
  const [externalError, setExternalError] = useState('')
  const selectedIds = new Set(selections.map((item) => String(item.id || item.assetId)))

  function toggleLibrary() {
    if (libraryOpen) {
      setLibraryOpen(false)
      return
    }
    setLibraryOpen(true)
    if (libraryState !== 'idle') return
    setLibraryState('loading')
    listAssets().then((assets) => {
      setLibrary(assets)
      setLibraryState('ready')
    }).catch((error) => {
      setLibraryError(error?.message || 'Could not load My Assets.')
      setLibraryState('error')
    })
  }

  function addAsset(asset) {
    const item = createAssetSelection(asset)
    onChange((current) => {
      const list = Array.isArray(current) ? current : selections
      if (list.some((existing) => String(existing.id || existing.assetId) === item.id)) return list
      if (list.length >= 20) return list
      return [...list, item]
    })
  }

  function changeAsset(id, changes) {
    onChange((current) => updateAssetSelection(Array.isArray(current) ? current : selections, id, changes))
  }

  function removeAsset(id) {
    onChange((current) => removeAssetSelection(Array.isArray(current) ? current : selections, id))
  }

  async function searchExternal() {
    setExternalState('loading')
    setExternalError('')
    try {
      const result = await searchUnsplashAssets({ query: externalQuery, category: searchCategory, perPage: 6 })
      if (!result.available) {
        setExternalResults([])
        setExternalError('External image sourcing is not configured on this server.')
        setExternalState('unavailable')
        return
      }
      setExternalResults(result.results || [])
      setExternalState('ready')
    } catch (error) {
      setExternalError(error?.message || 'Could not search external images.')
      setExternalState('error')
    }
  }

  async function addExternalAsset(photo) {
    try {
      const asset = await selectUnsplashAsset(photo.id, { projectId })
      addAsset(asset)
    } catch (error) {
      setExternalError(error?.message || 'Could not select this external image.')
      setExternalState('error')
    }
  }

  const placementChoices = (purpose) => getAssetPlacements(purpose)
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <AssetUploader category={category} projectId={projectId} accept={accept} multiple maxFiles={20 - selections.length} onUploaded={addAsset} />
        <button type="button" onClick={toggleLibrary} className="rounded-lg border border-dp-line px-3 py-2 text-sm font-medium text-dp-black">
          {libraryOpen ? 'Close My Assets' : 'Add from My Assets'}
        </button>
        {enableExternalSearch && <button type="button" onClick={() => setExternalOpen((current) => !current)} className="rounded-lg border border-dp-line px-3 py-2 text-sm font-medium text-dp-black">
          {externalOpen ? 'Close Image Search' : 'Find content images'}
        </button>}
      </div>
      {enableExternalSearch && externalOpen && <div className="rounded-xl border border-dp-line bg-white p-4">
        <label className="block text-sm font-semibold text-dp-black" htmlFor="external-image-query">Optional content image search</label>
        <p className="mt-1 text-xs text-dp-muted">Search for real photography to use in the generated website. Selected images keep photographer attribution.</p>
        <div className="mt-3 flex flex-col gap-2 sm:flex-row">
          <input id="external-image-query" value={externalQuery} onChange={(event) => setExternalQuery(event.target.value)} maxLength={160} placeholder="For example, cinematic studio workspace" className={`${controlClass} flex-1`} />
          <button type="button" onClick={searchExternal} disabled={externalState === 'loading'} className="rounded-lg bg-dp-black px-3 py-2 text-sm font-medium text-white disabled:opacity-60">{externalState === 'loading' ? 'Searching...' : 'Search'}</button>
        </div>
        {externalError && <p role="alert" className="mt-2 text-sm text-red-600">{externalError}</p>}
        {externalState === 'ready' && !externalResults.length && <p className="mt-3 text-sm text-dp-muted">No suitable images were found. You can continue with your own assets or a non-photographic design.</p>}
        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          {externalResults.map((photo) => <article key={photo.id} className="overflow-hidden rounded-lg border border-dp-line">
            <img src={photo.trustedImageUrl} alt={photo.altDescription || 'External content image'} className="h-32 w-full object-cover" />
            <div className="p-3"><p className="truncate text-xs text-dp-muted">{photo.attribution?.text || 'Photo on Unsplash'}</p><button type="button" onClick={() => addExternalAsset(photo)} disabled={selections.length >= 20} className="mt-2 rounded border border-dp-line px-2 py-1 text-xs font-medium text-dp-black disabled:opacity-60">Use this image</button></div>
          </article>)}
        </div>
      </div>}
      {libraryOpen && (
        <div className="rounded-xl border border-dp-line bg-white p-4">
          <p className="mb-3 text-sm font-semibold text-dp-black">Choose existing files</p>
          {libraryState === 'loading' && <p role="status" className="text-sm text-dp-muted">Loading your assets…</p>}
          {libraryState === 'error' && <p role="alert" className="text-sm text-red-600">{libraryError}</p>}
          {libraryState === 'ready' && !library.length && <p className="text-sm text-dp-muted">Your asset library is empty.</p>}
          <div className="grid gap-2 sm:grid-cols-2">
            {library.map((asset) => {
              const id = String(asset.id || asset._id)
              const selected = selectedIds.has(id)
              return <button key={id} type="button" disabled={selected || selections.length >= 20} onClick={() => addAsset(asset)} className="flex min-w-0 items-center gap-3 rounded-lg border border-dp-line p-2 text-left disabled:opacity-55">
                {asset.mimeType?.startsWith('image/') ? <img src={asset.secureUrl} alt="" className="h-12 w-12 rounded object-cover" /> : <span className="grid h-12 w-12 place-items-center rounded bg-slate-100 text-xs font-bold text-slate-600">PDF</span>}
                <span className="min-w-0 flex-1"><span className="block truncate text-sm font-medium">{asset.originalFilename}</span><span className="text-xs text-dp-muted">{asset.mimeType} · {formatAssetSize(asset.size)}</span></span>
                <span className="text-xs">{selected ? 'Added' : 'Add'}</span>
              </button>
            })}
          </div>
        </div>
      )}
      {!selections.length && <p className="text-sm text-dp-muted">{emptyMessage}</p>}
      <div className="grid gap-3">
        {selections.map((asset) => {
          const id = String(asset.id || asset.assetId)
          const placements = placementChoices(asset.purpose)
          const purposeChoices = ASSET_PURPOSES.filter((purpose) => asset.mimeType === 'application/pdf'
            ? purpose.value === 'requirements-document'
            : purpose.value !== 'requirements-document')
          return <article key={id} className="rounded-xl border border-dp-line bg-white p-3 sm:p-4">
            <div className="flex items-start gap-3">
              {asset.mimeType?.startsWith('image/') ? <img src={asset.secureUrl} alt="" className="h-14 w-14 shrink-0 rounded-lg object-cover" /> : <span className="grid h-14 w-14 shrink-0 place-items-center rounded-lg bg-slate-100 text-xs font-bold text-slate-600">PDF</span>}
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-semibold text-dp-black">{asset.originalFilename || asset.filename || 'Uploaded file'}</p>
                <p className="mt-0.5 text-xs text-dp-muted">{asset.mimeType || 'File'} · {formatAssetSize(asset.size || 0)} · Ready</p>
                {asset.source === 'unsplash' && asset.attributionUrl && <a href={asset.attributionUrl} target="_blank" rel="noreferrer" className="mt-1 block truncate text-xs text-dp-muted underline">{asset.attributionText || 'Photo attribution'}</a>}
              </div>
              <button type="button" onClick={() => removeAsset(id)} className="text-sm text-dp-muted underline">Remove</button>
            </div>
            <div className="mt-3 grid gap-3 sm:grid-cols-2">
              <label className="text-xs font-medium text-dp-muted">Purpose
                <select className={`${controlClass} mt-1`} value={asset.purpose} onChange={(event) => changeAsset(id, { purpose: event.target.value, placement: 'ai', customPurpose: event.target.value === 'other' ? asset.customPurpose : '' })}>
                  {purposeChoices.map((purpose) => <option key={purpose.value} value={purpose.value}>{purpose.label}</option>)}
                </select>
              </label>
              <label className="text-xs font-medium text-dp-muted">Placement
                <select className={`${controlClass} mt-1`} value={placements.some(([value]) => value === asset.placement) ? asset.placement : 'ai'} onChange={(event) => changeAsset(id, { placement: event.target.value, placementDetails: event.target.value === 'other' ? asset.placementDetails : '' })}>
                  {placements.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                </select>
              </label>
            </div>
            {(asset.purpose === 'other' || asset.placement === 'other') && <div className="mt-3 grid gap-3 sm:grid-cols-2">
              {asset.purpose === 'other' && <label className="text-xs font-medium text-dp-muted">Intended use<input className={`${controlClass} mt-1`} maxLength={160} value={asset.customPurpose || ''} onChange={(event) => changeAsset(id, { customPurpose: event.target.value })} placeholder="Describe what this file is for" /></label>}
              {asset.placement === 'other' && <label className="text-xs font-medium text-dp-muted">Placement details<input className={`${controlClass} mt-1`} maxLength={160} value={asset.placementDetails || ''} onChange={(event) => changeAsset(id, { placementDetails: event.target.value })} placeholder="Name the section or location" /></label>}
            </div>}
            <details className="mt-3">
              <summary className="cursor-pointer text-xs font-medium text-dp-muted">Specific instructions (optional)</summary>
              <textarea className={`${controlClass} mt-2`} rows={2} maxLength={1000} value={asset.instructions || ''} onChange={(event) => changeAsset(id, { instructions: event.target.value })} placeholder="For example: do not crop this image." />
            </details>
          </article>
        })}
      </div>
    </div>
  )
}
