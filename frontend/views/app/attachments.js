// @ts-nocheck: the views are untyped, and tsc reaches them through boot.js.
/* A task's attachments: the list on its page, uploads, order and retention,
   and opening them in the file view. */

import { errorMessage, retryableFailure } from '../../src/app/action-feedback.js';
import { taskAddress } from '../../src/app/address.js';
import { displayText } from '../../src/app/markup.js';
import { UIMotion, taskScroller } from '../../src/app/motion.js';
import { sortable } from '../../src/app/sortable.js';
import {
  byteSize as size, canPreview, closePreview, fileExtension as extension, fileIcons as icons, followFiles,
  forgetPreview, offerNewVersion, previewFile, shownPreview,
} from '../../src/features/files/preview.js';
import { I, UIAction, avatarHtml, clockTime, d, esc, formatInstant, humanShort, instanceDateKey, setHTML } from './format.js';
import { App, D, canReadTask, hasPermission, pageRefused, recovery, runtime, state, taskById, taskTrack, userById } from './model.js';
import { askConfirmation, focusRests, openMenu, pendingConfirmation, restFocus } from './overlays.js';

const maxFile=()=>D.limits.maxAttachmentBytes,maxFiles=()=>D.limits.maxAttachmentsPerTask;
const jobs=[],loading=new Map(),refreshPending=new Map(),retentionPending=new Set(),reorderPending=new Set();
// The attachment lists read from the server, or changed here since. Reading
// a task replaces its object but keeps its list, so the list stays read; a
// task that comes back without its list, as after a Board search, reads it again.
let loaded=new WeakSet(),next=0;
// Tasks whose attachments this account has read. Reading them again, after a
// live update or a refresh replaced the task, is passive: it never keeps an
// idle session open.
let attachmentsRead=new Set();
// Each task's changes made here: how many there were, and how many still wait
// for the server. A read of the files shows only when no change happened while
// it was out and none is waiting; otherwise the files are read again once the
// changes have settled.
const editsHere=new Map();
const edits=taskId=>{let entry=editsHere.get(taskId);if(!entry)editsHere.set(taskId,entry={count:0,waiting:0});return entry;};
/** A change the server confirmed, such as an upload or a deletion. */
const editedHere=taskId=>{edits(taskId).count++;};
/** A change that shows before the server answers; call what it returns once the answer, or a failure, has come. */
function editing(taskId){
  const entry=edits(taskId);entry.count++;entry.waiting++;let settled=false;
  return()=>{if(settled)return;settled=true;entry.count++;entry.waiting--;readAgain(taskId);};
}
/** Read the files once more when the change of `settled` ends, as after a conflict: one read, as the change settles. */
function settleAndRead(taskId,settled){refreshPending.set(taskId,refreshPending.get(taskId)??false);settled();}
/** Read the files again if a read was dropped, once nothing reads them and no change waits. */
function readAgain(taskId){
  if(loading.has(taskId)||edits(taskId).waiting)return;
  const pending=refreshPending.get(taskId);
  if(refreshPending.delete(taskId))loadAttachments(taskId,true,pending);
}
const transport=()=>runtime().transport.api;
/** Whether the person may change `taskId`'s attachments. */
const canEdit=taskId=>hasPermission('manage_board',taskTrack(taskById(taskId))?.projectId);
const escape=value=>esc(displayText(value));
const isAvailable=file=>!file.state||file.state==='available';
const available=task=>(task.attachments||[]).filter(isAvailable);
/** The newest of `files`. IDs grow with time, which orders those of the same second. */
const newest=files=>[...files].sort((a,b)=>b.uploadedAt-a.uploadedAt||(b.id>a.id?1:-1))[0];
/** What the address of `task` calls `file`: its name, or its ID while a newer file has the name. */
const addressName=(task,file)=>newest(available(task).filter(item=>item.name===file.name))?.id===file.id?file.name:file.id;

const serverFile=file=>({id:file.id,name:file.name,size:file.size,type:file.mediaType,previewKind:file.previewKind,checksum:file.checksum,ephemeral:file.isEphemeral,uploadedBy:file.uploadedBy,uploadedAt:file.uploadedAt*1000,lastAccessAt:file.lastAccessedAt*1000,state:file.state,revision:file.revision,url:file.contentUrl||file.downloadUrl,downloadUrl:file.downloadUrl,contentUrl:file.contentUrl,thumbnailUrl:file.thumbnailUrl,sourceUrl:file.sourceUrl,htmlPreviewUrl:file.htmlPreviewUrl});
// A live update replaces task objects, so a reply finds its task again by id.
const sameTask=(taskId,task)=>{const current=taskById(taskId);return current&&(current===task||!!current.internalId&&current.internalId===task.internalId)?current:null;};
/** Give `task` the attachment list `files`, as the server lists it or as changed here. */
function setFiles(task,files){task.attachments=files;loaded.add(files);}
function loadAttachments(taskId,force=false,background=false){
  const api=transport(),task=taskById(taskId);
  if(!task||!force&&loaded.has(task.attachments))return;
  const sessionId=D.session?.id,internalId=task.internalId||taskId;
  background||=attachmentsRead.has(internalId);
  if(loading.has(taskId)){
    if(force)refreshPending.set(taskId,(refreshPending.get(taskId)??true)&&background);
    return loading.get(taskId);
  }
  if(force)loaded.delete(task.attachments);
  const editsBefore=edits(taskId).count;
  // A task detail read can replace its projection while this request is in flight.
  const currentTask=()=>{
    const current=taskById(taskId);
    return current&&D.session?.id===sessionId&&(current.internalId||taskId)===internalId?current:null;
  };
  const request=api.attachments(internalId,{background}).then(result=>{
    const current=currentTask();if(!current)return;
    if(edits(taskId).count!==editsBefore||edits(taskId).waiting){refreshPending.set(taskId,(refreshPending.get(taskId)??true)&&background);return;}
    setFiles(current,(result.items||[]).map(serverFile));attachmentsRead.add(internalId);
    if(shownPreview()?.key===taskId)followShownFile(taskId);else openNamedFile(taskId);
    refreshAttachments(taskId);
  }).catch(error=>{
    const current=currentTask();if(!current)return;
    if([401,403,404].includes(error?.status)){
      current.attachments=[];
      if(shownPreview()?.key===taskId)closePreview();
      refreshAttachments(taskId);
      // Lost access during a live refresh: the page itself says what happened.
      if(background)return;
    }
    App.toast(errorMessage(error,'Attachments could not be loaded.'),'error');
  }).finally(()=>{
    if(loading.get(taskId)!==request)return;
    loading.delete(taskId);
    readAgain(taskId);
  });
  loading.set(taskId,request);
}
/**
 * Keep the file view with the files of its task, which were read again. When
 * the shown file is gone, a newer one with its name took its place, such as
 * the next version of a report, and the view offers that one until the shown
 * file is back, as after an Undo. Without a newer one, it closes and says why.
 */
function followShownFile(taskId){
  const shown=shownPreview(),task=taskById(taskId),file=task.attachments.find(item=>item.id===shown.file.id);
  if(file&&isAvailable(file)){
    if(shown.outdated)previewAttachment(taskId,file.id);
    else{
      const name=addressName(task,file);
      followFiles(available(task),taskAddress(taskId,{file:name}));syncRetention(taskId,file);App.nameFile(name);
    }
    return;
  }
  const newer=newest(available(task).filter(item=>item.name===shown.file.name&&item.uploadedAt>=shown.file.uploadedAt));
  if(newer){offerNewVersion(()=>previewAttachment(taskId,newer.id));App.nameFile(newer.name);return;}
  // A question over the file, such as whether to leave the page, goes with it.
  pendingConfirmation?.close(false,false);closePreview();App.nameFile(null);reportUnavailable(file);
}
/** The files of task `id` that its address names: every file of that name, or the one with that ID. */
const namedFiles=id=>(taskById(id).attachments||[]).filter(file=>[file.name,file.id].includes(state.file));
/** Open the file that the address of task `id` names, once the task's files are read, or say why it can't show. */
function openNamedFile(id){
  if(!state.file||state.view!=='task'||state.taskId!==id)return;
  const files=namedFiles(id),file=newest(files.filter(isAvailable));
  // Someone who went on to something else meanwhile, such as a comment, stays at it.
  if(file&&focusRests()){previewAttachment(id,file.id);return;}
  App.nameFile(null);
  if(!file)reportUnavailable(files[0]);
}
/** Show the file that the address of the open task `id` names now, in place of another one, or none. */
export function showNamedFile(id){
  const file=newest(namedFiles(id).filter(isAvailable));
  if(file){if(file.id!==shownPreview()?.file.id)previewAttachment(id,file.id);return;}
  closePreview();App.namePage();
  // One that the page doesn't list may be new.
  if(state.file){restFocus();loadAttachments(id,true);}
}
/** Say that `file` can't be shown: cleaned up, or no longer among the task's files. */
function reportUnavailable(file){App.toast(...file?.state==='cleaned'?['This temporary file was cleaned up','info']:['This attachment is no longer available','error']);}
/** Read the files of task `id` again, as they changed elsewhere; the open task page shows them. */
export function reloadAttachments(id){loadAttachments(id,true,true);}
/**
 * Load the attachments of task `id` each time its page opens (`opened`), and
 * when the task lost its list, and show its uploads, after its page draws.
 */
export function mountAttachments(id,opened=false){
  followChanges();loadAttachments(id,opened);
  const host=document.querySelector('.upload-list');if(!host)return;
  const zone=host.closest('.task-attachments');if(zone)zone.dataset.uploadTask=id;
  const current=jobs.filter(job=>job.taskId===id);
  // An upload that goes, such as by Dismiss, gives its focus to Upload, as a file does.
  host.querySelectorAll('[data-upload-id]').forEach(el=>{if(current.some(j=>j.id===el.dataset.uploadId))return;const focused=el.contains(document.activeElement);el.remove();if(focused)zone?.querySelector('.attachment-upload')?.focus({preventScroll:true});});
  for(const job of current){let row=host.querySelector(`[data-upload-id="${esc(job.id)}"]`);if(!row){row=document.createElement('div');row.className='upload-row';row.dataset.uploadId=job.id;setHTML(row,'<div class="upload-copy"><span class="upload-name"></span><span class="upload-state"></span><progress max="100"></progress></div><button type="button" class="btn quiet" data-upload-action="cancel">Cancel</button><button type="button" class="btn quiet" data-upload-action="retry">Retry</button><button type="button" class="btn quiet" data-upload-action="remove">Dismiss</button>');host.append(row);UIMotion.enter(row);}
    row.querySelector('.upload-name').textContent=displayText(job.file.name);const status=row.querySelector('.upload-state');status.textContent=job.error||(job.state==='uploading'?`Uploading ${job.progress}%`:job.state==='cancelled'?'Upload cancelled':'Uploaded');status.setAttribute('role',job.state==='error'?'alert':'status');
    const progress=row.querySelector('progress');progress.value=job.progress;progress.hidden=job.state!=='uploading';progress.setAttribute('aria-label',displayText(job.file.name)+' upload');
    const focused=row.contains(document.activeElement)?document.activeElement:null;
    row.querySelector('[data-upload-action="cancel"]').hidden=job.state!=='uploading';row.querySelector('[data-upload-action="retry"]').hidden=!['error','cancelled'].includes(job.state)||job.validation;row.querySelector('[data-upload-action="remove"]').hidden=job.state==='uploading';
    // A control that the upload's new state hides gives its focus to the
    // row's next one, as Cancel does to Retry when the upload fails.
    if(focused?.hidden){const controls=[...row.querySelectorAll('button')],shown=controls.filter(button=>!button.hidden);(shown.find(button=>controls.indexOf(button)>controls.indexOf(focused))??shown[0]??zone?.querySelector('.attachment-upload'))?.focus({preventScroll:true});}
  }
  host.onclick=event=>{const button=event.target.closest('[data-upload-action]');if(!button)return;const job=jobs.find(j=>j.id===button.closest('[data-upload-id]').dataset.uploadId);if(!job)return;const action=button.dataset.uploadAction;if(action==='cancel'){job.cancelled=true;job.state='cancelled';job.reader?.abort();mountAttachments(id);}else if(action==='retry')start(job);else{jobs.splice(jobs.indexOf(job),1);loadAttachments(id,true);mountAttachments(id);}};
}
function reject(job,message,validation=false){job.state='error';job.error=message;job.validation=validation;mountAttachments(job.taskId);}
function start(job){
  const task=taskById(job.taskId);if(!task||!canEdit(job.taskId)||D.session?.userId!==job.owner){reject(job,'You no longer have permission to attach this file.');return;}
  if(available(task).length+jobs.filter(j=>j!==job&&j.taskId===job.taskId&&j.state==='uploading').length>=maxFiles()){reject(job,`A task can have at most ${maxFiles()} available attachments.`,true);return;}
  if(job.file.size>maxFile()){reject(job,`File exceeds ${maxFile()/1024/1024} MB.`,true);return;}
  if(recovery.connection==='offline'){reject(job,'The server is unreachable. Retry when connected.');return;}
  upload(job,task);
}
async function upload(job,task){
  job.cancelled=false;job.state='uploading';job.progress=0;job.error='';job.validation=false;const controller=new AbortController();job.reader={abort:()=>controller.abort()};mountAttachments(job.taskId);
  try{
    // Leaving the page while a file uploads would lose it.
    const sending=transport().uploadAttachment(task.internalId||job.taskId,{file:job.file,ephemeral:job.ephemeral,idempotencyKey:job.idempotencyKey ||= crypto.randomUUID(),signal:controller.signal,onProgress:percent=>{if(job.state==='uploading'&&!job.cancelled){job.progress=percent;mountAttachments(job.taskId);}}});
    recovery.trackWrite(sending);const value=await sending;
    if(job.cancelled)return;const current=sameTask(job.taskId,task);if(!current)throw new Error('The task is no longer available.');
    editedHere(job.taskId);const mapped=serverFile(value),index=(current.attachments||[]).findIndex(file=>file.id===mapped.id);if(index>=0)current.attachments[index]=mapped;else(current.attachments ||= []).push(mapped);
    loaded.add(current.attachments);jobs.splice(jobs.indexOf(job),1);refreshAttachments(job.taskId);App.toast('Attachment added');
  }catch(error){if(job.cancelled)return;reject(job,errorMessage(error,'Upload failed. Please try again.'),error?.status===400&&error?.code==='validation_failed');}
}
function editableAttachment(taskId,fileId,includeCleaned=false){
  const task=taskById(taskId),file=(task?.attachments||[]).find(f=>f.id===fileId&&(!f.state||f.state==='available'||includeCleaned&&f.state==='cleaned'));
  if(!file){App.toast('This attachment is no longer available','error');return null;}
  if(!canEdit(taskId)){App.toast('You no longer have permission to change attachments','error');return null;}
  if(!recovery.ensureOnline())return null;
  return file;
}
function setTemporary(taskId,fileId,value){
  const task=taskById(taskId),file=editableAttachment(taskId,fileId);if(!file)return false;if(retentionPending.has(fileId)){App.toast('This retention change is still being saved.','info');return false;}
  const before=!!file.ephemeral;if(before===!!value)return true;const settled=editing(taskId);file.ephemeral=!!value;syncRetention(taskId,file);
  retentionPending.add(fileId);transport().updateAttachment(fileId,{isEphemeral:!!value,expectedRevision:file.revision}).then(saved=>{const current=sameTask(taskId,task)?.attachments?.find(item=>item.id===fileId);if(!current)return;Object.assign(current,serverFile(saved));syncRetention(taskId,current);App.toast(current.ephemeral?'Attachment marked temporary':'Attachment marked permanent');}).catch(error=>{const current=sameTask(taskId,task)?.attachments?.find(item=>item.id===fileId);if(current){current.ephemeral=before;syncRetention(taskId,current);}if(error?.status===409||error?.uncertain)settleAndRead(taskId,settled);App.toast(errorMessage(error,'Retention could not be changed.'),'error');}).finally(()=>{retentionPending.delete(fileId);settled();});
  return true;
}
// Actions never run in the untrusted preview body, so the preview's switch gets its handler here.
function syncRetention(taskId,file){
  document.querySelectorAll('[data-attachment-id]').forEach(row=>{if(row.dataset.attachmentId===file.id)row.querySelector('.attachment-temporary')?.toggleAttribute('hidden',!file.ephemeral);});
  if(shownPreview()?.file.id===file.id){const toggle=document.querySelector('[data-file-ephemeral]');if(toggle){toggle.setAttribute('aria-checked',String(file.ephemeral));toggle.onclick=()=>setTemporary(taskId,file.id,!file.ephemeral);}const value=document.querySelector('[data-file-retention]');if(value)value.textContent=file.ephemeral?'Temporary':'Permanent';}
}
const retentionSwitch=file=>`<button type="button" class="retention-switch" role="switch" aria-checked="${!!file.ephemeral}" aria-label="Temporary: ${escape(file.name)}" title="Allow this file to be removed when storage is low" data-file-ephemeral>${icons.clock}<span>Temporary</span><span class="retention-track" aria-hidden="true"></span></button>`;
function openAttachment(event,taskId,fileId){
  const file=taskById(taskId)?.attachments?.find(f=>f.id===fileId);
  if(file&&canPreview(file)){event.preventDefault();previewAttachment(taskId,fileId);return false;}
  return download(event,taskId,fileId);
}
const listed=task=>(task.attachments||[]).filter(file=>file.state!=='removed');
/** The button that chooses files: beside the heading or, while there are none, in the place of the first. */
function uploadButton(label,look='btn quiet'){
  const limit=`Up to ${maxFile()/1024/1024} MB, or drop files on the page`;
  return `<button type="button" class="${look} attachment-upload" data-tip="${esc(limit)}" ${UIAction('chooseAttachments')}>${icons.upload}${label}</button>`;
}
function attachmentName(name){
  const dot=name.lastIndexOf('.'),hasExtension=dot>0&&name.length-dot<=13;
  return `<bdi class="attachment-name-base">${escape(hasExtension?name.slice(0,dot):name)}</bdi>${hasExtension?`<bdi class="attachment-name-extension">${escape(name.slice(dot))}</bdi>`:''}`;
}
function attachmentRow(task,file,editable){
  const cleaned=file.state==='cleaned',previewable=!cleaned&&canPreview(file),name=escape(file.name),uploader=userById(file.uploadedBy);
  const image=previewable&&(file.previewKind==='image'||!Object.hasOwn(file,'previewKind')&&['png','jpg','jpeg','webp','gif','avif'].includes(extension(file)))&&file.url;
  // The name is the link, and all of the row that is no control of its own opens with it.
  const title=cleaned?`<span class="attachment-title" data-tip="${escape(file.name)}" data-tip-overflow>${attachmentName(file.name)}</span>`:`<a class="attachment-title" data-tip="${escape(file.name)}" data-tip-overflow aria-label="${name}" href="${escape(previewable?file.contentUrl||file.url:file.downloadUrl||file.url||'#')}" download="${name}" ${UIAction('openAttachment',UIAction.event,task.id,file.id)}>${attachmentName(file.name)}</a>`;
  const state=cleaned?`<span class="attachment-cleaned-status" data-tip="Temporary file removed during storage cleanup">${icons.clock}Cleaned up</span>`:`<span class="attachment-temporary" data-tip="Can be removed when storage is low"${file.ephemeral?'':' hidden'}>${icons.clock}Temporary</span>`;
  const action=editable?`<button type="button" class="row-act attachment-menu-button" aria-label="Actions for ${name}" aria-expanded="false" aria-controls="action-menu" title="File actions" ${UIAction('attachmentMenu',UIAction.event,task.id,file.id)}>${I.more}</button>`
    :cleaned?'':`<a class="row-act file-download" href="${escape(file.downloadUrl||file.url||'#')}" download="${name}" aria-label="Download ${name}" title="Download" ${UIAction('downloadAttachment',UIAction.event,task.id,file.id)}>${icons.download}</a>`;
  return `<article class="doc-row attachment-card${cleaned?' is-cleaned':''}" data-attachment-id="${escape(file.id)}">${editable?`<button type="button" class="row-grip attachment-grip" data-reorder-task="${esc(task.id)}" data-reorder-file="${escape(file.id)}" aria-label="Reorder ${name}" title="Drag to reorder · Arrow keys to move">${icons.grip}</button>`:''}<span class="attachment-thumbnail" aria-hidden="true">${image?`<img src="${escape(file.thumbnailUrl||file.url)}" alt="" loading="lazy">`:icons.document}</span><span class="attachment-identity">${title}${state}</span>${uploader?`<span class="attachment-uploader" data-tip="${esc(uploader.name)}">${avatarHtml(uploader.id,20)}</span>`:'<span class="attachment-uploader"></span>'}<span class="attachment-meta"><span>${size(file.size)}</span>${file.uploadedAt?`<time datetime="${new Date(file.uploadedAt).toISOString()}" data-tip="${esc(formatInstant(file.uploadedAt))}">${shortTime(file.uploadedAt)}</time>`:''}</span>${action}</article>`;
}
/** When a file came: the time of day today, else the date. */
const shortTime=at=>{const day=instanceDateKey(at);return day===instanceDateKey()?clockTime(at):humanShort(d(day));};
function previewAttachment(taskId,fileId){
  if(!D.session||!canReadTask(taskById(taskId))){App.toast('This file is unavailable','error');return;}const task=taskById(taskId),file=task?.attachments?.find(f=>f.id===fileId);
  if(!file||!isAvailable(file)){reportUnavailable(file);return;}
  const editable=canEdit(taskId),name=addressName(task,file);
  const details=`<dt>File name</dt><dd>${escape(file.name)}</dd><dt>Type</dt><dd>${escape(file.name.split('.').pop().toUpperCase())}</dd><dt>Size</dt><dd>${size(file.size)}</dd><dt>Uploaded by</dt><dd>${escape(D.users.find(u=>u.id===file.uploadedBy)?.name||'Unavailable')}</dd><dt>Uploaded</dt><dd>${file.uploadedAt?formatInstant(file.uploadedAt):'Unavailable'}</dd><dt>Retention</dt><dd class="file-retention-control"><span data-file-retention>${file.ephemeral?'Temporary':'Permanent'}</span>${editable?`${retentionSwitch(file)}<span class="retention-help"><button type="button" class="btn icon" aria-label="About temporary files" aria-expanded="false" aria-describedby="retention-help-text">${icons.info}</button><span id="retention-help-text" role="tooltip">Allow this file to be removed when storage is low.</span></span>`:''}</dd>`;
  if(!shownPreview())App.makeWay();
  previewFile({
    file,address:taskAddress(taskId,{file:name}),place:taskId,files:available(task),details,key:taskId,session:()=>D.session,
    stays:()=>state.view==='task'&&state.taskId===taskId&&canReadTask(taskById(taskId))&&!pageRefused(),
    open:id=>previewAttachment(taskId,id),closed:()=>App.nameFile(null),notify:text=>App.toast(text,'info'),download:event=>download(event,taskId,fileId),
  });
  App.nameFile(name);
  if(editable)syncRetention(taskId,file);
}
function download(event,taskId,fileId){const file=taskById(taskId)?.attachments?.find(f=>f.id===fileId);if(!D.session||!canReadTask(taskById(taskId))||!(file?.downloadUrl||file?.url)||file.state&&file.state!=='available'){event.preventDefault();App.toast('File unavailable','error');return false;}return true;}
/** Download a file as a press on a link to it does. */
function saveFile(taskId,file){
  const link=document.createElement('a');link.href=file.downloadUrl||file.url||'#';link.download=file.name;
  link.addEventListener('click',event=>download(event,taskId,file.id));document.body.append(link);link.click();link.remove();
}
// Undo of a deletion, at the revision the deletion left. Every try has the
// same key, so a retry after an unknown result applies once, and a failure
// worth trying again goes to `again`, which offers Undo again.
function restoreAttachment(taskId,task,file,again){
  transport().restoreAttachment(file.id,{expectedRevision:file.revision+1,idempotencyKey:file.restoreKey ||= crypto.randomUUID()}).then(()=>{if(sameTask(taskId,task))loadAttachments(taskId,true);App.toast('Attachment restored');}).catch(error=>{if(sameTask(taskId,task))loadAttachments(taskId,true);const message=errorMessage(error,'Attachment could not be restored.');if(again&&retryableFailure(error))again(message);else App.toast(message,'error');});
}
function reorderAttachment(taskId,fileId,targetId,after=false){
  const file=editableAttachment(taskId,fileId,true),task=taskById(taskId);if(!file||fileId===targetId)return false;if(reorderPending.has(fileId)){App.toast('This attachment is still being reordered.','info');return false;}
  const target=task.attachments.find(f=>f.id===targetId&&f.state!=='removed');if(!target)return false;
  const before=task.attachments.map(f=>f.id),ordered=task.attachments.filter(f=>f.id!==fileId),index=ordered.indexOf(target)+(after?1:0);ordered.splice(index,0,file);
  if(ordered.every((f,i)=>f===task.attachments[i]))return false;
  const settled=editing(taskId);setFiles(task,ordered);
  reorderPending.add(fileId);transport().reorderAttachment(task.internalId||taskId,{attachmentId:fileId,targetId,after,expectedRevision:file.revision,idempotencyKey:crypto.randomUUID()}).then(result=>{const current=sameTask(taskId,task);if(!current)return;setFiles(current,(result.items||[]).map(serverFile));refreshAttachments(taskId);App.toast('Attachment order updated');}).catch(error=>{const current=sameTask(taskId,task);if(current&&current.attachments===ordered){setFiles(current,before.map(id=>ordered.find(f=>f.id===id)).filter(Boolean));refreshAttachments(taskId);}if(error?.status===409||error?.uncertain)settleAndRead(taskId,settled);App.toast(errorMessage(error,'Attachment order could not be updated.'),'error');}).finally(()=>{reorderPending.delete(fileId);settled();});
  refreshAttachments(taskId);
  return true;
}
// A file moves by its grip, with the pointer or the arrow keys.
sortable({
  grip:'#app .task-attachments [data-reorder-file]',row:'[data-attachment-id]',list:'.task-attachments',scroller:taskScroller,
  label:row=>row.querySelector('.attachment-title').textContent,
  ready:handle=>canEdit(handle.dataset.reorderTask),
  move:(handle,target,after)=>reorderAttachment(handle.dataset.reorderTask,handle.dataset.reorderFile,target.dataset.attachmentId,after),
});
const fileDrag=event=>Array.from(event.dataTransfer?.types||[]).includes('Files')||!!event.dataTransfer?.files?.length;
/** Files land anywhere on the page of a task. @returns {HTMLElement|null} */
function dropPage(event){
  const page=event.target.closest?.('.task-page');
  return page?.querySelector('[data-upload-task]')&&!document.getElementById('app')?.inert&&!document.querySelector('.modal,.file-overlay,.confirmation-layer,.peek,.menu')?page:null;
}
const uploadTaskOf=page=>page.querySelector('[data-upload-task]').dataset.uploadTask;
function setDropHighlight(page){
  document.querySelectorAll('.task-page.is-file-dragover').forEach(shown=>{if(shown!==page)shown.classList.remove('is-file-dragover');});
  page?.classList.add('is-file-dragover');
}
const clearDropHighlight=()=>setDropHighlight(null);
document.addEventListener('dragover',event=>{
  if(!fileDrag(event))return;event.preventDefault();event.stopPropagation();
  const page=dropPage(event),allowed=page&&canEdit(uploadTaskOf(page));setDropHighlight(allowed?page:null);
  event.dataTransfer.dropEffect=allowed?'copy':'none';
},true);
// A drag that leaves the window goes to no element. In a browser that never says where it went, the dragover that follows shows the page again.
document.addEventListener('dragleave',event=>{
  if(fileDrag(event)&&!document.querySelector('.task-page')?.contains(event.relatedTarget))clearDropHighlight();
},true);
document.addEventListener('drop',event=>{
  if(!fileDrag(event))return;event.preventDefault();event.stopPropagation();const page=dropPage(event);clearDropHighlight();
  if(!page){App.toast(document.querySelector('.task-page')?'Drop files on the task':'Open a task to attach files','info');return;}
  const taskId=uploadTaskOf(page);
  if(!taskById(taskId)){App.toast('This task is no longer available','error');return;}
  if(!canEdit(taskId)){App.toast('You no longer have permission to upload attachments','error');return;}
  const items=Array.from(event.dataTransfer.items||[]),directories=items.filter(item=>item.kind==='file'&&item.webkitGetAsEntry?.()?.isDirectory);
  if(directories.length)App.toast('Folders are not supported. Drop individual files instead.','error');
  const files=items.some(item=>item.kind==='file')?items.filter(item=>item.kind==='file'&&!directories.includes(item)).map(item=>item.getAsFile()).filter(Boolean):Array.from(event.dataTransfer.files||[]);
  if(files.length)App.attachFiles(taskId,{files,value:''});
  else if(!directories.length)App.toast('Could not read dropped files. Choose files instead.','error');
},true);
document.addEventListener('dragend',clearDropHighlight);window.addEventListener('blur',clearDropHighlight);window.addEventListener('hashchange',clearDropHighlight);

/** The attachments section of `task`'s page. */
export function attachmentsHtml(task,editable){
  const files=listed(task);
  return `<div class="tp-sec task-attachments"><div class="section-heading attachment-heading"><h2>Attachments</h2>${files.length?`<span class="section-count">${files.length}</span>`:''}${editable&&files.length?uploadButton('Upload'):''}</div>
        ${editable ? `<input type="file" id="attIn" multiple hidden ${UIAction.on('change', 'attachFiles', task.id, UIAction.element)}>` : ''}
        ${files.length?`<div class="attachment-list">${files.map(file=>attachmentRow(task,file,editable)).join('')}</div>`:editable?uploadButton('Upload a file','doc-row'):'<div class="attachment-empty">No attachments yet</div>'}<div class="upload-list"></div></div>`;
}
// The kinds of control in the attachments section, by which focus finds its
// control again after the section is drawn again.
const SECTION_CONTROLS=['.attachment-grip','.attachment-title','.file-download','.attachment-menu-button','.attachment-upload','[data-upload-action="cancel"]','[data-upload-action="retry"]','[data-upload-action="remove"]'];
const fileRows=section=>[...section.querySelectorAll('[data-attachment-id]')];
/** The control that has focus in `section`: its kind, and its file's or upload's row. */
function focusedControl(section){
  const active=document.activeElement,control=section?.contains(active)?SECTION_CONTROLS.find(selector=>active.matches(selector)):null;
  if(!control)return null;
  const file=active.closest('[data-attachment-id]');
  return {control,fileId:file?.dataset.attachmentId,index:file?fileRows(section).indexOf(file):-1,uploadId:active.closest('[data-upload-id]')?.dataset.uploadId};
}
/**
 * Give focus back to the same kind of control in the same row of `section`.
 * When its file is gone, the file in its place, else the one before, takes
 * it; when that leaves no row, as when an upload ends, Upload.
 */
function refocusControl(section,focused){
  if(!focused)return;
  const rows=fileRows(section),uploads=[...section.querySelectorAll('[data-upload-id]')];
  const row=focused.fileId?rows.find(item=>item.dataset.attachmentId===focused.fileId)??rows[focused.index]??rows.at(-1):focused.uploadId?uploads.find(item=>item.dataset.uploadId===focused.uploadId):section;
  (row?.querySelector(focused.control)??section.querySelector('.attachment-upload'))?.focus({preventScroll:true});
}
/**
 * Draw the attachments section of the open task again, and its activity, which
 * lists attachment changes. While a press on the page is in progress, such as
 * on a file's name or Add files, it waits for the press to end: replacing the
 * section under the pointer would lose the click. A control that has focus
 * keeps it, such as a file's grip while the server confirms where it moved.
 */
function refreshAttachments(id){
  const context=App.context();if(context.view!=='task'||context.taskId!==id||App.afterPress(refreshShownAttachments))return;
  const template=document.createElement('template');setHTML(template,attachmentsHtml(taskById(id),canEdit(id)));
  const oldAttachments=document.querySelector('.task-attachments'),before=oldAttachments?.getBoundingClientRect().height,rows=UIMotion.rows(oldAttachments,'[data-attachment-id]','data-attachment-id');
  const focused=focusedControl(oldAttachments);
  oldAttachments?.replaceWith(template.content.querySelector('.task-attachments'));
  const nextAttachments=document.querySelector('.task-attachments');UIMotion.height(nextAttachments,before);UIMotion.reflow(nextAttachments,'[data-attachment-id]','data-attachment-id',rows);
  App.refreshTaskActivity(id);mountAttachments(id);
  refocusControl(nextAttachments,focused);
}
function refreshShownAttachments(){const context=App.context();if(context.view==='task')refreshAttachments(context.taskId);}

// Another person signing in and a new projection change what the attachments
// show; live changes to them come through `reloadAttachments`. The first page
// that shows them starts following.
let following=false;
function followChanges(){
  if(following)return;following=true;
  let accountScope=D.session?.id;
  runtime().transport.subscribe(change=>{
    if(change?.type==='auth'&&accountScope!==D.session?.id){clearAccount();accountScope=D.session?.id;}
    if(change?.type==='bootstrap')loaded=new WeakSet();
  });
}
function clearAccount(){jobs.splice(0).forEach(job=>{job.cancelled=true;job.reader?.abort();});loaded=new WeakSet();loading.clear();refreshPending.clear();editsHere.clear();retentionPending.clear();reorderPending.clear();attachmentsRead=new Set();}

Object.assign(App, {
  reorderAttachment,openAttachment,previewAttachment,downloadAttachment:download,setAttachmentTemporary:setTemporary,
  attachmentMenu(event,taskId,fileId){
    const task=taskById(taskId),file=task?.attachments?.find(item=>item.id===fileId);if(!file||!canEdit(taskId))return;
    const at=event.currentTarget.getBoundingClientRect(),kept=isAvailable(file)?[{label:'Download',icon:icons.download,fn:()=>saveFile(taskId,file)},{label:file.ephemeral?'Make permanent':'Make temporary',icon:icons.clock,fn:()=>setTemporary(taskId,fileId,!file.ephemeral)}]:[];
    openMenu([...kept,{label:'Delete',icon:icons.remove,danger:true,fn:()=>App.delAttachment(taskId,task.attachments.indexOf(file))}],at.right,at.bottom+4,{trigger:event.currentTarget});
  },
  delAttachment(id,index){const task=taskById(id),file=task?.attachments?.[index];if(!editableAttachment(id,file?.id,true))return;askConfirmation({title:'Delete attachment?',text:`${displayText(file.name)} will be deleted. You can undo this right after.`,action:'Delete attachment',confirm:()=>{if(!editableAttachment(id,file.id,true))return;if(!sameTask(id,task)){App.toast('This task is no longer available.','error');return;}transport().deleteAttachment(file.id,{expectedRevision:file.revision,idempotencyKey:file.deleteKey ||= crypto.randomUUID()}).then(()=>{const current=sameTask(id,task);if(current){editedHere(id);setFiles(current,current.attachments.filter(item=>item.id!==file.id));}forgetPreview(file.id);if(shownPreview()?.file.id===file.id){closePreview();App.nameFile(null);}refreshAttachments(id);App.offerUndo('Attachment deleted',again=>restoreAttachment(id,task,file,again));}).catch(error=>{if(error?.status===404||error?.status===409||error?.uncertain)loadAttachments(id,true);App.toast(errorMessage(error,'Attachment could not be deleted.'),'error');});}});},
  chooseAttachments(){document.getElementById('attIn')?.click();},
  attachFiles(id,input){if(!canEdit(id)){App.toast('You no longer have permission to upload attachments','error');return;}for(const file of [...input.files]){const job={id:'upload-'+(++next),taskId:id,file,owner:D.session?.userId,ephemeral:false,state:'queued',progress:0};jobs.push(job);start(job);}input.value='';},
});
