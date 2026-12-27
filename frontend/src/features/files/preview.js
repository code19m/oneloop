// @ts-check

/**
 * File previews, which attachments and Knowledge share: the file view, a
 * dialog that fills the window, and images and PDFs shown inside a page. Text
 * formats show through file-views.js.
 */

import { placeNear, trapFocus } from '../../app/layers.js';
import { displayText, escapeHtml } from '../../app/markup.js';
import { UIMotion } from '../../app/motion.js';
import { setTrustedHTML } from '../../app/trusted-types.js';
import { htmlView, markdownView, textView } from './file-views.js';

// The app's files, as this module's address names them: `/v/<version>/` in a
// release, so PDF.js comes from the same version.
const assetBase=new URL('../../../',import.meta.url);
const PREVIEW_CACHE_BYTES=64*1024*1024;
/** The element `selector` finds in `root`. @param {ParentNode} root @param {string} selector */
const find=(root,selector)=>/** @type {HTMLElement} */ (root.querySelector(selector));

const textExtensions=new Set('txt log md markdown mdx json jsonc jsonl ndjson csv tsv yaml yml toml xml ini cfg conf config properties sql graphql gql js mjs cjs jsx ts mts cts tsx py pyi rs go java c h cc cpp cxx hpp cs php rb swift kt kts scala dart lua pl pm r sh bash zsh fish ps1 bat cmd css scss sass less svelte vue astro diff patch gitignore gitattributes editorconfig env dockerfile makefile cmake tex rst adoc svg'.split(' '));
const textNames=new Set(['.dockerignore', '.editorconfig', '.env', '.gitattributes', '.gitignore', '.npmrc', '.nvmrc', 'authors', 'changelog', 'containerfile', 'dockerfile', 'gemfile', 'gnumakefile', 'justfile', 'licence', 'license', 'makefile', 'notice', 'procfile', 'rakefile', 'readme']);
const escape=value=>escapeHtml(displayText(value));
/** A byte count as people read it, such as 1.5 MiB. */
export const byteSize=n=>n>=1073741824?(n/1073741824).toFixed(n%1073741824?1:0)+' GiB':n>=1048576?(n/1048576).toFixed(1)+' MiB':n>=1024?Math.round(n/1024)+' KiB':n+' B';
/** A file's extension, in lowercase. */
export const fileExtension=file=>file.name.split('.').pop().toLowerCase();
/** Whether the file view can show `file`; the server says so for files it lists. */
export const canPreview=file=>Object.hasOwn(file,'previewKind')?!!file.previewKind:['png','jpg','jpeg','webp','gif','avif','pdf','html','htm'].includes(fileExtension(file))||textExtensions.has(fileExtension(file))||textNames.has(file.name.toLowerCase());
const icon=paths=>`<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;
/** The icons of files and their actions. */
export const fileIcons={plus:icon('<path d="M12 5v14M5 12h14"/>'),grip:icon('<path d="M9 5h.01M15 5h.01M9 12h.01M15 12h.01M9 19h.01M15 19h.01" stroke-width="3"/>'),close:icon('<path d="m6 6 12 12M6 18 18 6"/>'),info:icon('<circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7h.01"/>'),left:icon('<path d="m14 6-6 6 6 6"/>'),right:icon('<path d="m10 6 6 6-6 6"/>'),clock:icon('<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>'),document:icon('<path d="M14 2H5v20h14V7L14 2Z"/><path d="M14 2v6h5M8 12h8M8 16h6"/>'),preview:icon('<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/>'),download:icon('<path d="M12 3v12m-5-5 5 5 5-5M4 16v5h16v-5"/>'),upload:icon('<path d="M12 16V4M7 8.6 12 4l5 4.6M4 16v4.5h16V16"/>'),newTab:icon('<path d="M14 4h6v6M20 4l-9 9M10 5H6a2 2 0 0 0-2 2v11a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2v-4"/>'),remove:icon('<path d="M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7m4-7v7"/>')};

/** Recently shown files, by id, so going back to one shows it at once. */
const sources=new Map();
function cachedSource(id) {
  const source=sources.get(id);
  if(source){sources.delete(id);sources.set(id,source);}
  return source;
}
function cacheSource(id,source) {
  sources.delete(id);sources.set(id,source);
  // Count both the ArrayBuffer and Blob, even where the browser shares bytes.
  let bytes=[...sources.values()].reduce((total,item)=>total+item.buffer.byteLength+item.blob.size,0);
  for(const [key,item] of sources){
    if(bytes<=PREVIEW_CACHE_BYTES)break;
    if(key===preview?.file.id)continue;
    bytes-=item.buffer.byteLength+item.blob.size;sources.delete(key);
  }
}

/**
 * The file view's preview, while it shows: what opened it, its layer and the
 * file it shows. The view's renderers take it as their owner.
 * @type {any}
 */
let preview=null;
/** The file view's preview owns `preview`; an inline preview lives while its host does. */
const previewActive=(owner,host)=>!!owner&&!owner.disposed&&(owner.inline?host.isConnected:preview===owner);
function bindWheelZoom(surface,owner,zoom){
  surface.setAttribute('aria-description','Hold Ctrl or Command and scroll to zoom.');
  const wheel=event=>{
    if(!previewActive(owner,surface)||!surface.isConnected||surface.closest('[inert]')||!(event.ctrlKey||event.metaKey)||!Number.isFinite(event.deltaY)||event.deltaY===0)return;
    event.preventDefault();event.stopPropagation();
    const pixels=event.deltaY*(event.deltaMode===1?16:event.deltaMode===2?surface.clientHeight||800:1);
    zoom(-Math.max(-100,Math.min(100,pixels))*.0025,event);
  };
  surface.addEventListener('wheel',wheel,{passive:false});owner.zoomWheelOff=()=>surface.removeEventListener('wheel',wheel);
}
function mountRetentionHelp(layer,owner){
  const button=layer.querySelector('.retention-help button'),tip=layer.querySelector('#retention-help-text');if(!button||!tip)return;
  // Keep the hint outside the scrolling/clipped details drawer.
  tip.className='retention-tooltip';tip.hidden=true;layer.append(tip);
  let pinned=false,leaveTimer;
  const hide=()=>{clearTimeout(leaveTimer);pinned=false;tip.hidden=true;button.setAttribute('aria-expanded','false');};
  const position=()=>{
    if(tip.hidden)return;const r=button.getBoundingClientRect(),panel=layer.querySelector('.file-info'),bounds=panel.getBoundingClientRect();
    if(panel.hidden||panel.inert||r.bottom<=bounds.top||r.top>=bounds.bottom){hide();return;}
    const {left,top}=placeNear(r,tip,{align:'end',gap:8});tip.style.left=left+'px';tip.style.top=top+'px';
  };
  const show=()=>{clearTimeout(leaveTimer);const wasHidden=tip.hidden;tip.hidden=false;button.setAttribute('aria-expanded','true');position();if(wasHidden&&!tip.hidden)UIMotion.fade(tip);};
  const leave=()=>{if(!pinned)leaveTimer=setTimeout(hide,100);};
  const focus=()=>{if(button.matches(':focus-visible'))show();};
  const outside=event=>{if(!button.contains(event.target)&&!tip.contains(event.target))hide();};
  button.onpointerenter=event=>{if(event.pointerType!=='touch')show();};button.onpointerleave=leave;button.onfocus=focus;button.onblur=leave;
  button.onclick=()=>{pinned=!pinned;if(pinned)show();else hide();};tip.onpointerenter=()=>clearTimeout(leaveTimer);tip.onpointerleave=leave;
  document.addEventListener('pointerdown',outside);document.addEventListener('scroll',position,true);window.addEventListener('resize',position);
  owner.hideRetentionHelp=()=>{if(tip.hidden)return false;hide();return true;};
  owner.retentionHelpOff=()=>{hide();tip.remove();document.removeEventListener('pointerdown',outside);document.removeEventListener('scroll',position,true);window.removeEventListener('resize',position);};
}
function disposePreview(owner){if(!owner)return;owner.disposed=true;owner.sourceController?.abort();clearTimeout(owner.sourceTimeout);owner.retentionHelpOff?.();owner.zoomWheelOff?.();clearTimeout(owner.pdfWheelTimer);clearTimeout(owner.pdfTimeout);clearTimeout(owner.pdfResizeTimer);owner.pdfResize?.disconnect();owner.imageResize?.disconnect();owner.detailsOff?.();owner.pdfRender?.cancel();owner.pdfLoading?.destroy()?.catch?.(()=>{});}
/**
 * The control that opened the file view. A live update can draw it again while
 * the view shows; then its copy runs the same action and has the same name. A
 * newer version of the file has another ID.
 * @param {any} el
 */
const opener=el=>{
  if(!el||el.isConnected)return el;
  const like=(/** @type {string[]} */ ...names)=>[...document.querySelectorAll(`${el.tagName}[data-action]`)].find(other=>names.every(name=>other.getAttribute(name)===el.getAttribute(name)));
  return like('data-action','data-args','aria-label')??like('data-action','aria-label');
};
/** Close the file view, and give focus back to where it was. */
export function closePreview(){
  if(!preview)return;
  const {layer,focus}=preview;
  disposePreview(preview);preview=null;
  UIMotion.remove(layer);document.getElementById('app').inert=false;
  (opener(focus)??document.querySelector('.topbar h1'))?.focus({preventScroll:true});
}
/** The reader closes the file view, and goes on in the page that opened it. */
const leave=()=>{const {closed}=preview;closePreview();closed();};
/** Escape hides the hint that shows, and otherwise closes the file view. */
const stepBack=()=>{if(!preview.hideRetentionHelp?.())leave();};
/** What stands in place of a file that can't be shown. */
const unavailable=(host,text)=>setTrustedHTML(host,`<div class="preview-unavailable">${text}</div>`);

/** The file view: one bar, and under it the file and its details. */
const viewHtml=({file,address,place,details})=>`<section class="file-dialog" role="dialog" aria-modal="true" aria-labelledby="file-preview-title">
  <header>
    <span class="file-preview-symbol" aria-hidden="true">${fileIcons.document}</span>
    <div class="file-preview-heading"><h2 id="file-preview-title" dir="auto" data-tip="${escape(file.name)}" data-tip-overflow>${escape(file.name)}</h2><span data-file-meta>${metaHtml(place,fileExtension(file).toUpperCase(),byteSize(file.size))}</span></div>
    <div class="file-toolbar"><div class="file-tools"></div></div>
    <div class="file-navigation" role="group" aria-label="Attachment navigation"><button class="btn icon" aria-label="Previous file" title="Previous file" data-file-prev>${fileIcons.left}</button><span class="preview-position" data-file-position></span><button class="btn icon" aria-label="Next file" title="Next file" data-file-next>${fileIcons.right}</button></div>
    <a class="btn quiet" href="${escape(address)}" target="_blank" rel="noopener" aria-label="Open in new tab" data-tip="Open in new tab" data-tip-overflow data-file-tab>${fileIcons.newTab}<span>Open in new tab</span></a>
    <button class="btn quiet file-details-toggle" aria-label="File details" aria-expanded="false" aria-controls="file-preview-details" data-tip="Details" data-tip-overflow data-file-details>${fileIcons.info}<span>Details</span></button>
    <a class="btn primary" href="${escape(file.downloadUrl||file.url||'#')}" download="${escape(file.name)}" aria-label="Download ${escape(file.name)}" data-tip="Download" data-tip-overflow data-file-download>${fileIcons.download}<span>Download</span></a>
    <button class="btn icon" aria-label="Close file preview" title="Close preview (Esc)" data-file-close>${fileIcons.close}</button>
  </header>
  <div class="file-preview-body">
    <div class="file-preview-content"></div>
    <aside class="file-info" id="file-preview-details" hidden><div class="file-info-tools"></div><h3>File details</h3><dl>${details}</dl>${file.checksum?`<div class="file-integrity"><button type="button" class="file-integrity-toggle" aria-expanded="false" aria-controls="file-checksum-value"><svg width="12" height="12" viewBox="0 0 12 12" fill="currentColor" aria-hidden="true"><path d="m4 2 5 4-5 4z"/></svg>File checksum</button><div class="file-integrity-content" id="file-checksum-value" aria-hidden="true" inert><div><div class="file-checksum">${escape(file.checksum)}</div></div></div></div>`:''}</aside>
  </div>
  <p class="sr-only" role="status" data-file-status></p>
</section>`;
const metaHtml=(...parts)=>parts.map(escape).join(' <span aria-hidden="true">·</span> ');

/**
 * Show `file` in the file view, or switch the view that shows to it. `address`
 * opens the view with this file again, and `place` names where the file is,
 * such as its task. Previous and Next step through `files`, and `open(id)`
 * shows one of them; `details` is the list the Details panel shows, and
 * `notify` says why a link in the file didn't open. The view goes once
 * `stays` says that the page that opened it is gone, or that the person may no
 * longer see the file; `closed` runs when they close it themselves. `key`
 * names what opened the view, such as the file's task.
 * @param {{file:any,address:string,place:string,files:any[],details:string,stays:()=>boolean,session:()=>any,open:(id:string)=>void,closed:()=>void,notify:(text:string)=>void,download?:(event:Event)=>unknown,key?:string|null}} request
 */
export function previewFile(request){
  const {file}=request,previous=preview;
  const phone=matchMedia('(max-width:600px)');
  // On a phone the details cover the file, so the next file shows without them.
  const detailsOpen=!!previous?.detailsOpen&&!phone.matches;
  /** @type {HTMLElement} */
  let layer=document.createElement('div');layer.className='file-overlay';setTrustedHTML(layer,viewHtml(request));
  disposePreview(previous);
  if(previous){
    // Keep the dialog and its layout mounted; only the shown file changes.
    for(const part of ['header','.file-preview-content','.file-info'])find(previous.layer,part).replaceWith(find(layer,part));
    layer=previous.layer;
  }else{document.body.append(layer);UIMotion.enter(find(layer,'.file-dialog'));}
  /** @type {any} */
  const owner=preview={...request,layer,scale:1,focus:previous?previous.focus:document.activeElement===document.body?null:document.activeElement};file.lastAccessAt=Date.now();
  find(document,'#app').inert=true;
  const closeButton=find(layer,'[data-file-close]');closeButton.onclick=leave;closeButton.focus();
  if(request.download)find(layer,'[data-file-download]').onclick=request.download;
  mountNavigation(layer,request);
  // Someone who can't see the view hears which file took the last one's place.
  if(previous)announce(displayText(file.name)+positionText(request));
  const checksumToggle=find(layer,'.file-integrity-toggle');
  if(checksumToggle)checksumToggle.onclick=()=>{const open=checksumToggle.getAttribute('aria-expanded')!=='true',content=find(layer,'.file-integrity-content');checksumToggle.setAttribute('aria-expanded',String(open));content.setAttribute('aria-hidden',String(!open));content.inert=!open;checksumToggle.closest('.file-integrity').classList.toggle('is-expanded',open);};
  const host=find(layer,'.file-preview-content'),ext=fileExtension(file),kind=!canPreview(file)?null:file.previewKind||(['png','jpg','jpeg','webp','gif','avif'].includes(ext)?'image':ext==='pdf'?'pdf':['html','htm'].includes(ext)?'html':['md','markdown'].includes(ext)?'markdown':'text');
  if(previous&&ext!=='pdf')UIMotion.animate(host,[{opacity:0},{opacity:1}]);host.dataset.format=ext;host.setAttribute('role','region');host.setAttribute('aria-label','File preview');
  // A picture or PDF is read with its tools, so these stay in reach.
  owner.keepsTools=['image','pdf'].includes(kind);find(layer,'.file-dialog').classList.toggle('keeps-tools',owner.keepsTools);
  mountRetentionHelp(layer,owner);mountDetails(layer,owner,kind,phone,detailsOpen);
  if(!file.url){unavailable(host,'File bytes are unavailable. Try downloading the file again.');return;}
  if(!kind)unavailable(host,'Preview is not available for this format. Download the original file.');
  else if(kind==='image')renderImage(host,file,preview,find(layer,'.file-tools'));
  else if(kind==='html')renderHTML(host,file);
  else if(kind==='pdf')renderPDF(host,file);
  else renderText(host,file,ext);
}
/** Say `text` to a screen reader while the file view shows. @param {string} text */
const announce=text=>{find(preview.layer,'[data-file-status]').textContent=text;};
/** The files that can be shown, and where the shown one is among them: nowhere, for a file that only downloads. */
const steps=({file,files})=>{const shown=files.filter(canPreview),index=shown.findIndex(item=>item.id===file.id);return {shown,index,several:index>=0&&shown.length>1};};
const positionText=request=>{const {shown,index,several}=steps(request);return several?`, file ${index+1} of ${shown.length}`:'';};
/** Previous and Next, and where the file stands among those that can be shown. */
function mountNavigation(layer,request){
  const {shown,index,several}=steps(request);
  setTrustedHTML(find(layer,'[data-file-position]'),`<span class="file-position-word">File </span>${index+1} of ${shown.length}`);
  find(layer,'.file-navigation').hidden=!several;
  for(const [selector,target] of /** @type {[string,any][]} */ ([['[data-file-prev]',shown[index-1]],['[data-file-next]',shown[index+1]]])){
    const button=/** @type {HTMLButtonElement} */ (find(layer,selector));
    button.disabled=!target;
    button.onclick=()=>{request.open(target.id);focusStep(selector);};
  }
}
/** Focus the step `selector` of the file that shows now. The last file has no next one, so there the way back takes the focus. @param {string} selector */
const focusStep=selector=>[selector,'.file-navigation button','[data-file-close]'].map(name=>find(preview.layer,`${name}:not(:disabled)`)).find(control=>control)?.focus({preventScroll:true});
/** Step through `files` from now on, as the shown file's list changed, which can also change the file's `address`. @param {any[]} files @param {string} address */
export function followFiles(files,address){
  const focused=document.activeElement;
  preview.files=files;mountNavigation(preview.layer,preview);find(preview.layer,'[data-file-tab]').setAttribute('href',address);
  if(focused?.matches('.file-navigation :disabled'))focusStep('.file-navigation button');
}
/**
 * The Details panel. Where the bar is too narrow for a file's tools and its
 * name, the panel also holds the tools that the file can be read without. On a
 * phone it covers the file, until one of them is used.
 */
function mountDetails(layer,owner,kind,phone,open){
  const button=find(layer,'[data-file-details]'),panel=find(layer,'.file-info'),body=find(layer,'.file-preview-body'),host=find(layer,'.file-preview-content'),toolbar=find(layer,'.file-toolbar'),navigation=find(layer,'.file-navigation'),newTab=find(layer,'[data-file-tab]'),tools=find(layer,'.file-info-tools');
  const narrow=matchMedia('(max-width:800px),(pointer:coarse) and (max-width:900px)');
  const cover=()=>{const covered=phone.matches&&owner.detailsOpen;host.inert=covered;if(covered)host.setAttribute('aria-hidden','true');else host.removeAttribute('aria-hidden');};
  const setOpen=(/** @type {boolean} */ value)=>{owner.detailsOpen=value;button.setAttribute('aria-expanded',String(value));body.classList.toggle('has-details',value);cover();};
  const arrange=()=>{
    const moved=narrow.matches&&!owner.keepsTools,focused=/** @type {HTMLElement} */ (document.activeElement);
    if(moved)tools.prepend(toolbar);else find(layer,'.file-preview-heading').after(toolbar);
    // The way to other files and to a new tab stays at one place in the bar,
    // whatever file shows. A phone has no room for it there: it goes to the
    // panel, though the step stays beside the tools of a picture.
    if(phone.matches)tools.append(navigation,newTab);else button.before(navigation,newTab);
    if(phone.matches&&kind==='image')toolbar.prepend(navigation);
    // A control that moved lost the focus. One that is now in the closed panel leaves it to the button that opens this.
    if([toolbar,navigation,newTab].some(moving=>moving.contains(focused)))(panel.contains(focused)&&!owner.detailsOpen?button:focused).focus({preventScroll:true});
    cover();
  };
  panel.hidden=!open;setOpen(open);arrange();
  owner.showDetails=(/** @type {boolean} */ value)=>{owner.hideRetentionHelp?.();UIMotion.visibility(panel,value);setOpen(value);};
  button.onclick=()=>owner.showDetails(!owner.detailsOpen);
  toolbar.addEventListener('click',event=>{if(phone.matches&&panel.contains(toolbar)&&/** @type {Element} */ (event.target).closest('.file-tools button')){owner.showDetails(false);button.focus({preventScroll:true});}});
  for(const size of [narrow,phone])size.addEventListener('change',arrange);
  owner.detailsOff=()=>{for(const size of [narrow,phone])size.removeEventListener('change',arrange);};
}
/**
 * A newer file took the place of the one that shows. The old one stays, so
 * nobody loses their place in it, and `show` opens the new one. Its details
 * and download go, and the tools that it can be read without. Someone in its
 * source keeps the way back to the preview.
 * @param {()=>void} show
 */
export function offerNewVersion(show){
  const {layer,place}=preview,panel=find(layer,'.file-info'),toolbar=find(layer,'.file-toolbar'),focused=document.activeElement;
  let button=/** @type {HTMLButtonElement|null} */ (find(layer,'[data-file-new-version]'));
  if(!button){
    button=document.createElement('button');button.type='button';button.className='btn primary';button.textContent='Show new version';button.setAttribute('data-file-new-version','');
    if(preview.detailsOpen)preview.showDetails(false);
    preview.outdated=true;preview.detailsOff();find(layer,'[data-file-details]').remove();find(layer,'[data-file-download]').replaceWith(button);
    find(layer,'.file-navigation').remove();find(layer,'[data-file-tab]').remove();
    if(preview.keepsTools||find(layer,'.html-source:not([hidden])')){
      find(layer,'[data-html-restart]')?.remove();find(layer,'.file-preview-heading').after(toolbar);find(layer,'.file-dialog').classList.add('keeps-tools');
    }else toolbar.remove();
    setTrustedHTML(find(layer,'[data-file-meta]'),metaHtml('Old version',place));announce('Old version');
    // A tool that moved lost the focus.
    const keeper=focused?.isConnected&&!panel.contains(focused)?/** @type {HTMLElement} */(focused):button;
    if(document.activeElement!==keeper)keeper.focus({preventScroll:true});
  }
  button.onclick=show;
}
function renderImage(host,file,owner,tools){
  setTrustedHTML(host,`<div class="image-controls"><div class="preview-control-group"><button class="btn quiet" data-image-fit>Fit</button><span class="preview-position" data-image-zoom>100%</span><button class="btn icon" aria-label="Zoom out" data-image-out>−</button><button class="btn icon" aria-label="Zoom in" data-image-in>+</button></div></div><div class="image-stage" tabindex="0" role="region" aria-label="Image"><div class="preview-unavailable" data-image-loading role="status">Loading image…</div><div class="image-canvas" hidden><img alt="${escape(file.name)}" src="${escape(file.url)}"></div></div>`);
  const controls=host.querySelector('.image-controls');tools?.append(controls);
  const stage=host.querySelector('.image-stage'),image=host.querySelector('img');
  const layoutImage=()=>{if(!previewActive(owner,host)||!image.naturalWidth)return;const fit=Math.min(1,Math.max(1,stage.clientWidth-48)/image.naturalWidth,Math.max(1,stage.clientHeight-48)/image.naturalHeight);image.style.width=Math.round(image.naturalWidth*fit*owner.scale)+'px';image.style.height=Math.round(image.naturalHeight*fit*owner.scale)+'px';stage.classList.toggle('is-zoomed',owner.scale>1);controls.querySelector('[data-image-zoom]').textContent=(fit*owner.scale<.01?'<1':Math.round(fit*owner.scale*100))+'%';};
  const zoom=(amount,event)=>{if(controls.querySelector('[data-image-in]').disabled&&controls.querySelector('[data-image-out]').disabled)return;const before=image.getBoundingClientRect(),anchor=event&&before.width&&before.height?{x:Math.max(0,Math.min(1,(event.clientX-before.left)/before.width)),y:Math.max(0,Math.min(1,(event.clientY-before.top)/before.height))}:null;owner.scale=Math.max(.5,Math.min(4,owner.scale+amount));layoutImage();if(anchor){const after=image.getBoundingClientRect();stage.scrollLeft+=after.left+after.width*anchor.x-event.clientX;stage.scrollTop+=after.top+after.height*anchor.y-event.clientY;}controls.querySelector('[data-image-out]').disabled=owner.scale===.5;controls.querySelector('[data-image-in]').disabled=owner.scale===4;};
  controls.querySelector('[data-image-out]').onclick=()=>zoom(-.25);controls.querySelector('[data-image-in]').onclick=()=>zoom(.25);bindWheelZoom(stage,owner,zoom);
  controls.querySelector('[data-image-fit]').onclick=()=>{owner.scale=1;zoom(0);stage.scrollLeft=0;stage.scrollTop=0;};
  image.onload=()=>{if(!previewActive(owner,host))return;host.querySelector('[data-image-loading]')?.remove();host.querySelector('.image-canvas').hidden=false;layoutImage();UIMotion.fade(image);};image.onerror=()=>{if(!previewActive(owner,host))return;setTrustedHTML(stage,'<div class="preview-unavailable">This image could not be displayed. Try downloading the original.</div>');controls.querySelectorAll('[data-image-fit],[data-image-in],[data-image-out]').forEach(button=>button.disabled=true);};if(image.complete&&image.naturalWidth)image.onload();
  if(window.ResizeObserver){owner.imageResize=new ResizeObserver(layoutImage);owner.imageResize.observe(stage);}
  let drag;stage.onpointerdown=e=>{if(e.button!==0)return;drag={x:e.clientX,y:e.clientY,left:stage.scrollLeft,top:stage.scrollTop};stage.setPointerCapture(e.pointerId);};stage.onpointermove=e=>{if(drag){stage.scrollLeft=drag.left+drag.x-e.clientX;stage.scrollTop=drag.top+drag.y-e.clientY;}};stage.onpointerup=()=>drag=null;stage.onpointercancel=()=>drag=null;
}
async function sourceFor(file,url,owner=preview,host=null){
  const current=cachedSource(file.id);if(current)return current;if(!url)return null;
  const session=owner.session()?.id,controller=new AbortController();
  owner.sourceController=controller;owner.sourceTimeout=setTimeout(()=>controller.abort(),30000);
  try{
    // Name the person the page shows, as API requests do.
    const person=owner.session()?.userId;
    const response=await fetch(url,{credentials:'same-origin',cache:'no-store',redirect:'error',signal:controller.signal,headers:person?{'X-Oneloop-User':person}:{}});
    if(!response.ok)throw new Error('Preview unavailable.');
    const buffer=await response.arrayBuffer();
    if(controller.signal.aborted||!previewActive(owner,host)||owner.session()?.id!==session)throw new DOMException('Preview closed','AbortError');
    const source={blob:new Blob([buffer]),buffer};cacheSource(file.id,source);return source;
  }finally{clearTimeout(owner.sourceTimeout);}
}
function renderText(host,file,ext){
  const current=cachedSource(file.id);if(current){showText(host,file,ext,current);return;}
  setTrustedHTML(host,'<p class="access-note" role="status">Loading preview…</p>');
  sourceFor(file,file.sourceUrl).then(source=>{if(!source||preview?.file.id!==file.id)return;showText(host,file,ext,source);}).catch(()=>{if(preview?.file.id===file.id)unavailable(host,'Preview unavailable. Download the original file.');});
}
function showText(host,file,ext,source){
  host.replaceChildren();const text=new TextDecoder().decode(source.buffer.slice(0,200000));if(['md','markdown'].includes(ext)){markdownView(host,file,text,file.size>200000,file.markdownContext);return;}textView(host,file,text,file.size>200000);
}
function renderHTML(host,file){
  const owner=preview,close=find(owner.layer,'[data-file-close]');
  htmlView(host,file,{
    readSource:async fresh=>{
      // A reload can bring a newer version of a file in Knowledge.
      if(fresh)sources.delete(file.id);
      return new TextDecoder().decode((await sourceFor(file,file.sourceUrl,owner,host)).buffer);
    },
    // The page takes the keys, as in a tab of its own: Space scrolls it, and doesn't press Close.
    takesFocus:()=>[close,document.body].includes(/** @type {HTMLElement} */ (document.activeElement)),
    onEscape:()=>{if(preview===owner&&!owner.layer.inert)stepBack();},
    notify:owner.notify,
  });
}

async function renderPDF(host,file,owner=preview,tools=host.closest('.file-dialog')?.querySelector('.file-tools')){
  let source=cachedSource(file.id);setTrustedHTML(host,'<p class="access-note" role="status">Loading PDF…</p>');

  if(!source)try{source=await sourceFor(file,file.contentUrl,owner,host);}catch{}if(!source){unavailable(host,'Preview unavailable. Download the original file.');return;}
  try{
    const root=new URL('vendor/pdfjs/',assetBase),pdfjs=await import(new URL('pdf.mjs',root).href);
    if(!previewActive(owner,host))return;pdfjs.GlobalWorkerOptions.workerSrc=new URL('pdf.worker.mjs',root).href;
    owner.pdfLoading=pdfjs.getDocument({data:new Uint8Array(source.buffer.slice(0)),isEvalSupported:false,enableXfa:false,useWasm:false,useSystemFonts:false,useWorkerFetch:false,standardFontDataUrl:new URL('standard_fonts/',root).href,cMapUrl:new URL('cmaps/',root).href,cMapPacked:true});
    owner.pdfTimeout=setTimeout(()=>{if(previewActive(owner,host)){disposePreview(owner);unavailable(host,'PDF preview took too long. Download the original file.');}},30000);
    const pdf=await owner.pdfLoading.promise;if(!previewActive(owner,host))return;clearTimeout(owner.pdfTimeout);
    let pageNumber=1,zoom=1,sequence=0,requestedKey=null,paintedPage=null;
    setTrustedHTML(host,`<div class="pdf-controls"><div class="preview-control-group"><button class="btn icon" aria-label="Previous page" data-pdf-prev>${fileIcons.left}</button><span data-pdf-page aria-live="polite"></span><button class="btn icon" aria-label="Next page" data-pdf-next>${fileIcons.right}</button></div><div class="preview-control-group"><button class="btn quiet" data-pdf-fit><span>Fit<span> width</span></span></button><button class="btn icon" aria-label="Zoom out" data-pdf-out>−</button><button class="btn icon" aria-label="Zoom in" data-pdf-in>+</button></div></div><div class="pdf-surface" tabindex="0" role="region" aria-label="PDF page"></div>`);
    const controls=host.querySelector('.pdf-controls');tools?.append(controls);if(owner.inline&&pdf.numPages===1)controls.querySelectorAll('[data-pdf-prev],[data-pdf-next]').forEach(button=>button.hidden=true);
    const paint=async()=>{clearTimeout(owner.pdfWheelTimer);owner.pdfWheelTimer=null;if(!previewActive(owner,host))return;const width=Math.round(host.clientWidth),density=Math.min(devicePixelRatio||1,2),key=[pageNumber,zoom,width,density].join(':');if(key===requestedKey)return;requestedKey=key;const seq=++sequence;owner.pdfRender?.cancel();clearTimeout(owner.pdfTimeout);
      controls.querySelector('[data-pdf-out]').disabled=zoom===.5;controls.querySelector('[data-pdf-in]').disabled=zoom===4;
      controls.querySelector('[data-pdf-page]').textContent=`Page ${pageNumber} of ${pdf.numPages}`;controls.querySelector('[data-pdf-prev]').disabled=pageNumber===1;controls.querySelector('[data-pdf-next]').disabled=pageNumber===pdf.numPages;
      try{const page=await pdf.getPage(pageNumber);if(!previewActive(owner,host)||seq!==sequence)return;
        const natural=page.getViewport({scale:1}),fit=Math.max(100,width-40)/natural.width;
        const scale=Math.min(fit*zoom,8192/natural.width/density,8192/natural.height/density,Math.sqrt(8e6/(natural.width*natural.height*density*density))),viewport=page.getViewport({scale});
        const canvas=document.createElement('canvas');canvas.width=Math.ceil(viewport.width*density);canvas.height=Math.ceil(viewport.height*density);canvas.style.width=viewport.width+'px';canvas.style.height=viewport.height+'px';canvas.setAttribute('aria-label',`Page ${pageNumber} of ${pdf.numPages}`);
        owner.pdfRender=page.render({canvasContext:canvas.getContext('2d'),viewport,transform:density===1?null:[density,0,0,density,0,0],annotationMode:0});
        owner.pdfTimeout=setTimeout(()=>{if(previewActive(owner,host)){owner.pdfRender?.cancel();unavailable(host.querySelector('.pdf-surface'),'This page is too complex to preview. Download the original file.');}},30000);
        await owner.pdfRender.promise;if(!previewActive(owner,host)||seq!==sequence)return;host.querySelector('.pdf-surface').replaceChildren(canvas);if(paintedPage!==pageNumber)UIMotion.fade(canvas);paintedPage=pageNumber;clearTimeout(owner.pdfTimeout);
      }catch(error){if(!previewActive(owner,host)||seq!==sequence)return;clearTimeout(owner.pdfTimeout);requestedKey=null;if(error.name!=='RenderingCancelledException')unavailable(host.querySelector('.pdf-surface'),'Unable to preview this page. Download the original file.');}
    };
    bindWheelZoom(host.querySelector('.pdf-surface'),owner,amount=>{const next=Math.max(.5,Math.min(4,zoom+amount));if(next===zoom)return;zoom=next;controls.querySelector('[data-pdf-out]').disabled=zoom===.5;controls.querySelector('[data-pdf-in]').disabled=zoom===4;if(!owner.pdfWheelTimer)owner.pdfWheelTimer=setTimeout(()=>{owner.pdfWheelTimer=null;if(previewActive(owner,host))paint();},80);});
    controls.querySelector('[data-pdf-prev]').onclick=()=>{if(pageNumber>1){pageNumber--;paint();}};controls.querySelector('[data-pdf-next]').onclick=()=>{if(pageNumber<pdf.numPages){pageNumber++;paint();}};controls.querySelector('[data-pdf-fit]').onclick=()=>{zoom=1;paint();};controls.querySelector('[data-pdf-out]').onclick=()=>{zoom=Math.max(.5,zoom-.25);paint();};controls.querySelector('[data-pdf-in]').onclick=()=>{zoom=Math.min(4,zoom+.25);paint();};if(window.ResizeObserver){let observedWidth=Math.round(host.clientWidth);owner.pdfResize=new ResizeObserver(()=>{const width=Math.round(host.clientWidth);if(width===observedWidth)return;observedWidth=width;clearTimeout(owner.pdfResizeTimer);owner.pdfResizeTimer=setTimeout(()=>{if(previewActive(owner,host))paint();},120);});owner.pdfResize.observe(host);}await paint();
  }catch(error){clearTimeout(owner.pdfTimeout);if(previewActive(owner,host))unavailable(host,error.name==='PasswordException'?'This PDF is password protected. Download it to open it.':'Unable to preview this PDF. Download the original file.');}
}

/**
 * Close the file view with Escape, and keep Tab inside it while it shows. When
 * the session ends or another person signs in, close it and forget the cached
 * file bytes, whatever page opened it.
 * @param {Document} doc @param {{data:{session?:{id?:string}|null},subscribe:(listener:(change:any)=>void)=>unknown}} transport
 */
export function installPreviews(doc,transport){
  doc.addEventListener('keydown',e=>{
    // A question over the view takes the keys.
    if(!preview||preview.layer.inert)return;
    if(e.key==='Escape'){e.preventDefault();e.stopImmediatePropagation();stepBack();}
    trapFocus(e,/** @type {HTMLElement[]} */ ([...doc.querySelectorAll('.file-dialog button:not(:disabled),.file-dialog a[href],.file-dialog input:not(:disabled),.file-dialog summary,.file-dialog [tabindex="0"]')]).filter(el=>!el.closest('[hidden]')&&el.getClientRects().length));
  },true);
  let session=transport.data.session?.id;
  transport.subscribe(change=>{if(change?.type==='auth'&&session!==transport.data.session?.id){session=transport.data.session?.id;resetPreviews();}});
}

/**
 * Show an image or PDF inside a page, with its controls in `tools`. Returns a
 * disposer. `session` gives the signed-in session, for whom the file loads.
 * @param {Element} host @param {any} file @param {Element|null} tools @param {()=>any} session
 */
export function mountInlinePreview(host,file,tools,session){
  const owner={inline:true,disposed:false,scale:1,session};
  if(file.previewKind==='pdf')renderPDF(host,file,owner,tools);
  else if(file.previewKind==='image')renderImage(host,file,owner,tools);
  return ()=>disposePreview(owner);
}

/** The file that the file view shows, whether a newer one took its place, and what opened it, or null. */
export const shownPreview=()=>preview?{file:preview.file,outdated:!!preview.outdated,key:preview.key??null}:null;

/** Close the file view once it may not stay, as after a change of page or of access. */
export function checkPreview(){if(preview&&!preview.stays())closePreview();}

/** Forget the bytes of a file, such as one that was deleted. @param {string} id */
export function forgetPreview(id){sources.delete(id);}

/** Close the file view and forget every file, as when the person changes. */
export function resetPreviews(){closePreview();sources.clear();}
