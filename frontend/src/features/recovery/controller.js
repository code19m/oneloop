// @ts-check

import { ApiError } from '../../data/api-client.js';
import { UIAction, escapeHtml } from '../../app/markup.js';
import { pageOf, readAddress } from '../../app/address.js';

const EDITOR_ROOT = '.modal,.task-page,.peek,.settings,.workspace-page';
const EDITOR_REVISIONS = new WeakMap();

/** @param {unknown} error */
function isRevisionConflict(error) {
  return error instanceof ApiError && error.code === 'revision_conflict';
}

/** @param {Element} root @param {Element} element */
function controlKey(root, element) {
  if (element.id) return `#${CSS.escape(element.id)}`;
  const controls=[...root.querySelectorAll('input,textarea,select')].filter((item)=>item.getAttribute('name')===element.getAttribute('name'));
  const index=controls.indexOf(element);
  return element.getAttribute('name') ? `[name="${CSS.escape(element.getAttribute('name') || '')}"]:${index}` : null;
}

/** A checkbox or a radio button, which changes by being ticked; its value stays the same. @param {Element} element */
const isTick = (element) => element instanceof HTMLInputElement && (element.type==='checkbox' || element.type==='radio');

/** @param {HTMLInputElement|HTMLTextAreaElement|HTMLSelectElement} element */
function changedControl(element) {
  if (element instanceof HTMLSelectElement) return [...element.options].some((option)=>option.selected!==option.defaultSelected);
  if (isTick(element)) return /** @type {HTMLInputElement} */ (element).checked!==/** @type {HTMLInputElement} */ (element).defaultChecked;
  return element.value!==element.defaultValue;
}

/** Inputs that hold nothing to keep: passwords, files, buttons, hidden values and search boxes. */
const NOT_TYPED = new Set(['password','file','submit','button','reset','image','hidden','search']);
/** A field that saves itself when it loses focus, such as a task's title. */
const AUTOSAVE = '[data-autosave]';
/** A field that saves itself whose last save was refused, so what it shows is not saved. */
const REFUSED = '[data-unsaved]';
/** The versions a tab already reloaded itself for. */
const RELOADED_FOR = 'oneloop.reloadedFor';
/** Set as a tab reloads itself after an update, so the new page can say why. */
const RELOADED_NOW = 'oneloop.reloadedNow';
const IDLE_BEFORE_RELOAD_MS = 5 * 60_000, AUTO_RELOAD_CHECK_MS = 30_000, HIDDEN_BUILD_CHECK_MS = 60_000;
/** How long a connection that came back must stay up before the next lost one probes from a second again. */
const STEADY_MS = 60_000;
/** How long a read that failed waits to try again: longer each time it fails in a row, up to a minute. */
const READ_RETRY_MS = [5000, 15_000, 60_000];
/** What a reload would take away although nothing typed is lost: a dialog, the drawer, a menu or picker, a file preview, a confirmation, an Undo offer or a drag. */
const IN_PROGRESS = '.modal,.peek,.menu,.pop,.file-overlay,.confirmation-layer,.toast-action,body.is-dragging';

/** Whether `element` is where a task's comment or event is written, which keeps its own draft and answers for it. @param {Element} element */
const inComposer = (element) => !!element.closest('.collaboration-composer');

/**
 * Whether an open editor holds text the person typed and has not saved or
 * sent: a changed field in a dialog, a drawer, the task page or a settings
 * page. A field that saves itself counts while it has focus with a value it
 * has not saved yet, and after its save was refused; a checkbox that saves
 * itself never counts, because it saves when it changes. `skip` leaves out controls that keep their own state;
 * `roots` limits the check to some editors, such as one dialog.
 * @param {Document} doc @param {WeakMap<Element,string>} committed what each autosaved field last saved
 * @param {(element:Element)=>boolean} [skip] @param {Iterable<Element>} [roots]
 */
function hasTypedInput(doc, committed, skip = () => false, roots = doc.querySelectorAll(EDITOR_ROOT)) {
  const active=doc.activeElement;
  for (const root of roots) for (const element of root.querySelectorAll('input,textarea,select')) {
    if (!(element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement || element instanceof HTMLSelectElement) || element.disabled || skip(element)) continue;
    if (element instanceof HTMLInputElement && NOT_TYPED.has(element.type) || !(element instanceof HTMLSelectElement) && element.readOnly) continue;
    if (!element.matches(AUTOSAVE)) { if (changedControl(element)) return true; continue; }
    if (isTick(element) || element instanceof HTMLSelectElement) continue;
    if (element.matches(REFUSED) || element===active && element.value!==(committed.get(element) ?? element.defaultValue)) return true;
  }
  return false;
}

/**
 * Capture open editor state, only in memory. With `changedOnly`, only the
 * controls the person changed, and nothing when they changed none; `skip`
 * leaves out controls that keep their own state.
 * @param {Document} doc @param {{changedOnly?:boolean,skip?:(element:Element)=>boolean}} [options]
 */
function captureOpenEditor(doc, {changedOnly=false, skip=()=>false} = {}) {
  const active=doc.activeElement;
  const candidates=[...doc.querySelectorAll(EDITOR_ROOT)];
  const root=active?.closest(EDITOR_ROOT) ?? candidates.find((candidate)=>candidate.querySelector('form:focus-within')) ?? candidates.find((candidate)=>EDITOR_REVISIONS.has(candidate)) ?? null;
  if (!root) return null;
  const controls=[];
  for (const element of root.querySelectorAll('input,textarea,select')) {
    if (!(element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement || element instanceof HTMLSelectElement)) continue;
    if (element instanceof HTMLInputElement && ['password','file','submit','button'].includes(element.type)) continue;
    if (skip(element) || changedOnly && !changedControl(element)) continue;
    const key=controlKey(root,element);if(!key)continue;
    controls.push({key,value:element.value,checked:element instanceof HTMLInputElement?element.checked:undefined});
  }
  if (changedOnly && !controls.length) return null;
  const activeKey=active instanceof Element?controlKey(root,active):null;
  const selection=active instanceof HTMLInputElement||active instanceof HTMLTextAreaElement
    ? {start:active.selectionStart,end:active.selectionEnd,direction:active.selectionDirection}
    : null;
  return {rootClass:[...root.classList],controls,activeKey,selection,scrollTop:root.scrollTop,revisions:[...(EDITOR_REVISIONS.get(root)?.entries()??[])]};
}

/** The control a `controlKey` names in `root`. @param {Element} root @param {string} key */
function findControl(root, key) {
  if(key.startsWith('#'))return root.querySelector(key);
  const match=key.match(/^\[name="(.+)"\]:(\d+)$/);if(!match)return null;
  return [...root.querySelectorAll(`[name="${match[1]}"]`)][Number(match[2])]??null;
}

/** The editor in `doc` of the same kind as one with these classes. @param {Document} doc @param {string[]} rootClass */
const sameEditor = (doc, rootClass) => [...doc.querySelectorAll(EDITOR_ROOT)].find((candidate)=>rootClass.every((name)=>candidate.classList.contains(name)));

/**
 * Put captured editor state back. With `notify`, a control whose value changes
 * reports an input event, so the page reacts as if the person typed it.
 * @param {ReturnType<typeof captureOpenEditor>} snapshot @param {Document} doc @param {{notify?:boolean}} [options]
 */
function restoreOpenEditor(snapshot, doc, {notify=false} = {}) {
  if (!snapshot) return null;
  const root=sameEditor(doc,snapshot.rootClass);
  if (!root) return null;
  if(snapshot.revisions?.length)EDITOR_REVISIONS.set(root,new Map(snapshot.revisions));
  const find=(key)=>findControl(root,key);
  for(const state of snapshot.controls){
    const element=find(state.key);
    if(!(element instanceof HTMLInputElement||element instanceof HTMLTextAreaElement||element instanceof HTMLSelectElement))continue;
    const changed=element.value!==state.value||element instanceof HTMLInputElement&&state.checked!==undefined&&element.checked!==state.checked;
    element.value=state.value;
    if(element instanceof HTMLInputElement&&state.checked!==undefined)element.checked=state.checked;
    if(notify&&changed)element.dispatchEvent(new (doc.defaultView??globalThis).Event('input',{bubbles:true}));
  }
  root.scrollTop=snapshot.scrollTop;
  const active=snapshot.activeKey?find(snapshot.activeKey):null;
  if(active instanceof HTMLElement){
    active.focus({preventScroll:true});
    if(snapshot.selection&&(active instanceof HTMLInputElement||active instanceof HTMLTextAreaElement)){
      try{active.setSelectionRange(snapshot.selection.start,snapshot.selection.end,snapshot.selection.direction??undefined);}catch{}
    }
  }
  return active;
}

/**
 * Finds a control again after a redraw replaced it: the control with its id
 * or name in the editor of the same kind.
 * @param {Document} doc @param {Element|null} element @returns {()=>Element|null}
 */
function relocator(doc, element) {
  const root=element?.closest(EDITOR_ROOT),key=root?controlKey(root,element):null;
  if(!key)return ()=>null;
  const rootClass=[...root.classList];
  return ()=>{const next=sameEditor(doc,rootClass);return next?findControl(next,key):null;};
}

/** The place for a conflict prompt: beside its field, or else in the open form or page. @param {Document} doc @param {Element|null} field */
const promptHost = (doc, field) => field?.closest('.field,.task-title-field,.tp-sec,.task-property,.pool-description-editor,.collaboration-composer') ?? doc.querySelector('.modal form') ?? doc.querySelector('.pool-description-editor form') ?? doc.querySelector('.task-page') ?? doc.querySelector('.content');

/** Conflict prompts waiting for an answer. @type {Set<{check:()=>boolean,cancel:()=>void}>} */
const openPrompts = new Set();
/** Put prompts that a redraw removed back beside their redrawn fields at once, before the page restores focus. */
function keepConflictPrompts() { for (const prompt of [...openPrompts]) prompt.check(); }

/**
 * Ask whether to use the latest saved value or keep the person's change. A
 * redraw of the page, such as a live update, replaces the field: the prompt
 * then moves beside the field `locate` finds, until the person answers. It
 * closes without an answer when the page changes, when the field is gone or
 * can no longer be edited, or when a newer prompt replaces it.
 * @param {Document} document
 * @param {{target:Element|null,locate:()=>Element|null,latestValue:unknown,myValue:unknown,isCurrent:()=>boolean,updateTarget:boolean}} input
 */
function presentConflict(document,{target,locate,latestValue,myValue,isCurrent,updateTarget}) {
  return new Promise((resolve)=>{
    if(!isCurrent()){resolve('cancelled');return;}
    for(const prompt of [...openPrompts])prompt.cancel();
    document.querySelectorAll('.save-feedback[data-recovery-conflict]').forEach((element)=>element.remove());
    const box=document.createElement('div');box.className='save-feedback';box.dataset.recoveryConflict='true';box.setAttribute('role','alert');
    const message=document.createElement('span');
    const value=latestValue == null||latestValue===''?'Empty':String(latestValue);
    const copy=(expanded)=>latestValue===undefined?'Changed elsewhere. Review the latest version or keep your changes.':`Changed elsewhere. Latest saved value: ${expanded||value.length<=200?value:value.slice(0,200)+'…'}`;
    message.textContent=copy(false);
    const expand=document.createElement('button');expand.type='button';expand.className='btn quiet';expand.textContent='Show all';expand.hidden=latestValue===undefined||value.length<=200;
    expand.setAttribute('aria-expanded','false');
    expand.addEventListener('click',()=>{const expanded=expand.getAttribute('aria-expanded')!=='true';expand.setAttribute('aria-expanded',String(expanded));expand.textContent=expanded?'Show less':'Show all';message.textContent=copy(expanded);});
    const latest=document.createElement('button');latest.type='button';latest.className='btn quiet';latest.textContent='Use latest';
    const mine=document.createElement('button');mine.type='button';mine.className='btn quiet';mine.textContent='Keep my changes';
    box.append(message,expand,latest,mine);
    const parent=promptHost(document,target);
    parent?.append(box);
    if(!parent){resolve('cancelled');return;}
    let field=target,answered=false;
    const check=()=>{
      if(!isCurrent()){box.remove();finish('cancelled');return false;}
      if(box.isConnected)return true;
      // After Keep my changes, it shows the save until a redraw removes it.
      if(answered){finish('cancelled');return false;}
      const next=locate();
      if(!next?.isConnected||'disabled' in next&&next.disabled||'readOnly' in next&&next.readOnly){finish('cancelled');return false;}
      field=next;promptHost(document,next)?.append(box);
      return true;
    };
    const prompt={check,cancel:()=>{box.remove();finish('cancelled');}};
    const observer=new document.defaultView.MutationObserver(check);
    const finish=(choice)=>{answered=true;if(choice!=='mine'){observer.disconnect();document.removeEventListener('input',check);openPrompts.delete(prompt);}resolve(choice);};
    openPrompts.add(prompt);
    observer.observe(document.body,{childList:true,subtree:true});
    document.addEventListener('input',check);
    latest.addEventListener('click',()=>{if(!check())return;if(updateTarget&&latestValue!==undefined&&field&&'value' in field){field.value=latestValue==null?'':String(latestValue);field.dispatchEvent(new document.defaultView.Event('input',{bubbles:true}));}box.remove();finish('latest');},{once:true});
    mine.addEventListener('click',()=>{if(!check())return;if(updateTarget&&myValue!==undefined&&field&&'value' in field)field.value=myValue==null?'':String(myValue);mine.disabled=true;latest.disabled=true;message.textContent='Saving your changes…';finish('mine');},{once:true});
  });
}

/**
 * Production recovery state. It observes transport outcomes but never retries a
 * write. Reconciliation is read-only and preserves the currently open editor.
 */
/** @typedef {{data:any,api:any,gateway:any,getApp?:()=>import('../../data/contracts.js').LegacyApp|null,getAuth?:()=>any,reload?:(scope?:Record<string,unknown>)=>Promise<any>,loadRoute?:()=>Promise<any>,checkBuild?:()=>unknown,setTimer?:Function,clearTimer?:Function,random?:()=>number,online?:()=>boolean,now?:()=>number,windowObject?:Window,documentObject?:Document}} RecoveryOptions */
/** @param {RecoveryOptions} options */
export function createRecoveryController({
  data, api, gateway, getApp = () => null, getAuth = () => null,
  reload = async (_scope={}) => ({}),
  loadRoute = async () => ({}),
  checkBuild = () => {},
  setTimer = globalThis.setTimeout.bind(globalThis),
  clearTimer = globalThis.clearTimeout.bind(globalThis),
  random = Math.random,
  online = () => globalThis.navigator?.onLine !== false,
  now = () => Date.now(),
  windowObject = window,
  documentObject = document,
}) {
  let pageError=null,pageReference=null,expired=false;
  // What the person was typing when their session ended, kept in memory for
  // their next sign-in. `away`: the tab forgot its address since, so it
  // waits until they open its page again.
  /** @type {{userId:string,hash:string,editor:ReturnType<typeof captureOpenEditor>,composer:any,away?:boolean}|null} */
  let resume=null;
  /**
   * What stays of `kept` once the tab forgets its address: an editor in a
   * dialog or panel goes, as they close with the address.
   * @param {NonNullable<typeof resume>} kept
   */
  const keptAway=(kept)=>{const editor=kept.editor?.rootClass.some((name)=>name==='modal'||name==='peek')?null:kept.editor;return editor||kept.composer?{...kept,editor,away:true}:null;};
  // The probes after a lost connection back off, also across a connection that comes back only to go again
  // within STEADY_MS; one that stays that long starts the next outage's probes afresh.
  let restoredAt=-Infinity;
  let apiReachable=online(),liveReachable=true,liveOpen=false,reconnectAttempt=0,reconnectTimer=null,liveAttempt=0,liveTimer=null,reconcilePromise=null,accessTimer=null;
  let bound=false,disposed=false;
  let sessionGeneration=0,connectivityGeneration=0,reconnectGeneration=0;
  let routeLoadingTimer=null,routeLoadingGeneration=0;
  const pendingEditors=new Map();
  const pendingSaves=new Map();
  let refreshFailureScope=null,updatedBuild=false;
  // Resumes the live updates a newer tab of the same person took over, while they are paused.
  /** @type {(()=>void)|null} */ let resumeLive=null;
  /** @type {Set<()=>void>} */ const onlineListeners=new Set();
  /** Whether the live updates were lost: their next connection is a connection that came back. */
  let liveLost=false;
  /**
   * Reads that failed and try again by themselves, by what they read: how
   * many failed in a row, when the next may go, its timer, what tries it, and
   * whether it is due while the tab is hidden.
   * @type {Map<string,{failures:number,retryAt:number,timer:any,retry:()=>void,due:boolean}>}
   */
  const failedReads=new Map();
  const tryRead=(read)=>{clearTimer(read.timer);read.timer=null;read.due=false;read.retry();};
  /** The reads whose wait is over try again, once the tab shows. */
  const tryDueReads=()=>{if(documentObject.visibilityState==='hidden')return;for(const read of [...failedReads.values()])if(read.due)tryRead(read);};
  /** The connection really came back: every failed read tries again at once. */
  const reconnected=()=>{for(const read of [...failedReads.values()])queueMicrotask(()=>tryRead(read));};
  // What each autosaved field last saved: when it lost focus, or when a key such as Enter saved it.
  /** @type {WeakMap<Element,string>} */ const committed=new WeakMap();
  // What tracked sources keep that isn't saved, by the check that says so, with how to forget it.
  /** @type {Map<()=>boolean,(()=>void)|undefined>} */ const unsavedChecks=new Map();
  let writes=0;
  /** @type {{version:string,revision:string}|null} */ let newBuild=null;
  // A page that is leaving (pagehide), by Reload now or the browser, hides on its way out: no moment to reload by itself.
  let autoReloaded=false,autoReloadTimer=null,hiddenCheckTimer=null,lastActivity=now(),leaving=false;
  // When the browser was last about to load another page here, as for Reload now.
  let departedAt=-Infinity;

  function entityKey(entity){
    if(!entity)return null;
    const owningTask=data.tasks?.find((item)=>item.block===entity);
    if(owningTask)return `taskBlock:${entity.id}`;
    if(data.tasks?.includes(entity))return `task:${entity.internalId??entity.id}`;
    for(const [type,collection] of [['project',data.projects],['track',data.tracks],['epic',data.epics],['milestone',data.milestones],['pool',data.pool]])if(collection?.includes(entity))return `${type}:${entity.id}`;
    return entity.id?`entity:${entity.id}`:null;
  }

  function focusedEntity(target){
    const context=getApp()?.context();if(!context)return null;
    const poolId=target?.closest?.('[data-pool-item]')?.dataset?.poolItem;
    if(poolId)return data.pool?.find((item)=>item.id===poolId)??null;
    const modal=context.modal;
    if(modal?.poolId&&target?.closest?.('.pool-editor'))return data.pool?.find((item)=>item.id===modal.poolId)??null;
    if(modal?.id){
      if(['block','unblock','completeBlocked'].includes(modal.type)){const item=data.tasks?.find((task)=>task.id===modal.id||task.internalId===modal.id);return modal.type==='block'&&item?.block?item.block:item;}
      const collection={epic:data.epics,track:data.tracks,milestone:data.milestones}[modal.type];
      if(collection)return collection.find((item)=>item.id===modal.id)??null;
    }
    if(target?.closest?.('.task-page'))return data.tasks?.find((item)=>item.id===context.taskId||item.internalId===context.taskId)??null;
    if(target?.closest?.('.project-fields'))return data.projects?.find((item)=>item.id===context.projectId)??null;
    return null;
  }

  function rememberEditorRevision(event){
    const root=event.target?.closest?.(EDITOR_ROOT),entity=focusedEntity(event.target),key=entityKey(entity);
    if(!root||!key||!Number.isSafeInteger(entity?.revision))return;
    let revisions=EDITOR_REVISIONS.get(root);if(!revisions){revisions=new Map();EDITOR_REVISIONS.set(root,revisions);}
    if(!revisions.has(key))revisions.set(key,entity.revision);
  }

  function expectedRevision(entityOrKey,fallback){
    const key=typeof entityOrKey==='string'?entityOrKey:entityKey(entityOrKey);if(!key)return fallback??entityOrKey?.revision;
    for(const root of documentObject.querySelectorAll(EDITOR_ROOT)){const revision=EDITOR_REVISIONS.get(root)?.get(key);if(Number.isSafeInteger(revision))return revision;}
    return fallback??entityOrKey?.revision;
  }

  function finishRevision(entityOrKey){
    const key=typeof entityOrKey==='string'?entityOrKey:entityKey(entityOrKey);if(!key)return;
    for(const root of documentObject.querySelectorAll(EDITOR_ROOT))EDITOR_REVISIONS.get(root)?.delete(key);
  }

  /** @param {any} target a field, or anything else an event targets */
  function rememberCommitted(target){
    if(target?.matches?.(AUTOSAVE)&&typeof target.value==='string')committed.set(target,target.value);
  }

  /**
   * Whether leaving now would lose text the person typed. Another page of
   * oneloop loses only what open editors and the task's composer hold; drafts and
   * running saves carry on. Leaving oneloop (`leaving`) also loses drafts not
   * saved yet, saves and uploads still running, and text kept for the next
   * sign-in.
   */
  function hasUnsavedInput({leaving=true}={}){
    if(hasTypedInput(documentObject,committed,inComposer))return true;
    // A comment or an event being sent is on its way; it counts again if the send fails.
    const composer=getApp()?.composerDraft();
    if(composer&&!composer.sending)return true;
    return leaving&&(!!resume||writes>0||gateway.hasPending()||[...unsavedChecks.keys()].some((check)=>check()));
  }

  function warnBeforeUnload(event){
    // Even after the browser asks, the person may leave, and the next page may come slowly.
    departedAt=now();
    if(!hasUnsavedInput())return;
    // The browser shows its own prompt; returnValue is for older browsers.
    event.preventDefault();event.returnValue=true;
  }

  /** Browser storage, which privacy settings can turn off. @param {'localStorage'|'sessionStorage'} kind */
  function storage(kind){try{return windowObject[kind];}catch{return null;}}
  /** @returns {string[]} */
  function reloadedFor(){try{const list=JSON.parse(storage('sessionStorage')?.getItem(RELOADED_FOR)??'[]');return Array.isArray(list)?list:[];}catch{return [];}}
  const noteActivity=()=>{lastActivity=now();};

  /**
   * A hidden tab closes its live connection, whose opening is when a page
   * compares its version with the server's. So a hidden tab asks the server
   * every minute instead, until it learns of an update.
   */
  function scheduleHiddenCheck(){
    clearTimer(hiddenCheckTimer);hiddenCheckTimer=null;
    const checking=()=>!disposed&&!updatedBuild&&documentObject.visibilityState==='hidden';
    if(!checking())return;
    hiddenCheckTimer=setTimer(()=>{
      hiddenCheckTimer=null;
      if(checking())Promise.resolve().then(checkBuild).catch(()=>{}).finally(scheduleHiddenCheck);
    },HIDDEN_BUILD_CHECK_MS);
  }

  /** A tab that shows again counts as activity, so a person who comes back is never reloaded at once. */
  function visibilityChanged(){
    if(documentObject.visibilityState!=='hidden')noteActivity();
    scheduleHiddenCheck();reloadWhenSafe();tryDueReads();
  }

  /**
   * Read `key` failed: `retry` tries it again by itself after 5 s, then 15 s,
   * then every minute, only while the tab shows, and at once when the
   * connection really comes back, until readWorked(key).
   */
  function readFailed(key,retry){
    const read=failedReads.get(key)??{failures:0,retryAt:0,timer:null,retry,due:false};
    clearTimer(read.timer);
    const wait=READ_RETRY_MS[Math.min(read.failures,READ_RETRY_MS.length-1)];
    Object.assign(read,{failures:read.failures+1,retryAt:now()+wait,retry,due:false,timer:setTimer(()=>{read.timer=null;read.due=true;tryDueReads();},wait)});
    failedReads.set(key,read);
  }
  function readWorked(key){const read=failedReads.get(key);if(!read)return;clearTimer(read.timer);failedReads.delete(key);}

  /** The page's own read of its route, tried again after a busy server shed it: no bootstrap, one notice. */
  function retryRoute(){
    beginRouteLoad();
    Promise.resolve(loadRoute()).then((result)=>{
      cancelRouteLoading();
      // A live refresh overtook the read: the page still waits for one of its own, unless the person left it.
      if(result?.stale){if(failedReads.has('route'))readFailed('route',retryRoute);return;}
      readWorked('route');pageError=null;pageReference=null;renderPreservingEditor();
    },(error)=>{cancelRouteLoading();if(!handleRouteError(error))readWorked('route');});
  }

  /**
   * After an update, a tab reloads at the first moment nothing would be lost:
   * no unsaved input, nothing open or moving, and the tab is hidden or the
   * person has not used it for five minutes. Until then it checks again every
   * 30 seconds, when the tab hides and when a save settles. A tab reloads by
   * itself once per page load and once per version, so servers that disagree
   * about the version can't make it loop. A page on its way, as after Reload
   * now on a slow network, comes once: the tab waits for it as long as an
   * idle tab waits, and if its load stopped, or the person stayed when the
   * browser asked, reloads by itself after that.
   */
  function reloadWhenSafe(){
    clearTimer(autoReloadTimer);autoReloadTimer=null;
    if(disposed||leaving||!updatedBuild||autoReloaded)return;
    const version=newBuild?`${newBuild.version}+${newBuild.revision}`:'';
    if(reloadedFor().includes(version))return;
    const away=documentObject.visibilityState==='hidden'||now()-lastActivity>=IDLE_BEFORE_RELOAD_MS;
    const arriving=now()-departedAt<IDLE_BEFORE_RELOAD_MS;
    if(arriving||!away||hasUnsavedInput()||documentObject.querySelector(IN_PROGRESS)){autoReloadTimer=setTimer(reloadWhenSafe,AUTO_RELOAD_CHECK_MS);return;}
    autoReloaded=true;
    try{
      storage('sessionStorage')?.setItem(RELOADED_FOR,JSON.stringify([...reloadedFor(),version].slice(-10)));
      storage('sessionStorage')?.setItem(RELOADED_NOW,'1');
    }catch{}
    controller.reloadClient();
  }

  /** The page that a tab reloaded for an update says so, once. */
  function sayReloaded(){
    try{
      if(!storage('sessionStorage')?.getItem(RELOADED_NOW))return;
      storage('sessionStorage').removeItem(RELOADED_NOW);
    }catch{return;}
    getApp()?.toast('oneloop was updated','info');
  }

  const requestContext=()=>({sessionGeneration,connectivityGeneration,sessionId:data.session?.id??null,userId:data.session?.userId??null});
  const currentSession=(context)=>!context||(context.sessionGeneration===sessionGeneration
    &&(!Object.hasOwn(context,'sessionId')||context.sessionId===(data.session?.id??null))
    &&(!Object.hasOwn(context,'userId')||context.userId===(data.session?.userId??null)));
  const currentConnection=(context)=>!context||context.connectivityGeneration===connectivityGeneration;
  const connection=()=>apiReachable?'live': 'offline';
  const visibleConnection=()=>!apiReachable?'offline':liveReachable?'live':'reconnecting';
  const renderPreservingEditor=()=>{
    const snapshot=captureOpenEditor(documentObject)??[...pendingEditors.values()].at(-1)??null;
    getApp()?.refresh();
    if(snapshot)restoreOpenEditor(snapshot,documentObject);
  };
  const setConnectivity=(nextApi,nextLive=liveReachable)=>{
    const previous=visibleConnection();
    if(apiReachable!==nextApi)connectivityGeneration++;
    apiReachable=nextApi;liveReachable=nextLive;
    const restored=apiReachable&&previous==='offline';
    if(restored)restoredAt=now();
    const next=visibleConnection();if(previous===next)return;
    updateNotice();
    if(next==='live'&&previous==='offline')getApp()?.toast('Connection restored','info');
    if(restored)for(const listener of [...onlineListeners])queueMicrotask(listener);
  };

  function viewScope(){
    const context=getApp()?.context();
    return JSON.stringify([data.session?.id,context?.view,context?.projectId,context?.taskId]);
  }

  function notice(){
    const state=visibleConnection();
    if(state==='offline')return {text:online()?'Cannot reach oneloop — changes are not being saved':'Offline — changes are not being saved',action:'reconnect',label:'Reconnect'};
    if(state==='reconnecting')return {text:'Reconnecting to live updates…',action:'reconnect',label:'Reconnect'};
    if(updatedBuild)return {text:'oneloop was updated. The page reloads by itself when nothing you typed would be lost.',action:'reloadClient',label:'Reload now'};
    if(resumeLive)return {text:'Live updates are paused in this tab.',action:'resumeLive',label:'Resume'};
    if(refreshFailureScope===viewScope())return {text:'Could not refresh this view.',action:'retryRefresh',label:'Retry'};
    return null;
  }

  let announcedNotice = '';
  function announceNotice(state) {
    if (!documentObject.body) return;
    let region = documentObject.getElementById('connection-announcer');
    if (!region) {
      region = documentObject.createElement('div'); region.id = 'connection-announcer'; region.className = 'sr-only';
      region.setAttribute('role','status'); region.setAttribute('aria-live','polite'); region.setAttribute('aria-atomic','true');
      documentObject.body.append(region);
    }
    const text = state?.text || '';
    if (announcedNotice === text) return;
    announcedNotice = text; region.textContent = '';
    const target = region;
    windowObject.requestAnimationFrame(()=>{if(!disposed && announcedNotice===text)target.textContent=text;});
  }

  function connectionHtml(){
    const state=notice(); announceNotice(state);
    return state?`<div class="connection-notice"><span>${state.text}</span><button class="btn quiet" ${UIAction('Recovery.activateNotice')}>${state.label}</button></div>`:'';
  }

  function updateNotice(){
    const state=notice(); announceNotice(state);
    const main=documentObject.querySelector('#app .main');
    if(!main)return;
    let element=main.querySelector('.connection-notice');
    if(!state){element?.remove();return;}
    if(element?.querySelector('span')?.textContent===state.text)return;
    if(!element){
      element=documentObject.createElement('div');element.className='connection-notice';
      element.toggleAttribute('inert',!!main.querySelector('.content')?.hasAttribute('inert'));
      const copy=documentObject.createElement('span');
      const button=documentObject.createElement('button');button.type='button';button.className='btn quiet';
      button.addEventListener('click',activateNotice);
      element.append(copy,button);main.querySelector('.page-header')?.after(element);
    }
    element.querySelector('span').textContent=state.text;
    const button=element.querySelector('button');button.textContent=state.label;
  }

  function activateNotice(){
    const state=notice();if(!state)return;
    if(state.action==='reloadClient')controller.reloadClient();
    else if(state.action==='reconnect')reconnect();
    else if(state.action==='resumeLive')resumeLive?.();
    else reconcile({background:true});
  }

  function refreshFailed(error){
    if(!currentSession(error?.requestContext)||['aborted','invalid_origin'].includes(error?.code))return;
    if([401,403,404].includes(error?.status)){handleRouteError(error,{background:true});return;}
    refreshFailureScope=viewScope();updateNotice();
  }

  function refreshSucceeded(){refreshFailureScope=null;updateNotice();}

  /** @param {(()=>void)|null} resume */
  function livePaused(resume){
    if(resumeLive===resume)return;
    resumeLive=resume;updateNotice();
  }

  function interactionPending(key,pending){
    if(!pending){
      const state=pendingSaves.get(key);
      if(state){clearTimer(state.timer);getApp()?.clearTaskSaving(state.token);pendingSaves.delete(key);}
      pendingEditors.delete(key);reloadWhenSafe();return;
    }
    const snapshot=captureOpenEditor(documentObject);
    if(snapshot)pendingEditors.set(key,snapshot);
    const context=getApp()?.context();
    if(context?.view!=='task'||!key.startsWith('task.'))return;
    const scope=viewScope(),token={},taskId=context.taskId;
    const timer=setTimer(()=>{
      if(!disposed&&viewScope()===scope&&pendingSaves.get(key)?.token===token)getApp()?.noteTaskSaving(taskId,token);
    },300);
    pendingSaves.set(key,{timer,token});
  }

  function clearPendingSaves(){for(const key of pendingSaves.keys())interactionPending(key,false);}

  async function reconcile(scope={}) {
    if(reconcilePromise)return reconcilePromise;
    const background=scope.background!==false;
    reconcilePromise=Promise.resolve(reload({...scope,background})).catch((error)=>{
      handleRouteError(error,{background});return {error};
    }).finally(()=>{reconcilePromise=null;});
    return reconcilePromise;
  }

  // A probe that skips its read still schedules the next one, so probes go on
  // after an outage.
  async function probeAccess() {
    try{
      if(disposed||!data?.session||data.session.temporary||!apiReachable)return;
      const context=getApp()?.context();if(!context)return;
      // The open live stream reports lost access, and a hidden tab reconciles
      // when it shows again.
      if(liveOpen&&!resumeLive||documentObject.visibilityState==='hidden')return;
      if(context.view==='task'&&context.taskId){
        const task=data.tasks?.find((item)=>item.id===context.taskId||item.internalId===context.taskId);
        if(task)await api.task(task.internalId,{background:true});
      }else if(['roadmap','board'].includes(context.view)&&context.projectId)await api.counts(context.projectId,{background:true});
    }catch(error){
      if(error instanceof ApiError&&[403,404].includes(error.status)){
        await reconcile();
      }
    }finally{scheduleAccessProbe();}
  }
  function scheduleAccessProbe(){clearTimer(accessTimer);if(disposed||!data?.session||data.session.temporary)return;accessTimer=setTimer(probeAccess,30_000);}

  async function reconnect(manual=true) {
    clearTimer(reconnectTimer);if(manual)reconnectAttempt=0;
    if(disposed)return;
    if(!online()){setConnectivity(false);scheduleReconnect();return;}
    const attempt=++reconnectGeneration;
    const context=requestContext();
    try{
      const answer=await api.me({background:true});
      if(disposed||attempt!==reconnectGeneration||!currentSession(context)||!online())return;
      // The shared response observer may already have restored the connection.
      if(!currentConnection(context))return;
      setConnectivity(true);
      if(ownsAnswer(answer?.user?.id))await reconcile();
    }catch(error){
      if(disposed||attempt!==reconnectGeneration||!currentSession(context))return;
      if(error instanceof ApiError&&error.status===401){sessionExpired();return;}
      if(!currentConnection(context))return;
      if(error?.code==='aborted')return;
      setConnectivity(false);scheduleReconnect();
    }
  }
  function scheduleReconnect(){
    if(disposed)return;
    clearTimer(reconnectTimer);
    const delay=Math.min(1000*(2**reconnectAttempt),30_000)*(0.9+random()*0.2);reconnectAttempt++;
    reconnectTimer=setTimer(()=>reconnect(false),delay);
  }

  /**
   * The server answered for `userId`, the person the browser's session cookie
   * names. Tabs share that cookie, so it changes when someone signs in in
   * another tab. Whether the answer is for the person this tab shows: when it
   * names someone else, this person's session has ended here, as after a 401,
   * and nothing of the new person's comes into the tab. A tab where no one is
   * signed in owns no answer.
   * @param {unknown} userId
   */
  function ownsAnswer(userId){
    if(!data?.session)return false;
    if(typeof userId!=='string'||!userId||userId===data.session.userId)return true;
    sessionExpired();return false;
  }

  /**
   * Keep what the open editor and the task's composer hold for the person's next
   * sign-in, as their session ends here, by itself or as they signed out in
   * another tab. When nothing is typed, what was kept before stays.
   */
  function keepTyped() {
    if(!data?.session)return;
    const editor=captureOpenEditor(documentObject,{changedOnly:true,skip:inComposer}),composer=getApp()?.composerDraft()??null;
    if(editor||composer)resume={userId:data.session.userId,hash:windowObject.location.hash,editor,composer};
  }

  function sessionExpired() {
    if(expired||!data?.session)return false;
    keepTyped();
    expired=true;sessionGeneration++;reconnectGeneration++;gateway.invalidate();getAuth()?.expire();return true;
  }

  /**
   * After the same person signs in again, put back what they typed once the
   * page they left shows its editor. Another person drops it, and so does
   * another page, unless the tab forgot its address since: then it waits
   * until they open that page again.
   */
  function resumeEditing() {
    const next=resume;if(!next||!data?.session||data.session.temporary)return false;
    if(data.session.userId!==next.userId){resume=null;return false;}
    if(pageOf(windowObject.location.hash,data.projects)!==pageOf(next.hash,data.projects)){if(!next.away)resume=null;return false;}
    if(next.editor&&![...documentObject.querySelectorAll(EDITOR_ROOT)].some((candidate)=>next.editor.rootClass.every((name)=>candidate.classList.contains(name))))return false;
    resume=null;
    if(next.composer)getApp()?.restoreComposerDraft(next.composer);
    if(next.editor)restoreOpenEditor(next.editor,documentObject,{notify:true});
    return true;
  }

  function observeResponse(event) {
    if(disposed||!event||!currentSession(event.requestContext))return;
    const error=event.error;
    if(!event.ok&&error instanceof ApiError&&error.status===401&&data?.session&&!String(event.path).startsWith('/api/auth/login'))sessionExpired();
    if(!currentConnection(event.requestContext))return;
    if(event.ok){
      if(online()&&!apiReachable){
        clearTimer(reconnectTimer);setConnectivity(true);reconcile();
      }
      return;
    }
    // A server shedding load that answers a read 503 is still there: the read says so and tries again later.
    // A write it shed may or may not have happened (`uncertain`), so that still waits for the server.
    if(error instanceof ApiError&&error.status===503&&!error.uncertain)return;
    if(error instanceof ApiError&&(['network_error','timeout'].includes(error.code)||[502,503,504].includes(error.status))){
      // Invalidate earlier results even if an earlier failure already blocked writes.
      connectivityGeneration++;
      if(now()-restoredAt>=STEADY_MS)reconnectAttempt=0;
      setConnectivity(false);scheduleReconnect();
    }
  }

  function cancelRouteLoading() {
    routeLoadingGeneration++;
    clearTimer(routeLoadingTimer);routeLoadingTimer=null;
  }

  /** Show the page's skeleton once its load takes more than a moment, or `now`. */
  function beginRouteLoad({now=false}={}) {
    cancelRouteLoading();
    const generation=routeLoadingGeneration,show=()=>{
      if(disposed||generation!==routeLoadingGeneration)return;
      pageError='loading';renderPreservingEditor();
    };
    pageReference=null;
    if(now)show();else routeLoadingTimer=setTimer(show,120);
  }

  function handleRouteError(error,{background=false}={}) {
    if(!currentSession(error?.requestContext)||error?.code==='aborted'||error?.code==='invalid_origin')return false;
    if(error instanceof ApiError&&error.status===401){sessionExpired();return true;}
    if(error instanceof ApiError&&['network_error','timeout'].includes(error.code)){
      if(!background){cancelRouteLoading();pageError='503';pageReference=null;renderPreservingEditor();}
      return true;
    }
    if(background&&!(error instanceof ApiError&&[403,404].includes(error.status)))return false;
    cancelRouteLoading();
    if(error instanceof ApiError&&error.status===403)pageError='403';
    else if(error instanceof ApiError&&error.status===404)pageError='404';
    else if(error instanceof ApiError&&[502,503,504].includes(error.status)){
      pageError='503';
      // A busy server shed the page's read: it tries again by itself, as the Roadmap's do.
      if(error.status===503&&!error.uncertain)readFailed('route',retryRoute);
    }
    else pageError='500';
    pageReference=String(error?.message??'').match(/reference:\s*([a-zA-Z0-9-]+)/)?.[1]??null;
    renderPreservingEditor();return true;
  }

  async function handleCommandFailure(error) {
    if(!currentSession(error?.requestContext)||error?.code==='invalid_origin')return;
    if(error instanceof ApiError&&[403,404].includes(error.status))await reconcile();
    if(error instanceof ApiError&&error.status===401)sessionExpired();
  }

  async function resolveConflict({error,reloadLatest,latestEntity,retry,target=null,myValue,snapshot=null,isCurrent=()=>true}) {
    if(!isRevisionConflict(error))return {handled:false};
    const scope=viewScope(),current=()=>scope===viewScope()&&isCurrent();
    if(!current())return {handled:true,saved:false};
    snapshot=snapshot??captureOpenEditor(documentObject);
    await reloadLatest();
    if(!current())return {handled:true,saved:false};
    const restored=snapshot?restoreOpenEditor(snapshot,documentObject):null;
    const entity=latestEntity();
    if(!entity){pageError='404';renderPreservingEditor();return {handled:true,saved:false};}
    const latestValue=target?.latestValue?.(entity);
    const field=target?.element?.()??restored;
    const chosen=await presentConflict(documentObject,{target:field,locate:target?.element??relocator(documentObject,field),latestValue,myValue:myValue??target?.myValue,isCurrent:current,updateTarget:!target?.acceptLatest});
    if(chosen==='cancelled'||!current())return {handled:true,saved:false};
    if(chosen!=='mine'){
      await reloadLatest();
      if(!current())return {handled:true,saved:false};
      const latest=latestEntity();
      if(latest)target?.acceptLatest?.(latest);
      return {handled:true,saved:false,latest,choice:'latest'};
    }
    try{const result=await retry(entity.revision);return {handled:true,saved:true,result,stale:!current()};}
    catch(retryError){if(!current())return {handled:true,saved:false};documentObject.querySelectorAll('.save-feedback[data-recovery-conflict]').forEach((element)=>element.remove());handleCommandFailure(retryError);throw retryError;}
  }

  function errorHtml(code) {
    if(code==='loading'){
      // A page that the server has yet to find is the one its address names.
      const shown=getApp()?.context().view,view=shown==='notfound'?readAddress(windowObject.location.hash).page:shown;
      if(view==='board')return `<div class="loading-board" role="status" aria-label="Loading Board">${Array.from({length:4},()=>'<div class="loading-column"><div class="skeleton skeleton-heading"></div><div class="skeleton skeleton-card"></div><div class="skeleton skeleton-card"></div></div>').join('')}</div>`;
      if(view==='roadmap')return `<div class="loading-roadmap" role="status" aria-label="Loading Roadmap"><div class="skeleton skeleton-heading"></div>${Array.from({length:3},()=>'<div class="loading-roadmap-row"><div class="skeleton skeleton-heading"></div><div class="skeleton skeleton-card"></div></div>').join('')}</div>`;
      if(view==='task')return '<div class="loading-task" role="status" aria-label="Loading task"><div class="skeleton skeleton-heading"></div><div class="loading-task-columns"><div class="loading-task-main"><div class="skeleton skeleton-card"></div><div class="skeleton skeleton-card"></div></div><div class="loading-task-properties"><div class="skeleton skeleton-heading"></div><div class="skeleton skeleton-heading"></div><div class="skeleton skeleton-heading"></div><div class="skeleton skeleton-heading"></div></div></div></div>';
      return '<div class="loading-state" role="status" aria-label="Loading"><div></div><div></div><div></div><span class="sr-only">Loading</span></div>';
    }
    const variants={404:['Page not found','The page or item may have been removed.'],403:['Access denied','You don’t have permission to view this page.'],500:['Could not load this page','Something went wrong. Please try again.'],503:['Service unavailable','The server is temporarily unavailable.']};
    const [title,copy]=variants[code]??variants[500];
    return `<section class="page-error"><span class="error-code">${escapeHtml(code)}</span><h2>${escapeHtml(title)}</h2><p>${escapeHtml(copy)}</p><div class="error-actions">${['500','503'].includes(code)?`<button class="btn primary" ${UIAction('Recovery.retryLoad')}>Retry</button>`:''}<button class="btn quiet" ${UIAction('nav','board')}>Back to Board</button>${pageReference?`<button class="btn quiet" ${UIAction('Recovery.copyReference')}>Copy error reference</button>`:''}</div></section>`;
  }

  const controller={
    get pageError(){return pageError;},get pageReference(){return pageReference;},get connection(){return visibleConnection();},get expired(){return expired;},
    /**
     * Whether typed text waits for the person's next sign-in: what an editor
     * held when the session ended, or, while no one is signed in, anything
     * else kept for them, such as a draft or a comment that wasn't saved.
     */
    get keepsInput(){return !!resume||!data?.session&&[...unsavedChecks.keys()].some((check)=>check());},
    resumeEditing,keepTyped,
    requestContext,isRevisionConflict,observeResponse,handleRouteError,handleCommandFailure,resolveConflict,sessionExpired,ownsAnswer,
    errorHtml,
    captureEditor:()=>captureOpenEditor(documentObject),
    keepPrompts:keepConflictPrompts,
    restoreEditor:(snapshot)=>restoreOpenEditor(snapshot,documentObject),
    revisionKey:entityKey,expectedRevision,finishRevision,
    interactionPending,refreshFailed,refreshSucceeded,isSavingTask:()=>pendingSaves.size>0,
    sessionActive:(session)=>session?.revokedAt==null,
    ensureOnline(){if(connection()!=='offline')return true;getApp()?.toast('Reconnect before making this change.','error');return false;},
    connectionHtml,
    activateNotice,
    /** Run `listener` each time saving works again after the connection was lost. */
    whenOnline(listener){onlineListeners.add(listener);return ()=>onlineListeners.delete(listener);},
    readFailed,
    readWorked,
    /** Whether read `key` failed and its wait isn't over yet: nothing else should try it sooner. */
    readWaiting(key){const read=failedReads.get(key);return !!read&&now()<read.retryAt;},
    /** Whether read `key` failed last. */
    readFailing(key){return failedReads.has(key);},
    hasUnsavedInput,
    /** A field that saves itself saved its value without losing focus, such as a date saved with Enter. @param {Element} element */
    markSaved(element){rememberCommitted(element);},
    /** Whether one editor, such as a dialog, holds text the person typed. @param {Element} root */
    hasTypedInputIn(root){return hasTypedInput(documentObject,committed,()=>false,[root]);},
    /**
     * Count what `check` reports, such as drafts not saved yet, when someone
     * leaves oneloop. `forget` drops it when its person signs out on purpose.
     * @param {()=>boolean} check @param {()=>void} [forget]
     */
    trackUnsaved(check,forget){unsavedChecks.set(check,forget);return ()=>unsavedChecks.delete(check);},
    /** Count a save or upload that is not a command until it settles. */
    trackWrite(promise){writes++;Promise.resolve(promise).catch(()=>{}).finally(()=>{writes--;});return promise;},
    /** The server runs another version than this page; `build` is that version. */
    buildChanged(build){updatedBuild=true;newBuild=build??null;updateNotice();reloadWhenSafe();},
    reloadClient(){windowObject.location.reload();},
    reconnect,
    // The SSE reconcile event owns the post-reconnect refresh.
    liveConnected(){liveOpen=true;liveAttempt=0;clearTimer(liveTimer);livePaused(null);setConnectivity(apiReachable,true);if(liveLost){liveLost=false;reconnected();}},
    /** A newer tab took this tab's live updates; `resume` takes them back. */
    livePaused,
    liveDisconnected(reconnectLive){
      liveOpen=false;liveLost=true;setConnectivity(apiReachable,false);clearTimer(liveTimer);
      if(typeof reconnectLive==='function'){
        const delay=Math.min(1000*(2**liveAttempt),30_000)*(0.9+random()*0.2);liveAttempt++;
        liveTimer=setTimer(()=>{if(!disposed&&data?.session)reconnectLive();},delay);
      }
    },
    beginRouteLoad,
    clearPageError(){cancelRouteLoading();clearPendingSaves();refreshFailureScope=null;updateNotice();pageError=null;pageReference=null;readWorked('route');},
    retryLoad(){beginRouteLoad();reconcile({background:false}).then((result)=>{cancelRouteLoading();if(!result?.error){pageError=null;renderPreservingEditor();}});},
    copyReference(){if(!pageReference)return;globalThis.navigator?.clipboard?.writeText(pageReference).then(()=>getApp()?.toast('Error reference copied'),()=>getApp()?.toast('Could not copy reference','error'));},
    blockDrag(){if(connection()!=='offline')return false;getApp()?.toast('Move was not saved. Try again.','error');return true;},
    /** Start following the page: focus, input, activity, visibility and the connection. */
    start(){if(!bound){bound=true;scheduleAccessProbe();documentObject.addEventListener('focusin',rememberEditorRevision,true);documentObject.addEventListener('focusout',(event)=>rememberCommitted(event.target),true);windowObject.addEventListener('beforeunload',warnBeforeUnload);for(const type of ['pointerdown','pointermove','keydown','wheel','touchstart'])documentObject.addEventListener(type,noteActivity,{capture:true,passive:true});documentObject.addEventListener('visibilitychange',visibilityChanged);windowObject.addEventListener('pagehide',()=>{leaving=true;});windowObject.addEventListener('pageshow',(event)=>{if(event.persisted){leaving=false;departedAt=-Infinity;reloadWhenSafe();}});scheduleHiddenCheck();windowObject.addEventListener('offline',()=>{connectivityGeneration++;reconnectGeneration++;setConnectivity(false);scheduleReconnect();});windowObject.addEventListener('online',()=>{reconnect(true).then(()=>{if(apiReachable)reconnected();});});sayReloaded();}return controller;},
    /**
     * Someone signed in, or the session ended. A person who signed out on
     * purpose (`signedOut`) isn't told that their session ended. The tab
     * where they did (`here`), whose Sign out warned them, keeps nothing for
     * their next sign-in, neither what an editor held nor what a tracked
     * source keeps, such as drafts. Their other tabs keep it, as when a
     * session ends by itself, though they forget their address.
     * @param {any} session @param {{signedOut?:boolean,here?:boolean}} [change]
     */
    sessionChanged(session,{signedOut=false,here=false}={}){cancelRouteLoading();clearPendingSaves();refreshFailureScope=null;resumeLive=null;liveOpen=false;sessionGeneration++;reconnectGeneration++;clearTimer(reconnectTimer);if(session){if(resume&&resume.userId!==session.userId)resume=null;expired=false;pageError=null;pageReference=null;setConnectivity(online(),liveReachable);scheduleAccessProbe();}else{pendingEditors.clear();clearTimer(accessTimer);if(signedOut){expired=false;if(here){resume=null;for(const forget of unsavedChecks.values())forget?.();}else if(resume)resume=keptAway(resume);}}},
    dispose(){disposed=true;resume=null;cancelRouteLoading();clearPendingSaves();pendingEditors.clear();unsavedChecks.clear();windowObject.removeEventListener('beforeunload',warnBeforeUnload);clearTimer(autoReloadTimer);clearTimer(hiddenCheckTimer);clearTimer(reconnectTimer);clearTimer(liveTimer);clearTimer(accessTimer);},
  };
  return Object.freeze(controller);
}

/**
 * Leave an admin page or dialog after an authoritative refresh shows that the
 * person is no longer an admin, and say why. Nothing typed there can be saved
 * any more, so this never asks first.
 * @param {any} data @param {any} app @param {any} previous the page and dialog shown before the refresh
 */
export function leaveAdminPage(data, app, previous) {
  const person = data.users?.find((user) => user.id === data.session?.userId);
  if (!person || person.admin) return false;
  const page = ['users','storage','settings'].includes(previous?.view), dialog = ['user','project','knowledge','temppw'].includes(previous?.modal?.type);
  if (!page && !dialog) return false;
  if (dialog) app.closeOverlays?.();
  if (page) app.nav('board', { discard: true });
  app.toast?.('You no longer have admin access.', 'info');
  return true;
}

/** Leave an inaccessible project for the Board of the first one after an authoritative metadata refresh, and say why.
 * @param {any} data @param {any} app @param {any} previous @param {string} [name] the project's name before the refresh
 */
export function leaveUnavailableProject(data, app, previous, name) {
  if (!previous?.projectId || !['roadmap','board','task'].includes(previous.view)
      || data.projects.some((project) => project.id === previous.projectId)) return false;
  // Nothing typed there can be saved any more, so this never asks first.
  app.nav('board',{discard:true,projectId:data.projects[0]?.id});
  app.toast?.(name?`You no longer have access to ${name}.`:'You no longer have access to that project.','info');
  return true;
}
