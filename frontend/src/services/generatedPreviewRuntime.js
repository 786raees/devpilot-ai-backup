import * as esbuild from 'esbuild-wasm'
import wasmUrl from 'esbuild-wasm/esbuild.wasm?url'
import { findGeneratedFrontendEntryPoint, normalizeGeneratedProjectFiles } from './generatedProjectFiles'
import { previewExceptionSanitizerSource } from './previewErrorDiagnostics'
import { collectExternalModuleSpecifiers, externalCssImportError, externalModuleImportError, isSupportedExternalCssResource, verifyPreviewDependencies } from './previewDependencyResolution'
import { getPreviewPackageDefaultVersion, isSupportedPreviewPackage } from './previewDependencyContract'
import { previewRouterShimSource } from './previewRouterShim'

const assetExtensions = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.avif', '.svg', '.woff', '.woff2', '.ttf', '.otf', '.mp4', '.webm'])
const moduleExtensions = ['.js', '.jsx', '.ts', '.tsx', '.mjs', '.json']
let initialization

function normalizePath(path) {
  const parts = []
  for (const part of path.replace(/\\/g, '/').split('/')) {
    if (!part || part === '.') continue
    if (part === '..') parts.pop()
    else parts.push(part)
  }
  return parts.join('/')
}

function findPath(files, requestedPath) {
  if (files.has(requestedPath)) return requestedPath
  const lowercasePath = requestedPath.toLowerCase()
  for (const path of files.keys()) if (path.toLowerCase() === lowercasePath) return path
  return null
}

function packageName(specifier) {
  const parts = specifier.split('/')
  return specifier.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0]
}

function explicitPackageVersion(value, packageName) {
  const declared = String(value || '').trim()
  // Generated package.json files commonly use npm's caret/tilde ranges. Pick
  // the declared lower bound so the iframe always loads a reproducible URL.
  const match = declared.match(/^[~^]?((?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[\w.-]+)?)(?:\s|$)/)
  if (match) return match[1]
  if (/^(?:\d+\.x|\d+\.\d+\.x|\*|latest)$/.test(declared)) {
    throw new Error(`Preview cannot resolve ${packageName}: use an explicit major.minor.patch version in package.json, received "${declared}".`)
  }
  throw new Error(`Preview cannot resolve ${packageName}: unsupported or missing package version "${declared || 'not declared'}".`)
}

function getAssetMime(path) {
  const extension = path.slice(path.lastIndexOf('.')).toLowerCase()
  return ({ '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.avif': 'image/avif', '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.otf': 'font/otf', '.mp4': 'video/mp4', '.webm': 'video/webm' })[extension] || 'application/octet-stream'
}

function makePublicAssetMap(files) {
  const assets = {}
  for (const [path, file] of files) {
    if (!path.startsWith('public/') || typeof file.content !== 'string') continue
    const publicPath = `/${path.slice('public/'.length)}`
    const mime = getAssetMime(path)
    assets[publicPath] = `data:${mime};charset=utf-8,${encodeURIComponent(file.content)}`
  }
  return assets
}

function packageImports(packageJson, specifiers) {
  const dependencies = { ...(packageJson.dependencies || {}), ...(packageJson.peerDependencies || {}) }
  const imports = {}
  const requests = []

  for (const specifier of specifiers) {
    const externalUrlError = externalModuleImportError(specifier)
    if (externalUrlError) throw new Error(externalUrlError)
    const name = packageName(specifier)
    if (!isSupportedPreviewPackage(name)) {
      throw new Error(`Preview cannot currently resolve dependency: ${name}`)
    }
    const version = explicitPackageVersion(
      dependencies[name] || getPreviewPackageDefaultVersion(name) || (name === 'react' || name === 'react-dom' ? '19.2.8' : ''),
      name,
    )
    const subpath = specifier === name ? '' : specifier.slice(name.length + 1)
    const url = `https://esm.sh/${name}@${version}${subpath ? `/${subpath}` : ''}?external=react,react-dom`
    imports[specifier] = url
    requests.push({ packageName: name, specifier, version, url })
  }

  return { imports, requests }
}

export async function bundleGeneratedFrontend(generatedFiles, { signal } = {}) {
  if (!initialization) initialization = esbuild.initialize({ wasmURL: wasmUrl })
  await initialization

  const files = normalizeGeneratedProjectFiles(generatedFiles)
  const appFiles = new Map([...files].filter(([path]) => !path.toLowerCase().startsWith('backend/')))
  const packageFile = files.get('package.json')
  let packageJson = {}
  try { packageJson = JSON.parse(packageFile?.content || '{}') } catch { throw new Error('The generated frontend package.json is invalid.') }

  const entryPoint = findGeneratedFrontendEntryPoint(appFiles)
  if (!entryPoint) throw new Error('No supported frontend entry point was found (src/main.jsx or src/main.tsx).')
  const result = await esbuild.build({
    entryPoints: [entryPoint],
    bundle: true,
    write: false,
    // esbuild emits imported CSS as a separate output file. Even with
    // `write: false`, it requires an output directory to name that file.
    // The output remains in memory and is sent only to the sandbox iframe.
    outdir: 'preview-output',
    format: 'esm',
    platform: 'browser',
    target: ['es2020'],
    metafile: true,
    jsx: 'automatic',
    sourcemap: false,
    minify: false,
    define: { 'import.meta.env': JSON.stringify({ BASE_URL: '/', MODE: 'production', DEV: false, PROD: true, SSR: false }) },
    plugins: [{
      name: 'generated-project-files',
      setup(build) {
        build.onResolve({ filter: /.*/ }, (args) => {
          if (args.namespace === 'preview-router') return { path: args.path, external: true }
          if (isSupportedExternalCssResource(args)) return { path: args.path, external: true }
          const externalCssError = externalCssImportError(args)
          if (externalCssError) return { errors: [{ text: externalCssError }] }
          const externalUrlError = externalModuleImportError(args.path)
          if (externalUrlError) return { errors: [{ text: externalUrlError }] }
          if (args.path === 'react-router-dom') {
            if (!packageJson.dependencies?.['react-router-dom'] && !packageJson.peerDependencies?.['react-router-dom']) return { errors: [{ text: 'Preview does not load undeclared package "react-router-dom".' }] }
            return { path: args.path, namespace: 'preview-router' }
          }
          const directPath = findPath(appFiles, normalizePath(args.path))
          if (directPath) {
            const extension = directPath.slice(directPath.lastIndexOf('.')).toLowerCase()
            if (assetExtensions.has(extension)) return { path: directPath, namespace: 'generated-asset' }
            return { path: directPath, namespace: 'generated' }
          }
          if (args.path.startsWith('.') || args.path.startsWith('/')) {
            const base = args.path.startsWith('@/')
              ? normalizePath(`src/${args.path.slice(2)}`)
              : args.path.startsWith('/src/')
                ? normalizePath(args.path.slice(1))
                : args.path.startsWith('/')
                  ? `public/${args.path.slice(1)}`
                  : normalizePath(`${args.importer ? args.importer.split('/').slice(0, -1).join('/') : ''}/${args.path}`)
            const candidates = [base, ...moduleExtensions.map((extension) => `${base}${extension}`), ...moduleExtensions.map((extension) => `${base}/index${extension}`)]
            const assetMatch = candidates.map((path) => findPath(appFiles, path)).find((path) => path && assetExtensions.has(path.slice(path.lastIndexOf('.')).toLowerCase()))
            if (assetMatch) return { path: assetMatch, namespace: 'generated-asset' }
            const match = candidates.map((path) => findPath(appFiles, path)).find(Boolean)
            if (match) return { path: match, namespace: 'generated' }
            if (assetExtensions.has(base.slice(base.lastIndexOf('.')))) return { path: base, namespace: 'generated-asset' }
            return { errors: [{ text: `Could not resolve generated import "${args.path}" from ${args.importer || entryPoint}.` }] }
          }

          const name = packageName(args.path)
          const declared = Boolean(
            packageJson.dependencies?.[name]
            || packageJson.peerDependencies?.[name]
            || getPreviewPackageDefaultVersion(name)
            || ['react', 'react-dom'].includes(name),
          )
          if (!declared) return { errors: [{ text: `Preview does not load undeclared package "${name}".` }] }
          if (!isSupportedPreviewPackage(name)) return { errors: [{ text: `The isolated preview does not support dependency "${name}" yet.` }] }
          return { path: args.path, external: true }
        })

        build.onLoad({ filter: /.*/, namespace: 'generated' }, (args) => {
          const file = appFiles.get(normalizePath(args.path))
          if (!file) return { errors: [{ text: `Generated file "${args.path}" is missing.` }] }
          const extension = args.path.slice(args.path.lastIndexOf('.')).toLowerCase()
          const loader = extension === '.jsx' ? 'jsx' : extension === '.tsx' ? 'tsx' : extension === '.ts' ? 'ts' : extension === '.json' ? 'json' : extension === '.css' ? 'css' : 'js'
          return { contents: file.content, loader, resolveDir: args.path.slice(0, args.path.lastIndexOf('/')) }
        })

        build.onLoad({ filter: /.*/, namespace: 'generated-asset' }, (args) => {
          const path = normalizePath(args.path)
          const file = appFiles.get(path)
          if (!file) return { errors: [{ text: `Generated asset "${path}" is missing.` }] }
          return { contents: file.content, loader: 'dataurl' }
        })

        build.onLoad({ filter: /.*/, namespace: 'preview-router' }, () => ({
          contents: previewRouterShimSource,
          loader: 'js',
        }))


      },
    }],
  })

  const js = result.outputFiles.find((file) => file.path.endsWith('.js'))?.text
  const css = result.outputFiles.find((file) => file.path.endsWith('.css'))?.text || ''
  if (!js) throw new Error('The generated frontend bundle is empty.')
  const externalSpecifiers = new Set(['react', 'react-dom', ...collectExternalModuleSpecifiers(result.metafile)])
  const { imports, requests } = packageImports(packageJson, externalSpecifiers)
  await verifyPreviewDependencies(requests, { signal })
  return { js, css, imports, dependencyRequests: requests, assets: makePublicAssetMap(files), title: getHtmlTitle(files.get('index.html')?.content), rootId: getHtmlRootId(files.get('index.html')?.content) }
}

function getHtmlTitle(html = '') {
  const match = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)
  return match?.[1]?.replace(/<[^>]*>/g, '').trim().slice(0, 120) || 'Generated Preview'
}

function getHtmlRootId(html = '') {
  const match = html.match(/<div\b[^>]*\bid=["']([\w-]+)["'][^>]*>/i)
  return match?.[1] || 'root'
}

function escapeScriptJson(value) {
  return JSON.stringify(value).replace(/</g, '\\u003c')
}

const selectionProtocolSource = String.raw`(function(){
var selectionProtocolVersion=1, selectionGeometryFrame=0, editingElement=null, editingOriginalContent='', dragState=null, dragSuppressClick=false;
var editableTextTags=/^(H1|H2|H3|H4|H5|H6|P|SPAN|BUTTON|A|LI|LABEL|SMALL|STRONG|EM|BLOCKQUOTE|CAPTION|DT|DD|TH|TD)$/i;
function selectionSnapshot(type,node,reason){
  if(!node||!document.documentElement.contains(node)){send('ELEMENT_SELECTION_CLEARED',{protocol:selectionProtocolVersion,reason:reason||'stale-element'});return}
  send(type,{protocol:selectionProtocolVersion,element:describe(node),viewport:{width:window.innerWidth,height:window.innerHeight,scrollX:window.scrollX,scrollY:window.scrollY},reason:reason||'interaction'});
}
function scheduleSelectionGeometry(reason){
  if(selectionGeometryFrame)return;
  selectionGeometryFrame=requestAnimationFrame(function(){
    selectionGeometryFrame=0;
    if(!selectionMode)return;
    if(selectedElement&&!document.documentElement.contains(selectedElement)){selectedElement=null;send('ELEMENT_SELECTION_CLEARED',{protocol:selectionProtocolVersion,reason:'stale-element'});return}
    if(hoveredElement&&!document.documentElement.contains(hoveredElement))hoveredElement=null;
    if(hoveredElement)selectionSnapshot('ELEMENT_HOVERED',hoveredElement,reason||'geometry');
    if(selectedElement)selectionSnapshot('ELEMENT_SELECTION_GEOMETRY',selectedElement,reason||'geometry');
  });
}
function interactiveElement(node){return node&&node.closest&&node.closest('button,input,select,textarea,summary,[role="button"]')}
function editableTextElement(node){
  var target=node&&node.closest&&node.closest('*');
  if(!target||target===document.body||target===document.documentElement||!editableTextTags.test(target.tagName)||target.matches('script,style,textarea,input,select,option,[contenteditable="false"]')||target.children.length||!String(target.textContent||'').trim())return null;
  return target;
}
function sendTextMessage(type,element,content,reason){
  if(!element)return;
  send(type,{protocol:selectionProtocolVersion,element:describe(element),content:String(content||'').slice(0,5000),viewport:{width:window.innerWidth,height:window.innerHeight,scrollX:window.scrollX,scrollY:window.scrollY},reason:reason||'text-edit'});
}
function placeCaretAtPoint(element,event){
  var range=null;
  if(document.caretRangeFromPoint)range=document.caretRangeFromPoint(event.clientX,event.clientY);
  else if(document.caretPositionFromPoint){var position=document.caretPositionFromPoint(event.clientX,event.clientY);if(position){range=document.createRange();range.setStart(position.offsetNode,position.offset);range.collapse(true)}}
  var selection=window.getSelection();
  if(range&&element.contains(range.startContainer)&&selection){selection.removeAllRanges();selection.addRange(range);return}
  if(selection){selection.removeAllRanges();var fallback=document.createRange();fallback.selectNodeContents(element);fallback.collapse(false);selection.addRange(fallback)}
}
function finishTextEditing(save,reason){
  if(!editingElement)return;
  var element=editingElement, original=editingOriginalContent, content=String(element.textContent||'');
  if(!save){element.textContent=original;content=original}
  element.removeAttribute('contenteditable');element.removeAttribute('spellcheck');element.removeAttribute('data-devpilot-editing');editingElement=null;editingOriginalContent='';
  if(save&&content!==original)sendTextMessage('ELEMENT_TEXT_EDIT_COMMITTED',element,content,reason||'blur');
  else if(!save)sendTextMessage('ELEMENT_TEXT_EDIT_CANCELLED',element,content,reason||'escape');
  scheduleSelectionGeometry('text-edit');
}
function startTextEditing(element,event){
  if(editingElement===element)return;
  if(editingElement)finishTextEditing(true,'switch');
  event.preventDefault();event.stopPropagation();
  editingElement=element;editingOriginalContent=String(element.textContent||'');selectedElement=element;
  if(selectedElement)selectedElement.setAttribute('data-devpilot-selected','true');
  element.setAttribute('contenteditable','true');element.setAttribute('spellcheck','false');element.setAttribute('data-devpilot-editing','true');element.focus();placeCaretAtPoint(element,event);
  sendTextMessage('ELEMENT_TEXT_EDIT_STARTED',element,editingOriginalContent,'double-click');
}
function layoutFingerprint(node){return {tagName:node.tagName.toLowerCase(),id:String(node.id||'').slice(0,120),classNames:String(node.className&&node.className.baseVal||node.className||'').slice(0,300)}}
function supportedLayoutContainer(node){if(!node||node===document.body||node===document.documentElement)return false;var style=getComputedStyle(node);if(style.display==='flex'||style.display==='inline-flex')return true;if(style.display==='grid')return style.gridColumnStart==='auto'&&style.gridColumnEnd==='auto'&&style.gridRowStart==='auto'&&style.gridRowEnd==='auto';return false}
function excludedDragElement(node){return !node||node===document.body||node===document.documentElement||/^(html|body|script|style|input|textarea|select|option|button)$/i.test(node.tagName)||node.closest('[contenteditable="true"]')||['fixed','absolute'].includes(getComputedStyle(node).position)}
function layoutDirection(parent){var style=getComputedStyle(parent),isGrid=style.display==='grid',flow=style.gridAutoFlow||'row',direction=style.flexDirection||'row';return {horizontal:isGrid?/row/.test(flow):/row/.test(direction),reverse:!isGrid&&/reverse/.test(direction)}}
function orderedLayoutChildren(parent){var children=Array.from(parent.children),domIndex=new Map(children.map(function(child,index){return [child,index]}));children.sort(function(a,b){var orderA=Number.parseInt(getComputedStyle(a).order,10)||0,orderB=Number.parseInt(getComputedStyle(b).order,10)||0;return orderA-orderB||domIndex.get(a)-domIndex.get(b)});if(layoutDirection(parent).reverse)children.reverse();return children}
function dragCandidate(node){var current=node&&node.closest?node.closest('*'):null;while(current&&current!==document.body){var parent=current.parentElement;if(supportedLayoutContainer(parent)){if(excludedDragElement(current))return null;var children=Array.from(parent.children);if((children.length<2&&!current.hasAttribute('data-devpilot-element'))||children.some(excludedDragElement))return null;return {element:current,parent:parent,children:orderedLayoutChildren(parent)}}current=current.parentElement}return null}
function dragMessage(type,state,extra){if(!state)return;send(type,Object.assign({protocol:selectionProtocolVersion,element:describe(state.candidate.element),viewport:{width:window.innerWidth,height:window.innerHeight,scrollX:window.scrollX,scrollY:window.scrollY}},extra||{}))}
function directChildAtPoint(node,parent){var child=node&&node.closest?node.closest('*'):null;while(child&&child.parentElement&&child.parentElement!==parent)child=child.parentElement;return child&&child.parentElement===parent?child:null}
function dropForPoint(state,event){var target=document.elementFromPoint(event.clientX,event.clientY),candidate=dragCandidate(target);if(candidate&&candidate.parent===state.candidate.parent&&candidate.element!==state.candidate.element){var rect=candidate.element.getBoundingClientRect(),direction=layoutDirection(candidate.parent),horizontal=direction.horizontal,before=horizontal?event.clientX<rect.left+rect.width/2:event.clientY<rect.top+rect.height/2;var remaining=state.candidate.children.filter(function(child){return child!==state.candidate.element}),targetIndex=remaining.indexOf(candidate.element),insertIndex=Math.max(0,Math.min(remaining.length,before?targetIndex:targetIndex+1));return {target:candidate.element,before:before,insertIndex:insertIndex,indicator:{x:horizontal?(before?rect.left:rect.right-2):rect.left,y:horizontal?rect.top:(before?rect.top:rect.bottom-2),width:horizontal?2:rect.width,height:horizontal?rect.height:2}}}
var sourceElementId=state.candidate.element.getAttribute('data-devpilot-element'),sourceContainerId=state.candidate.parent.getAttribute('data-devpilot-container'),destination=target&&target.closest?target.closest('[data-devpilot-container]'):null;if(!sourceElementId||!sourceContainerId||!supportedLayoutContainer(destination)||destination===state.candidate.parent||!destination.getAttribute('data-devpilot-container'))return null;var destinationChild=directChildAtPoint(target,destination),destinationChildren=orderedLayoutChildren(destination),destinationIndex=destinationChild?destinationChildren.indexOf(destinationChild):destinationChildren.length;if(destinationChild===state.candidate.element)return null;var destinationDirection=layoutDirection(destination),destinationRect=destinationChild&&destinationChild.getBoundingClientRect(),destinationHorizontal=destinationDirection.horizontal,beforeDestination=destinationChild?destinationHorizontal?event.clientX<destinationRect.left+destinationRect.width/2:event.clientY<destinationRect.top+destinationRect.height/2:true;var crossIndex=Math.max(0,Math.min(destinationChildren.length,beforeDestination?destinationIndex:destinationIndex+1));return {cross:true,target:destinationChild||destination,before:beforeDestination,insertIndex:crossIndex,destination:destination,indicator:destinationChild?{x:destinationHorizontal?(beforeDestination?destinationRect.left:destinationRect.right-2):destinationRect.left,y:destinationHorizontal?destinationRect.top:(beforeDestination?destinationRect.top:destinationRect.bottom-2),width:destinationHorizontal?2:destinationRect.width,height:destinationHorizontal?destinationRect.height:2}:{x:destination.getBoundingClientRect().left,y:destination.getBoundingClientRect().top,width:destination.getBoundingClientRect().width,height:2}}}
function layoutRecord(node,parent,originalIndex,order){return {version:1,mode:'same-parent-order',elementSelector:elementPath(node),parentSelector:elementPath(parent),elementFingerprint:layoutFingerprint(node),parentFingerprint:layoutFingerprint(parent),originalIndex:originalIndex,order:order}}
function finishDrag(save,reason){if(!dragState)return;var state=dragState;dragState=null;if(!save||!state.drop){dragMessage('ELEMENT_DRAG_CANCELLED',state,{reason:reason||'cancel'});return}if(state.drop.cross){dragSuppressClick=true;dragMessage('ELEMENT_LAYOUT_MOVE_REQUESTED',state,{transaction:{version:1,mode:'cross-container-move',elementId:state.candidate.element.getAttribute('data-devpilot-element'),sourceContainerId:state.candidate.parent.getAttribute('data-devpilot-container'),destinationContainerId:state.drop.destination.getAttribute('data-devpilot-container'),originContainerId:state.candidate.parent.getAttribute('data-devpilot-container'),sourceIndex:state.candidate.children.indexOf(state.candidate.element),destinationIndex:state.drop.insertIndex,elementFingerprint:layoutFingerprint(state.candidate.element),sourceContainerFingerprint:layoutFingerprint(state.candidate.parent),destinationContainerFingerprint:layoutFingerprint(state.drop.destination)},reason:reason||'drop'});return}var ordered=state.candidate.children.filter(function(child){return child!==state.candidate.element});ordered.splice(state.drop.insertIndex,0,state.candidate.element);var direction=layoutDirection(state.candidate.parent),layouts=ordered.map(function(node,index){var order=direction.reverse?ordered.length-1-index:index;return layoutRecord(node,state.candidate.parent,state.candidate.children.indexOf(node),order)});layouts.forEach(function(record){var node=document.querySelector(record.elementSelector);if(node)node.style.order=String(record.order)});dragSuppressClick=true;dragMessage('ELEMENT_LAYOUT_COMMITTED',state,{layout:layouts.find(function(record){return record.elementSelector===elementPath(state.candidate.element)}),siblingLayouts:layouts,reason:reason||'drop'});scheduleSelectionGeometry('layout-drop')}
document.addEventListener('pointerdown',function(event){if(!selectionMode||event.button!==0||event.metaKey||event.ctrlKey||event.shiftKey||event.altKey||editingElement)return;var candidate=dragCandidate(event.target);if(candidate){dragState={candidate:candidate,pointerId:event.pointerId,startX:event.clientX,startY:event.clientY,dragging:false,drop:null};try{event.target.setPointerCapture?.(event.pointerId)}catch(_){}}},true);
document.addEventListener('pointermove',function(event){if(!dragState||event.pointerId!==dragState.pointerId)return;var distance=Math.hypot(event.clientX-dragState.startX,event.clientY-dragState.startY);if(!dragState.dragging&&distance>=7){dragState.dragging=true;event.preventDefault();event.stopPropagation();dragMessage('ELEMENT_DRAG_STARTED',dragState,{reason:'threshold'})}if(!dragState.dragging)return;event.preventDefault();event.stopPropagation();dragState.drop=dropForPoint(dragState,event);if(dragState.drop)dragMessage('ELEMENT_DRAG_OVER',dragState,{dropIndicator:dragState.drop.indicator,dropPosition:dragState.drop.before?'before':'after',target:describe(dragState.drop.target)});else dragMessage('ELEMENT_DRAG_OVER',dragState,{dropIndicator:null})},true);
document.addEventListener('pointerup',function(event){if(!dragState||event.pointerId!==dragState.pointerId)return;if(dragState.dragging){event.preventDefault();event.stopPropagation();finishDrag(true,'drop')}else dragState=null},true);
document.addEventListener('pointercancel',function(event){if(dragState&&event.pointerId===dragState.pointerId)finishDrag(false,'pointer-cancel')},true);
document.addEventListener('keydown',function(event){if(event.key==='Escape'&&dragState){event.preventDefault();event.stopPropagation();finishDrag(false,'escape')}},true);
document.addEventListener('click',function(event){if(dragSuppressClick){dragSuppressClick=false;event.preventDefault();event.stopPropagation()}},true);
document.addEventListener('dblclick',function(event){
  if(!selectionMode)return;
  var target=editableTextElement(event.target);
  if(!target)return;
  startTextEditing(target,event);
},true);
document.addEventListener('focusout',function(event){
  if(editingElement&&(event.target===editingElement||editingElement.contains(event.target)))finishTextEditing(true,'blur');
},true);
document.addEventListener('keydown',function(event){
  if(!editingElement||event.target!==editingElement)return;
  if(event.key==='Escape'){event.preventDefault();event.stopPropagation();finishTextEditing(false,'escape')}
},true);
document.addEventListener('input',function(event){
  if(!editingElement||event.target!==editingElement)return;
  var content=String(editingElement.textContent||'');
  if(content.length>5000){editingElement.textContent=content.slice(0,5000);var selection=window.getSelection();if(selection){selection.removeAllRanges();var range=document.createRange();range.selectNodeContents(editingElement);range.collapse(false);selection.addRange(range)}}
},true);
document.addEventListener('mousemove',function(event){
  if(!selectionMode)return;
  var target=event.target.closest&&event.target.closest('*');
  if(!target||target===document.body||target===document.documentElement){if(hoveredElement){hoveredElement.removeAttribute('data-devpilot-hovered');hoveredElement=null}return}
  if(hoveredElement===target)return;
  if(hoveredElement)hoveredElement.removeAttribute('data-devpilot-hovered');
  hoveredElement=target;target.setAttribute('data-devpilot-hovered','true');selectionSnapshot('ELEMENT_HOVERED',target,'hover');
},true);
document.addEventListener('click',function(event){
  if(!selectionMode)return;
  if(editingElement){if(editingElement.contains(event.target))return;finishTextEditing(true,'focus-change')}
  var anchor=event.target.closest&&event.target.closest('a[href]');
  if(anchor){
    var href=(anchor.getAttribute('href')||'').trim();
    var textTarget=editableTextElement(event.target);
    if(href&&href.charAt(0)!=='#'&&!/^[a-z][a-z0-9+.-]*:/i.test(href)&&href.indexOf('//')!==0&&!textTarget)return;
    event.preventDefault();event.stopPropagation();
  }
  var target=event.target.closest&&event.target.closest('*');
  if(!target||target===document.body||target===document.documentElement){selectedElement=null;send('ELEMENT_SELECTION_CLEARED',{protocol:selectionProtocolVersion,reason:'empty-target'});return}
  if(interactiveElement(target)&&!anchor){event.preventDefault();event.stopPropagation()}
  if(selectedElement)selectedElement.removeAttribute('data-devpilot-selected');
  selectedElement=target;target.setAttribute('data-devpilot-selected','true');selectionSnapshot('ELEMENT_SELECTED',target,'click');
},true);
window.addEventListener('resize',function(){scheduleSelectionGeometry('resize')});
window.addEventListener('scroll',function(){scheduleSelectionGeometry('scroll')},true);
var selectionObserver=new MutationObserver(function(){scheduleSelectionGeometry('dom-mutation')});
selectionObserver.observe(document.documentElement,{subtree:true,childList:true,characterData:true});
var editorLayoutObserver=new MutationObserver(function(){scheduleLayoutState()});
editorLayoutObserver.observe(document.documentElement,{subtree:true,childList:true});
var editingStyle=document.createElement('style');editingStyle.textContent='[data-devpilot-editing="true"]{outline:2px solid #6d5dfc!important;outline-offset:2px;cursor:text!important}';document.head.appendChild(editingStyle);
window.addEventListener('message',function(event){if(!isParentMessage(event))return;if(event.data.type==='selection-refresh')scheduleSelectionGeometry('editor-state')});
})();`;

export function createPreviewDocument(imports, rootId = 'root', instanceId = 'preview') {
  const importMap = escapeScriptJson({ imports })
  const safeRootId = /^[\w-]+$/.test(rootId) ? rootId : 'root'
  const safeInstanceId = typeof instanceId === 'string' && /^[A-Za-z0-9_.:-]{1,120}$/.test(instanceId) ? instanceId : 'preview'
  const serializedInstanceId = escapeScriptJson(safeInstanceId)
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline' blob: https://esm.sh; style-src 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com data:; img-src https: data: blob:; connect-src https://esm.sh; form-action 'none'; base-uri 'none';"><script type="importmap">${importMap}</script><style>html,body,#${safeRootId}{min-height:100%;margin:0}#${safeRootId}{min-height:100vh}#preview-error{font:14px system-ui,sans-serif;margin:32px;color:#9b1c1c;white-space:pre-wrap}[data-devpilot-hovered="true"]{outline:1px solid #8b80ff!important;outline-offset:1px}[data-devpilot-selected="true"]{outline:2px solid #6d5dfc!important;outline-offset:2px}</style></head><body><div id="${safeRootId}"></div><script>(function(){
 var channel='devpilot-preview', wireVersion=2, instanceId=${serializedInstanceId}, stage='iframe-boot', runtimeFailed=false, runtimeReady=false, communicationPort=null;
${previewExceptionSanitizerSource}
function send(type,detail){var message=Object.assign({channel:channel,wireVersion:wireVersion,instanceId:instanceId,type:type},detail||{});if(communicationPort)communicationPort.postMessage(message)}
function isParentMessage(event){return event.source===parent&&event.data&&event.data.channel===channel&&event.data.wireVersion===wireVersion&&event.data.instanceId===instanceId&&typeof event.data.type==='string'&&['INIT_RUNTIME_CHANNEL','selection-mode','APPLY_EDITOR_STATE','render','RESELECT_ELEMENT','selection-refresh'].indexOf(event.data.type)!==-1}
window.addEventListener('message',function(event){if(!isParentMessage(event)||(event.data.type==='INIT_RUNTIME_CHANNEL'&&(!event.ports||event.ports.length!==1)))event.stopImmediatePropagation()},true)
function setStage(value){stage=value;send('stage',{stage:value})}
 function fail(message,details){if(runtimeFailed)return;runtimeFailed=true;send('DEV_PILOT_PREVIEW_ERROR',Object.assign({stage:stage,errorType:'runtime',message:String(message||'Preview runtime error').slice(0,1000)},details||{}))}
window.addEventListener('error',function(e){var target=e.target;var url=target&&(target.src||target.href)||'';if(url){fail('Preview resource or script failed to load',{errorType:'resource-load'});return}var exception=sanitizePreviewException({name:e.error&&e.error.name,message:e.error&&e.error.message||e.message,stack:e.error&&e.error.stack,filename:e.filename,line:e.lineno,column:e.colno});fail(exception.message,{errorType:'javascript',errorName:exception.name,stack:exception.stack,filename:exception.filename,line:exception.line,column:exception.column})});
 window.addEventListener('unhandledrejection',function(e){var reason=e.reason,message=reason&&reason.message||reason||'Unhandled preview rejection';if((reason&&reason.code==='ERR_NETWORK')||/network error|failed to fetch|load failed|network request failed/i.test(String(message)))return;fail(message,{errorType:'unhandled-rejection'})});
 window.addEventListener('securitypolicyviolation',function(e){if(e.violatedDirective==='connect-src')return;fail('Iframe Content Security Policy blocked a resource',{errorType:'csp',directive:e.violatedDirective,blockedURI:String(e.blockedURI||'').slice(0,500)})});
var selectionMode=false, selectedElement=null, hoveredElement=null, assets={}, editorState={};
${selectionProtocolSource}
var currentRoute={pathname:'/',search:'',hash:''};
function normalizeRoute(value){try{var raw=typeof value==='string'?value:String((value&&value.pathname)||'/')+(value&&value.search||'')+(value&&value.hash||'');if(raw.length>2500||raw.indexOf('//')===0||/[\\u0000-\\u001f]/.test(raw))return null;var url=new URL(raw,'https://devpilot.invalid');if(url.origin!=='https://devpilot.invalid')return null;return {pathname:url.pathname,search:url.search,hash:url.hash}}catch(_){return null}}
function reportNavigation(value){var route=normalizeRoute(value);if(!route)return;currentRoute=route;send('DEV_PILOT_PREVIEW_NAVIGATION',{route:route})}
window.addEventListener('devpilot:generated-navigation',function(event){reportNavigation(event.detail)});
window.addEventListener('hashchange',function(){if(window.location.hash&&window.location.hash.slice(1).startsWith('/')){var hashRoute=normalizeRoute(window.location.hash.slice(1));if(hashRoute){reportNavigation(hashRoute);window.dispatchEvent(new CustomEvent('devpilot:route-navigate',{detail:hashRoute}))}}else reportNavigation({pathname:currentRoute.pathname,search:currentRoute.search,hash:window.location.hash})});
document.addEventListener('error',function(event){var image=event.target;if(image&&image.tagName==='IMG'){image.setAttribute('data-devpilot-image-error','true');image.setAttribute('title','Image could not be loaded');image.style.outline='1px dashed #c44';image.style.outlineOffset='-2px';send('image-error')}},true);
function rewriteAssets(){document.querySelectorAll('[src],[poster],[href]').forEach(function(node){['src','poster','href'].forEach(function(attr){var value=node.getAttribute(attr);if(value&&assets[value])node.setAttribute(attr,assets[value])})})}
var assetObserver=new MutationObserver(rewriteAssets);assetObserver.observe(document.documentElement,{subtree:true,childList:true,attributes:true,attributeFilter:['src','poster','href']});
 window.addEventListener('message',function(event){if(!isParentMessage(event)||event.data.type!=='RESELECT_ELEMENT')return;var requestedId=String(event.data.elementId||''),matches=Array.from(document.querySelectorAll('[data-devpilot-element]')).filter(function(node){return node.getAttribute('data-devpilot-element')===requestedId});if(matches.length!==1)return;if(selectedElement)selectedElement.removeAttribute('data-devpilot-selected');selectedElement=matches[0];selectedElement.setAttribute('data-devpilot-selected','true');send('ELEMENT_SELECTED',{element:describe(selectedElement),reason:'stable-identity'})});
function elementPath(node){var parts=[];while(node&&node!==document.body){var index=1,sibling=node;while((sibling=sibling.previousElementSibling))if(sibling.tagName===node.tagName)index++;parts.unshift(node.tagName.toLowerCase()+':nth-of-type('+index+')');node=node.parentElement}return 'body>'+parts.join('>')}
function describe(node){var computed=getComputedStyle(node),rect=node.getBoundingClientRect();return {path:elementPath(node),elementId:node.getAttribute('data-devpilot-element')||'',containerId:node.getAttribute('data-devpilot-container')||'',tagName:node.tagName.toLowerCase(),textPreview:(node.innerText||node.textContent||'').trim().slice(0,500),classNames:String(node.className&&node.className.baseVal||node.className||'').slice(0,300),id:String(node.id||'').slice(0,120),rect:{x:Math.round(rect.x),y:Math.round(rect.y),width:Math.round(rect.width),height:Math.round(rect.height)},computedStyles:{fontFamily:computed.fontFamily,fontSize:computed.fontSize,fontWeight:computed.fontWeight,lineHeight:computed.lineHeight,letterSpacing:computed.letterSpacing,textAlign:computed.textAlign,color:computed.color,backgroundColor:computed.backgroundColor,width:computed.width,height:computed.height,maxWidth:computed.maxWidth,minHeight:computed.minHeight,marginTop:computed.marginTop,marginRight:computed.marginRight,marginBottom:computed.marginBottom,marginLeft:computed.marginLeft,paddingTop:computed.paddingTop,paddingRight:computed.paddingRight,paddingBottom:computed.paddingBottom,borderTopWidth:computed.borderTopWidth,borderStyle:computed.borderStyle,borderColor:computed.borderColor,borderRadius:computed.borderRadius,opacity:computed.opacity,boxShadow:computed.boxShadow,objectFit:computed.objectFit},isImage:node.tagName==='IMG',src:node.tagName==='IMG'?node.getAttribute('src')||'':'',alt:node.tagName==='IMG'?node.getAttribute('alt')||'':'',href:node.tagName==='A'?node.getAttribute('href')||'':''}}
var editorStyleKeys=['fontFamily','fontSize','fontWeight','lineHeight','letterSpacing','textAlign','color','backgroundColor','width','height','maxWidth','minHeight','marginTop','marginRight','marginBottom','marginLeft','paddingTop','paddingRight','paddingBottom','paddingLeft','borderWidth','borderStyle','borderColor','borderRadius','opacity','boxShadow','objectFit'],appliedLayoutNodes=[],layoutApplyQueued=false;
function layoutFingerprintMatches(node,fingerprint){return node&&fingerprint&&node.tagName.toLowerCase()===fingerprint.tagName&&String(node.id||'')===String(fingerprint.id||'')&&(!fingerprint.classNames||String(node.className&&node.className.baseVal||node.className||'')===fingerprint.classNames)}
function uniqueLayoutNode(selector){var matches=document.querySelectorAll(selector);return matches.length===1?matches[0]:null}
function clearAppliedLayoutOrders(){appliedLayoutNodes.forEach(function(node){try{if(node)node.style.order=''}catch(_){}});appliedLayoutNodes=[]}
function applyLayoutRecords(records){var groups={};(records||[]).forEach(function(layout){if(!layout||layout.version!==1||layout.mode!=='same-parent-order'||typeof layout.elementSelector!=='string'||typeof layout.parentSelector!=='string'||!Number.isInteger(layout.order)||!layout.elementSelector.startsWith(layout.parentSelector+'>'))return;(groups[layout.parentSelector]||(groups[layout.parentSelector]=[])).push(layout)});Object.keys(groups).forEach(function(parentSelector){try{var parent=uniqueLayoutNode(parentSelector),group=groups[parentSelector],orders=new Set();if(!parent||!supportedLayoutContainer(parent)||group.length!==parent.children.length)return;for(var i=0;i<group.length;i++){var layout=group[i];if(orders.has(layout.order)){return}orders.add(layout.order);var node=uniqueLayoutNode(layout.elementSelector);if(!node||node.parentElement!==parent||!layoutFingerprintMatches(node,layout.elementFingerprint)||!layoutFingerprintMatches(parent,layout.parentFingerprint))return}group.forEach(function(layout){var node=uniqueLayoutNode(layout.elementSelector);node.style.order=String(layout.order);appliedLayoutNodes.push(node)})}catch(_){}})}
function reapplyLayoutState(){clearAppliedLayoutOrders();var layouts=[];Object.keys(editorState||{}).forEach(function(path){var value=editorState[path];if(value&&value.layout)layouts.push(value.layout)});applyLayoutRecords(layouts)}
function scheduleLayoutState(){if(layoutApplyQueued)return;layoutApplyQueued=true;requestAnimationFrame(function(){layoutApplyQueued=false;reapplyLayoutState()})}
function applyEditorState(state){editorState=state&&typeof state==='object'?state:{};clearAppliedLayoutOrders();var layouts=[];Object.keys(editorState).forEach(function(path){try{var node=document.querySelector(path);if(!node)return;var value=editorState[path]||{},styles=value.styles||{};editorStyleKeys.forEach(function(key){if(!Object.prototype.hasOwnProperty.call(styles,key))node.style[key]=''});Object.keys(styles).forEach(function(key){if(editorStyleKeys.indexOf(key)!==-1)node.style[key]=String(styles[key]).slice(0,200)});if(value.layout)layouts.push(value.layout);if(typeof value.content==='string'&&/^(h[1-6]|p|span|button|a|li)$/.test(node.tagName.toLowerCase()))node.textContent=value.content.slice(0,5000);if(node.tagName==='IMG'&&value.image){if(typeof value.image.src==='string')node.setAttribute('src',value.image.src.slice(0,2000));if(typeof value.image.alt==='string')node.setAttribute('alt',value.image.alt.slice(0,500))}}catch(_){}});applyLayoutRecords(layouts)}
document.addEventListener('mousemove',function(event){if(!selectionMode)return;var target=event.target.closest('*');if(!target||target===document.body||target===document.documentElement){if(hoveredElement)hoveredElement.removeAttribute('data-devpilot-hovered');hoveredElement=null;return}if(hoveredElement===target)return;if(hoveredElement)hoveredElement.removeAttribute('data-devpilot-hovered');hoveredElement=target;target.setAttribute('data-devpilot-hovered','true');send('ELEMENT_HOVERED',{element:describe(target)})},true);
document.addEventListener('click',function(event){
 var anchor=event.target.closest&&event.target.closest('a[href]');
 if(anchor&&!anchor.hasAttribute('data-devpilot-router-link')&&!event.defaultPrevented&&!event.metaKey&&!event.ctrlKey&&!event.shiftKey&&!event.altKey){
  var href=(anchor.getAttribute('href')||'').trim();
  if(href.charAt(0)==='#'){
   // A srcdoc iframe resolves fragments against its parent URL and can unload the preview.
   event.preventDefault();
   if(!selectionMode){
    var fragment=href.slice(1);
    try{fragment=decodeURIComponent(fragment)}catch(_){}
    var destination=fragment&&document.getElementById(fragment);
    if(destination)destination.scrollIntoView();
    else if(!fragment)window.scrollTo(0,0);
    return;
   }
  }else if(href&&!/^[a-z][a-z0-9+.-]*:/i.test(href)&&href.indexOf('//')!==0){
   try{var base='https://devpilot.invalid'+currentRoute.pathname+currentRoute.search;var targetUrl=new URL(href,base);if(targetUrl.origin==='https://devpilot.invalid'){var nextRoute={pathname:targetUrl.pathname,search:targetUrl.search,hash:targetUrl.hash};event.preventDefault();window.dispatchEvent(new CustomEvent('devpilot:route-navigate',{detail:nextRoute}));return}}catch(_){}
  }
 }
 if(!selectionMode)return;
 var target=event.target.closest('*');
 if(!target||target===document.body||target===document.documentElement){if(selectedElement)selectedElement.removeAttribute('data-devpilot-selected');selectedElement=null;send('ELEMENT_SELECTION_CLEARED');return}
 if(anchor&&!anchor.hasAttribute('data-devpilot-router-link')&&(anchor.getAttribute('href')||'').charAt(0)!=='#')event.preventDefault();
 if(selectedElement)selectedElement.removeAttribute('data-devpilot-selected');selectedElement=target;target.setAttribute('data-devpilot-selected','true');send('ELEMENT_SELECTED',{element:describe(target)})
},true);
function waitFor(promise,ms,label){return new Promise(function(resolve,reject){var timer=setTimeout(function(){reject(new Error(label+' timed out after '+ms+' ms'))},ms);promise.then(function(value){clearTimeout(timer);resolve(value)},function(error){clearTimeout(timer);reject(error)})})}
 window.addEventListener('message',function(event){if(!isParentMessage(event)||event.data.type!=='render')return;currentRoute=normalizeRoute(event.data.initialRoute)||{pathname:'/',search:'',hash:''};window.__DEVPILOT_INITIAL_ROUTE__=currentRoute.pathname+currentRoute.search+currentRoute.hash});
window.addEventListener('message',async function(event){if(event.source!==parent||!event.data||event.data.channel!==channel)return;if(event.data.type==='INIT_RUNTIME_CHANNEL'&&event.ports&&event.ports[0]){communicationPort=event.ports[0];communicationPort.start();return}if(event.data.type==='selection-mode'){selectionMode=Boolean(event.data.enabled);return}if(event.data.type==='APPLY_EDITOR_STATE'){applyEditorState(event.data.editorState);return}if(event.data.type==='render')try{assets=event.data.assets&&typeof event.data.assets==='object'?event.data.assets:{};selectionMode=Boolean(event.data.selectionMode);document.title=String(event.data.title||'Generated Preview').slice(0,120);var style=document.createElement('style');style.textContent=String(event.data.css||'');document.head.appendChild(style);if(!style.sheet)throw new Error('Generated CSS could not be applied by the iframe.');send('stage',{stage:'generated-css-loaded'});setStage('iframe-dependency-modulepreload');var dependencies=event.data.dependencies||[];var urls=Array.from(new Set(Object.entries(event.data.imports||{}).map(function(entry){return entry[1]})));var links=urls.map(function(url){var link=document.createElement('link');link.rel='modulepreload';link.crossOrigin='anonymous';link.href=url;document.head.appendChild(link);var dependency=dependencies.find(function(item){return item.url===url});return {url:url,packageName:dependency&&dependency.packageName||'unknown package',specifier:dependency&&dependency.specifier||'',link:link}});await waitFor(Promise.all(links.map(function(item){return new Promise(function(resolve,reject){item.link.onload=function(){send('stage',{stage:'dependency-module-loaded',packageName:item.packageName,specifier:item.specifier,url:item.url});resolve()};item.link.onerror=function(){reject(new Error('Iframe could not load '+item.packageName+' ('+item.specifier+') from '+item.url))}})})),15000,'Iframe dependency loading');setStage('generated-main-module-loading');var root=document.getElementById(${JSON.stringify(safeRootId)});if(!root)throw new Error('Generated React mount element #${safeRootId} was not found.');var mounted=new Promise(function(resolve){var observer=new MutationObserver(function(){rewriteAssets();if(root.childNodes.length){observer.disconnect();resolve()}});observer.observe(root,{subtree:true,childList:true});if(root.childNodes.length){observer.disconnect();resolve()}});var blobUrl=URL.createObjectURL(new Blob([String(event.data.js||'')],{type:'text/javascript'}));var moduleScript=document.createElement('script');moduleScript.type='module';moduleScript.src=blobUrl;moduleScript.onload=function(){URL.revokeObjectURL(blobUrl);send('stage',{stage:'generated-main-module-loaded'});setStage('react-mount-started');waitFor(mounted,10000,'React mount').then(function(){rewriteAssets();applyEditorState(event.data.design);runtimeReady=true;setStage('react-mount-completed');setStage('runtime-ready');send('DEV_PILOT_PREVIEW_READY',{stage:'runtime-ready'})}).catch(function(error){fail(error.message,{errorType:'react-mount-timeout'})})};moduleScript.onerror=function(){URL.revokeObjectURL(blobUrl);fail('Generated main module failed to load or evaluate',{errorType:'module-script',url:blobUrl})};document.head.appendChild(moduleScript)}catch(error){fail(error&&error.message||error,{errorType:'dependency-or-runtime',stage:stage})}});
send('stage',{stage:'iframe-booted'});
})();</script></body></html>`
}
