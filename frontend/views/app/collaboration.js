// @ts-nocheck: the views are untyped, and tsc reaches them through boot.js.
/* Comments and activity on a task's page, mentions in comments and block
   reasons, and the Inbox. Their reads and saves go through the
   collaboration controller in src/features/collaboration/. */

import { readAddress } from '../../src/app/address.js';
import { UIMotion } from '../../src/app/motion.js';
import { fadeOutRows, placeRows } from '../../src/app/rows.js';
import { mentionFromWire, mentionsToWire as wireMentions } from '../../src/data/wire.js';
import { reloadAttachments } from './attachments.js';
import { multiHtml } from './controls.js';
import { UIAction, ago, avatarHtml, esc, formatInstant, instanceDateKey, previousDate, setHTML } from './format.js';
import {
  App, D, collaborationController, hasPermission, me, recovery, state, taskById, taskTrack,
  userById, visibleProjects,
} from './model.js';
import { askConfirmation, focusRests, openMenu } from './overlays.js';

const id=prefix=>prefix+'-'+(crypto.randomUUID?.()||Date.now()+'-'+Math.random().toString(36).slice(2));
let controller,mention=null;
/** The comment or the block reason that the page still has to go to, as the collaboration controller names it. */
let pendingTarget=null;
let commentEditor=null,blockEditor=null,editorScope=null,commentMode={mode:'comment',target:null},expandedCommentBodies=new Set(),commentResizeObserver=null,commentResizeFrame=0,filter={projects:[],archived:false,unread:false};
let inboxMeta={unreadCount:null,filteredCount:null,nextCursor:null,loaded:false,loading:false,error:false},taskPages=new Map(),renderedUserId=null;
let feedSnapshot=null;
let mountedTaskId=null;
const chronological=(a,b)=>Number(a.ts)-Number(b.ts)||String(a.id??'').localeCompare(String(b.id??''));
const projectOf=t=>D.projects.find(p=>p.id===(t?.projectId||taskTrack(t)?.projectId));
const members=p=>(p?.members||[]).map(m=>userById(m.userId)).filter(u=>u?.active);
const canComment=t=>{const actor=me(),project=projectOf(t);return !!(actor?.active&&project&&(actor.admin||project.members?.some((member)=>member.userId===actor.id)));};
// Only the currently open editors hold input state; nothing is cached for reopening.
const context=()=>commentMode;
const keyFor=(t,c=context())=>JSON.stringify([me()?.id,t.id,c.mode,c.target]);
function editor(t){const key=keyFor(t);if(commentEditor?.key!==key)commentEditor={key,text:'',mentions:[],editorId:id('editor'),interactionId:id('interaction'),revision:null};return commentEditor;}
const legacyMentions=tokens=>(tokens||[]).map(token=>Object.hasOwn(token,'start')?token:mentionFromWire(token));
const hasInvalidMention=(mentions,eligible,saved)=>{const retained=new Set(legacyMentions(saved).map(m=>m.id));return mentions.some(m=>m.id!=='everyone'&&!eligible.has(m.id)&&!retained.has(m.id));};
function blockInputState(t){const key=JSON.stringify([me()?.id,t.id,t.block?.id||'new']);if(blockEditor?.key!==key)blockEditor={key,text:t.block?.reason||'',mentions:structured(legacyMentions(t.block?.mentions))};return blockEditor;}
function beforeRender(next){
 capture();
 if(renderedUserId!==next.userId){taskPages.clear();feedSnapshot=null;inboxMeta={unreadCount:Number.isFinite(D.inboxUnreadCount)?D.inboxUnreadCount:null,filteredCount:null,nextCursor:null,loaded:false,loading:false,error:false};renderedUserId=next.userId;}
 // A kept comment that is still waiting goes when its writer signs out or someone else signs in.
 if(resumedComment&&resumedComment.userId!==next.userId)resumedComment=null;
 const scope=next.userId&&next.view==='task'?JSON.stringify([next.userId,next.projectId,next.taskId]):null;
 if(scope!==editorScope){
  feedSnapshot=null;commentResizeObserver?.disconnect();commentResizeObserver=null;cancelAnimationFrame(commentResizeFrame);commentResizeFrame=0;expandedCommentBodies.clear();
  // A visit goes to the comment that its address names.
  const commentId=scope&&readAddress(location.hash).commentId;pendingTarget=commentId?{commentId}:null;
 }
 if(scope!==editorScope||!scope){commentEditor=null;commentMode={mode:'comment',target:null};}
 editorScope=scope;mountedTaskId=scope?next.taskId:null;
 const block=document.getElementById('block-reason');
 if(!next.userId||next.modal?.type!=='block'||block?.dataset.blockTask!==next.modal.id||block?.dataset.blockOwner!==next.userId)blockEditor=null;
 controller.beforeRender(next);
}
function blockReasonHtml(t){const d=blockInputState(t);return `<textarea class="ctl" id="block-reason" name="reason" data-block-task="${esc(t.id)}" data-block-owner="${esc(me()?.id)}" maxlength="500" placeholder="What is preventing progress? @ to mention" ${UIAction.on('input','blockReasonInput',UIAction.event,t.id)} ${UIAction.on('keydown','commentKey',UIAction.event)}>${esc(d.text)}</textarea><small class="block-mention-hint"></small><div class="block-mention-feedback" role="alert"></div>`;}
function blockHint(t){const el=document.querySelector('.block-mention-hint');if(el)el.textContent=blockInputState(t).mentions.some(m=>m.id==='everyone')?`Notify ${members(projectOf(t)).filter(u=>u.id!==me()?.id).length} project members`:'';}
function blockFeedback(message){const el=document.querySelector('.block-mention-feedback');if(el)el.textContent=message;}
function prepareBlock(t,raw,reason){const d=updateText(t,raw,'block'),eligible=new Set(members(projectOf(t)).map(u=>u.id));
 // The saved reason is the typed text with its ends trimmed, so mentions move left by the leading space only.
 const lead=raw.length-raw.trimStart().length,selected=validTokens(raw,d.mentions).map(m=>({...m,start:m.start-lead,end:m.end-lead}));
 const mentions=validTokens(reason,selected);if(hasInvalidMention(mentions,eligible,t.block?.mentions)){blockFeedback('A mentioned person is no longer an active project member. Remove that mention before saving.');return null;}
 return {mentions:wireMentions(reason,mentions)};
}
function blockText(b){return renderText({text:b.reason,mentions:legacyMentions(b.mentions)});}

function validTokens(text,tokens){let end=-1;return (tokens||[]).filter(m=>Number.isInteger(m.start)&&Number.isInteger(m.end)&&m.start>=0&&m.end<=text.length&&m.start<m.end&&typeof m.label==='string'&&typeof m.id==='string').sort((a,b)=>a.start-b.start).filter(m=>{const before=text.slice(0,m.start),line=before.split('\n').at(-1);if(m.start<end||text.slice(m.start,m.end)!=='@'+m.label||before.split('```').length%2===0||line.split('`').length%2===0||/^\s*>/.test(line))return false;end=m.end;return true;});}
function updateText(t,text,kind='comment'){const d=kind==='block'?blockInputState(t):editor(t),old=d.text;if(kind==='comment'&&old!==text)d.interactionId=id('interaction');let prefix=0,suffix=0;while(prefix<old.length&&prefix<text.length&&old[prefix]===text[prefix])prefix++;while(suffix<old.length-prefix&&suffix<text.length-prefix&&old[old.length-1-suffix]===text[text.length-1-suffix])suffix++;const delta=text.length-old.length;
 d.mentions=(d.mentions||[]).flatMap(m=>m.end<=prefix?[m]:m.start>=old.length-suffix?[{...m,start:m.start+delta,end:m.end+delta}]:[]);d.text=text;d.mentions=validTokens(text,d.mentions);return d;
}
function renderText(c){let out='',pos=0;for(const m of validTokens(c.text,c.mentions)){out+=esc(c.text.slice(pos,m.start));out+=`<span class="comment-mention">${esc(c.text.slice(m.start,m.end))}</span>`;pos=m.end;}return out+esc(c.text.slice(pos));}
function commentBodyKey(c){return `comment-body-${c.id}`;}
function commentBodyHtml(task,c){
 if(c.deleted)return `<div class="cmt-body"><span class="comment-removed">Comment removed</span></div>`;
 const key=commentBodyKey(c),expandedBody=expandedCommentBodies.has(key),bodyId=`${key}-content`;
 return `<section class="comment-reading${expandedBody?'':' is-collapsed'}" data-comment-body-key="${esc(key)}"><div class="description-preview"><div class="cmt-body comment-body-content" id="${esc(bodyId)}" role="group" aria-labelledby="comment-author-${esc(c.id)} comment-time-${esc(c.id)}">${renderText(c)}</div></div><button type="button" class="description-toggle" aria-controls="${esc(bodyId)}" aria-expanded="${expandedBody}" ${UIAction('toggleCommentText',task.id,c.id)} hidden>${expandedBody?'Show less':'Show more'}</button></section>`;
}
// Read, then write, across the entire feed: each read after a write costs a layout.
// Bodies are measured at their natural height, as a fold to zero would shrink the page under the reader.
function sizeCommentBodies(){
 const bodies=[...document.querySelectorAll('.comment-reading')].map(section=>({section,body:section.querySelector('.comment-body-content'),toggle:section.querySelector('.description-toggle')})).filter(item=>item.body&&item.toggle);
 for(const item of bodies){item.expanded=expandedCommentBodies.has(item.section.dataset.commentBodyKey);item.scrollTop=item.body.scrollTop;}
 for(const {body} of bodies){body.style.overflowY='hidden';body.style.height='auto';}
 const heights=bodies.map(({body})=>body.scrollHeight),limit=Math.max(240,Math.round(innerHeight*.8));
 bodies.forEach(({section,body,toggle,expanded},index)=>{
  const fullHeight=heights[index],isLong=fullHeight>240;
  body.style.height=Math.min(fullHeight,expanded?limit:240)+'px';body.style.overflowY=expanded?'auto':'hidden';
  if(isLong&&(!expanded||fullHeight>limit))body.setAttribute('tabindex','0');else body.removeAttribute('tabindex');
  toggle.hidden=!isLong;section.classList.toggle('is-collapsed',isLong&&!expanded);toggle.textContent=expanded?'Show less':'Show more';toggle.setAttribute('aria-expanded',String(expanded));
 });
 for(const {body,expanded,scrollTop} of bodies)body.scrollTop=expanded?scrollTop:0;
}
function mountCommentBodies(){
 cancelAnimationFrame(commentResizeFrame);commentResizeFrame=0;sizeCommentBodies();commentResizeObserver?.disconnect();
 if(typeof ResizeObserver==='undefined')return;
 const widths=new WeakMap();commentResizeObserver=new ResizeObserver(entries=>{let changed=false;for(const {target} of entries){if(widths.get(target)!==target.clientWidth){widths.set(target,target.clientWidth);changed=true;}}if(changed){cancelAnimationFrame(commentResizeFrame);commentResizeFrame=requestAnimationFrame(()=>{commentResizeFrame=0;sizeCommentBodies();});}});
 document.querySelectorAll('.comment-reading').forEach(section=>{widths.set(section,section.clientWidth);commentResizeObserver.observe(section);});
}
function sameMarkup(old,next,outer=false){
 if(!old||!next)return false;
 const current=outer?old.outerHTML:old.innerHTML,expected=outer?next.outerHTML:next.innerHTML;
 if(current===expected)return true;
 const oldClone=old.cloneNode(true),nextClone=next.cloneNode(true);
 for(const clone of [oldClone,nextClone])[clone,...clone.querySelectorAll('*')].forEach(node=>[...node.attributes].forEach(attr=>{if(attr.name.startsWith('on')||/^data-(?:action|args)\b/.test(attr.name))node.removeAttribute(attr.name);}));
 return (outer?oldClone.outerHTML:oldClone.innerHTML)===(outer?nextClone.outerHTML:nextClone.innerHTML);
}
function refreshInbox(meta={}){
 const page=document.querySelector('.inbox-page'),list=page?.querySelector('.inbox-list');if(!list){App.refresh();return;}
 if(meta.append&&meta.items){appendInbox(page,list,meta.items);return;}
 const scroll=page.closest('.content'),scrollTop=scroll?.scrollTop||0,beforeHeight=list.getBoundingClientRect().height,before=UIMotion.rows(list,'[data-inbox-key]','data-inbox-key'),oldRows=new Map([...list.querySelectorAll('[data-notification-id]')].map((el)=>[el.dataset.notificationId,el]));
 const oldKeys=new Map([...list.querySelectorAll('[data-inbox-key]')].map(el=>[el.dataset.inboxKey,el]));list.querySelector('.inbox-exit-layer')?.remove();
 const focused=document.activeElement,focusRow=focused?.closest('[data-notification-id]'),focusIndex=[...oldRows.keys()].indexOf(focusRow?.dataset.notificationId),focusAction=focusRow?[...focusRow.querySelectorAll('.inbox-row-actions button')].indexOf(focused):-1,focusOpen=focused?.classList?.contains('inbox-open'),focusBulk=focused?.closest('.inbox-bulk')?[...page.querySelectorAll('.inbox-bulk button')].indexOf(focused):-1,focusMore=focused?.classList?.contains('inbox-load-more');
 const template=document.createElement('template');setHTML(template,inboxHtml({oldRows}));const next=template.content.querySelector('.inbox-page'),nextList=next.querySelector('.inbox-list'),wanted=new Set([...nextList.querySelectorAll('[data-notification-id]')].map(el=>el.dataset.notificationId));
 const listRect=list.getBoundingClientRect(),viewport=scroll?.getBoundingClientRect(),gone=[...oldRows].filter(([id])=>!wanted.has(id)).map(([id,el])=>[el,before.get('row-'+id)]);
 placeRows(list,[...nextList.children].map((el)=>{const old=oldKeys.get(el.dataset.inboxKey);if(!old)return el;if(el.dataset.sig&&old.dataset.sig===el.dataset.sig)return old;old.className=el.className;if(el.dataset.sig||!sameMarkup(old,el))setHTML(old,el.innerHTML);if(el.dataset.sig)old.dataset.sig=el.dataset.sig;return old;}));
 fadeOutRows(list,gone,{listRect,viewport,height:beforeHeight,className:'inbox-exit-layer'});
 const controls=page.querySelector('.inbox-controls'),newControls=next.querySelector('.inbox-controls');
 for(const selector of ['.seg button','.inbox-unread-filter']){const old=[...controls.querySelectorAll(selector)];newControls.querySelectorAll(selector).forEach((el,i)=>{old[i].className=el.className;old[i].setAttribute('aria-pressed',el.getAttribute('aria-pressed'));old[i].dataset.action=el.dataset.action;old[i].dataset.args=el.dataset.args;});}
 const project=controls.querySelector('[data-filter-key="inboxProjects"]'),newProject=newControls.querySelector('[data-filter-key="inboxProjects"]');setHTML(project,newProject.innerHTML);project.dataset.tip=newProject.dataset.tip;project.className=newProject.className;
 const bulk=page.querySelector('.inbox-bulk'),nextBulk=next.querySelector('.inbox-bulk');if(!sameMarkup(bulk,nextBulk))setHTML(bulk,nextBulk.innerHTML);
 const oldMore=page.querySelector('.inbox-load-more'),more=next.querySelector('.inbox-load-more');if(!sameMarkup(oldMore,more,true)){oldMore?.remove();if(more)page.append(more);}
 const oldNotice=page.querySelector('.inbox-refresh-notice'),newNotice=next.querySelector('.inbox-refresh-notice');if(!(oldNotice&&newNotice&&oldNotice.outerHTML===newNotice.outerHTML)){oldNotice?.remove();if(newNotice)list.before(newNotice);}
 UIMotion.height(list,beforeHeight);if(scroll)scroll.scrollTop=scrollTop;UIMotion.reflow(list,'[data-inbox-key]','data-inbox-key',before);if(!oldKeys.has('empty'))UIMotion.fade(list.querySelector('.inbox-empty'));badge();
 if(focusRow&&focusAction>=0){const row=oldRows.get(focusRow.dataset.notificationId);(row?.isConnected?row.querySelectorAll('.inbox-row-actions button')[focusAction]:[...list.querySelectorAll('[data-notification-id]')][Math.min(focusIndex,wanted.size-1)]?.querySelectorAll('.inbox-row-actions button')[focusAction]||controls.querySelector('.inbox-unread-filter'))?.focus({preventScroll:true});}
 else if(focusOpen){const row=oldRows.get(focusRow?.dataset.notificationId);(row?.isConnected?row:[...list.querySelectorAll('[data-notification-id]')][Math.min(focusIndex,wanted.size-1)])?.querySelector('.inbox-open')?.focus({preventScroll:true});}
 else if(focusBulk>=0){const target=bulk.querySelectorAll('button')[focusBulk];(target&&!target.disabled?target:bulk.querySelector('button:not(:disabled)')||controls.querySelector('.inbox-unread-filter'))?.focus({preventScroll:true});}
 else if(focusMore)page.querySelector('.inbox-load-more')?.focus({preventScroll:true});
}

function inboxBusy(busy){const button=document.querySelector('button.inbox-load-more');if(button){button.disabled=busy;button.setAttribute('aria-busy',String(busy));}}
function appendInbox(page,list,items){
 const lastGroup=list.querySelector('.inbox-group-heading:last-of-type')?.textContent||'';
 const template=document.createElement('template');setHTML(template,inboxHtml({items,lastGroup}));
 const next=template.content.querySelector('.inbox-page'),nextList=next.querySelector('.inbox-list');
 list.querySelector('.inbox-empty')?.remove();
 for(const child of [...nextList.children]){
   if(child.classList.contains('inbox-empty')&&list.querySelector('.inbox-row'))continue;
   const id=child.getAttribute('data-notification-id');
   const existing=id?document.getElementById('inbox-row-'+id):null;
   if(existing){if(existing.dataset.sig!==child.getAttribute('data-sig'))existing.replaceWith(child);}
   else list.append(child);
 }
 const bulk=page.querySelector('.inbox-bulk');setHTML(bulk,next.querySelector('.inbox-bulk').innerHTML);
 const oldMore=page.querySelector('.inbox-load-more'),more=next.querySelector('.inbox-load-more');
 if(oldMore&&more){oldMore.disabled=false;oldMore.setAttribute('aria-busy','false');}
 else {oldMore?.remove();if(more)page.append(more);}
 page.querySelector('.inbox-refresh-notice')?.remove();badge();
}
const inboxWritable=()=>recovery.ensureOnline();
// The exact time shows as a tooltip on hover, focus and tap.
function exactTimeAttributes(value){const exact=esc(formatInstant(value));return `aria-label="${exact}" data-tip="${esc(formatInstant(value))}"`;}
const own=()=>me()?.active?D.notifications:[];
const unread=()=>inboxMeta.unreadCount??own().filter(n=>!n.readAt&&!n.archivedAt).length;
function badge(){const count=unread();document.querySelectorAll('[data-inbox-dot]').forEach(el=>el.hidden=!count);document.querySelectorAll('.inbox-nav').forEach(el=>{el.setAttribute('aria-label','Inbox'+(count?', '+count+' unread':''));el.title='Inbox'+(count?' · '+count+' unread':'');});}
function inboxNav(view){const count=unread();return `<button type="button" class="nav-item inbox-nav ${view==='inbox'?'on':''}" ${view==='inbox'?'aria-current="page"':''} ${UIAction('nav','inbox')} title="Inbox${count?' · '+count+' unread':''}" aria-label="Inbox${count?', '+count+' unread':''}"><svg width="18" height="18" viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><path d="M3 3h12l2 8v4H1v-4L3 3Z" stroke-linejoin="round"/><path d="M1 11h4l1.5 2h5L13 11h4"/></svg><span class="inbox-dot" data-inbox-dot ${count?'':'hidden'}></span></button>`;}
function matching(){return own().filter(n=>!!n.archivedAt===filter.archived&&(!filter.projects.length||filter.projects.includes(n.projectId))&&(!filter.unread||!n.readAt)).sort((a,b)=>b.createdAt-a.createdAt);}
const reasons={'block-mention':'mentioned you in a block reason','block-everyone':'mentioned everyone in a block reason',mention:'mentioned you',everyone:'mentioned everyone',reply:'replied to your comment',assigned:'assigned you a task',blocked:'blocked a task',unblocked:'unblocked a task'};
const inboxIcon=path=>`<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${path}</svg>`;
const inboxIcons={read:inboxIcon('<path d="m3 9 9-6 9 6v11H3V9Zm0 0 9 6 9-6M3 20l6-7m12 7-6-7"/>'),unread:inboxIcon('<rect x="3" y="5" width="18" height="14" rx="2"/><path d="m3 7 9 6 9-6"/>'),archive:inboxIcon('<rect x="3" y="3" width="18" height="4" rx="1"/><path d="M5 7v14h14V7M9 11h6"/>'),restore:inboxIcon('<path d="M4 10a8 8 0 1 1 2 8M4 4v6h6"/>'),inbox:inboxIcon('<path d="M5 4h14l3 10v6H2v-6L5 4Z"/><path d="M2 14h6l2 3h4l2-3h6"/>')};
function inboxHtml({items=null,lastGroup='',oldRows=null}={}){
 const projects=visibleProjects();filter.projects=filter.projects.filter(id=>projects.some(p=>p.id===id));
 const list=matching(),visible=items??(inboxMeta.loaded?list:[]),unreadCount=inboxMeta.loaded?list.filter(n=>!n.readAt).length:0,total=!inboxMeta.loaded?0:inboxMeta.filteredCount??list.length;
 const today=instanceDateKey(),yesterday=previousDate(today);
 const inboxEmpty=!inboxMeta.loaded?(inboxMeta.error?`<div class="page-empty inbox-empty" data-inbox-key="empty" role="alert"><h2>Could not load notifications</h2><button class="btn quiet" ${UIAction('retryInbox')}>Retry</button></div>`:'<div class="page-empty inbox-empty" data-inbox-key="empty" role="status"><div class="skeleton skeleton-heading"></div><div class="skeleton skeleton-card"></div><span class="sr-only">Loading notifications</span></div>'):'';
 const refreshNotice=inboxMeta.loaded&&inboxMeta.error?`<div class="access-note inbox-refresh-notice" role="alert">Could not refresh notifications. <button class="btn quiet" ${UIAction('retryInbox')}>Retry</button></div>`:'';
 const rows=visible.map(n=>{
   const project=projects.find(p=>p.id===n.projectId),task=project?taskById(n.taskId):null,available=!!n.destinationAvailable,actor=userById(n.actorId);
   const excerpt=available?n.excerpt||'':'This item is no longer available';
   const group=instanceDateKey(n.createdAt)===today?'Today':instanceDateKey(n.createdAt)===yesterday?'Yesterday':'Earlier';const heading=group!==lastGroup?`<h2 class="inbox-group-heading" data-inbox-key="group-${esc(group)}">${group}</h2>`:'';lastGroup=group;
   const age=ago(n.createdAt),sig=JSON.stringify([n,available,excerpt,project?.name,task?.title,task?.id,actor?.name,actor?.avatar,age]);
   if(oldRows?.get(n.id)?.dataset.sig===sig)return `${heading}<article data-inbox-key="row-${esc(n.id)}" data-notification-id="${esc(n.id)}" data-sig="${esc(sig)}"></article>`;
   return `${heading}<article id="inbox-row-${esc(n.id)}" data-sig="${esc(sig)}" data-inbox-key="row-${esc(n.id)}" data-notification-id="${esc(n.id)}" class="inbox-row ${n.readAt?'read':'unread'}"><button class="inbox-open" ${UIAction('openNotification',n.id)}><span class="inbox-person">${avatarHtml(n.actorId,32)}${!n.readAt?'<span class="inbox-unread-dot"><span class="sr-only">Unread</span></span>':''}</span><span class="inbox-copy"><span class="inbox-event"><strong>${esc(n.actorName||actor?.name||'Former user')}</strong> ${reasons[n.reason]||'updated a task'}</span><span class="inbox-task-title">${esc(n.taskTitle||task?.title||'Task unavailable')}</span>${excerpt?`<span class="inbox-excerpt">${esc(excerpt)}</span>`:''}</span></button><div class="inbox-row-footer"><span class="inbox-context"><span>${esc(n.projectName||project?.name||'Unavailable project')}</span><span class="inbox-task-key">${esc(available?(n.taskKey||task?.id||n.taskId):'Unavailable')}</span><time class="inbox-time" datetime="${new Date(n.createdAt).toISOString()}" ${exactTimeAttributes(n.createdAt)}>${age}</time></span><div class="inbox-row-actions"><button class="btn quiet" aria-label="Mark notification ${n.readAt?'unread':'read'}" title="Mark ${n.readAt?'unread':'read'}" ${UIAction('setNotificationRead',n.id,!!n.readAt)}>${n.readAt?inboxIcons.unread:inboxIcons.read}<span>Mark ${n.readAt?'unread':'read'}</span></button><button class="btn quiet" aria-label="${n.archivedAt?'Restore':'Archive'} notification" title="${n.archivedAt?'Restore':'Archive'}" ${UIAction('archiveNotification',n.id)}>${n.archivedAt?inboxIcons.restore:inboxIcons.archive}<span>${n.archivedAt?'Restore':'Archive'}</span></button></div></div></article>`;
 }).join('');
 return `<div class="workspace-page inbox-page"><div class="inbox-controls"><div class="seg" role="group" aria-label="Notification view"><button class="${!filter.archived?'on':''}" aria-pressed="${!filter.archived}" ${UIAction('inboxFilter','archived',false)}>Inbox</button><button class="${filter.archived?'on':''}" aria-pressed="${filter.archived}" ${UIAction('inboxFilter','archived',true)}>Archived</button></div><div class="inbox-filter-group">${multiHtml('inboxProjects',{label:'Filter inbox by project',width:200,options:projects.map(p=>({v:p.id,l:p.name})),search:projects.length>6,values:()=>filter.projects,toggle:value=>{const index=filter.projects.indexOf(value);index<0?filter.projects.push(value):filter.projects.splice(index,1);controller.loadInbox(filter);},clear:()=>{filter.projects.length=0;controller.loadInbox(filter);},summary:()=>filter.projects.length===0?'All projects':filter.projects.length===1?projects.find(p=>p.id===filter.projects[0])?.name||'All projects':`${filter.projects.length} projects`})}<button class="btn inbox-unread-filter" aria-pressed="${filter.unread}" ${UIAction('inboxFilter','unread',!filter.unread)}>${inboxIcons.unread}Unread</button></div></div><div class="inbox-bulk"><span>${total} ${total===1?'notification':'notifications'}</span><div><button class="btn" ${!unreadCount?'disabled':''} ${UIAction('inboxBulk','read')}>${inboxIcons.read}Mark ${filter.projects.length||filter.unread?'filtered':'all'} as read</button>${!filter.archived?`<button class="btn" ${!total?'disabled':''} ${UIAction('inboxBulk','archive')}>${inboxIcons.archive}Archive ${filter.projects.length||filter.unread?'filtered':'all'}</button>`:''}</div></div>${refreshNotice}<div class="inbox-list">${rows||inboxEmpty||`<div class="page-empty inbox-empty" data-inbox-key="empty"><span class="inbox-empty-icon">${inboxIcons.inbox}</span><h2>${filter.unread?'No unread notifications':filter.archived?'No archived notifications':'You’re all caught up'}</h2><p>${filter.projects.length?'Nothing here for the selected projects.':filter.archived?'Archived notifications will appear here.':'Mentions, replies and task updates will appear here.'}</p></div>`}</div>${inboxMeta.nextCursor?`<button class="btn quiet inbox-load-more" ${UIAction('moreInbox')}>Load more</button>`:''}</div>`;
}

const commentIcons={reply:inboxIcon('<path d="m9 5-6 6 6 6M3 11h10a7 7 0 0 1 7 7v2"/>'),edit:inboxIcon('<path d="m15 4 5 5M4 20l5-1L21 7a2 2 0 0 0-4-4L5 15l-1 5Z"/>'),remove:inboxIcon('<path d="M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7m4-7v7"/>'),more:inboxIcon('<circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/>')};
// The first line of the comment a reply answers, short enough to read out.
function quotedLine(c){if(c.deleted)return 'Comment removed';const line=c.text.split('\n').find(text=>text.trim())?.trim()??'',chars=[...line];return chars.length>120?chars.slice(0,120).join('')+'…':line;}
// Every comment and reply is one row of a chat, in the order it was written: the
// person's own on the right with no name or picture, everyone else's on the left.
// A reply names the comment it answers inside its bubble.
function commentRow(task,c,allowed=canComment(task)){
 const author=userById(c.who),name=esc(author?.name||c.authorName||c.who),own=c.who===me()?.id,editable=allowed&&(own||me()?.admin),target=c.replyToId?task.comments.find(r=>r.id===c.replyToId):null,editing=editable&&!c.deleted&&commentMode.mode==='edit'&&commentMode.target===c.id,replying=commentMode.mode==='reply'&&commentMode.target===c.id;
 const targetName=target&&esc(userById(target.who)?.name||target.authorName||'Former user');
 // Screen readers hear where the button goes, then the line it quotes.
 const reference=target?`<button type="button" class="reply-reference" aria-label="Go to ${targetName}'s comment" aria-describedby="reply-quote-${esc(c.id)}" ${UIAction('jumpToComment',task.id,target.id)} title="View the original comment"><strong>${targetName}</strong><span id="reply-quote-${esc(c.id)}" dir="auto">${esc(quotedLine(target))}</span></button>`:'';
 const actions=`<div class="comment-actions">${allowed&&!c.deleted?`<button type="button" class="btn quiet reply-action" aria-pressed="${replying}" ${UIAction('replyComment',task.id,c.id)}>${commentIcons.reply}<span>Reply</span></button>`:''}<time id="comment-time-${esc(c.id)}" class="act-time" datetime="${new Date(c.ts).toISOString()}" ${exactTimeAttributes(c.ts)}>${ago(c.ts)}${c.editedAt?' · edited':''}</time>${editable&&!c.deleted?`<button type="button" class="btn icon comment-menu-button" aria-label="Actions for comment by ${name}" aria-expanded="false" aria-controls="action-menu" title="Comment actions" ${UIAction('commentMenu',UIAction.event,task.id,c.id)}>${commentIcons.more}</button>`:''}</div>`;
 return `<div class="comment-row${own?' is-own':''}${editing?' is-editing':''}" data-feed-key="comment-${esc(c.id)}">${own?'':`<span class="comment-avatar" aria-hidden="true">${avatarHtml(c.who,28)}</span>`}<article class="tl-cmt${replying?' is-reply-target':''}" data-comment="${esc(c.id)}" tabindex="-1"><b id="comment-author-${esc(c.id)}" class="${own?'sr-only':'cmt-author'}">${name}</b>${reference}${editing?composerHtml(task,true):commentBodyHtml(task,c)+actions}</article></div>`;
}
function feedHtml(task){const allowed=canComment(task),items=[...(task.activity||[]).map(a=>({...a,kind:'activity'})),...(task.comments||[]).map(c=>({...c,kind:'comment'}))].sort(chronological),{hasMore,commentsFrom}=taskPages.get(task.id)??{};
 // While older comments aren't read, the ones before the first comment read
 // show only as context: comments that replies answer, or one a link leads to.
 // A line under them says that the comments in between aren't loaded.
 const first=commentsFrom?items.findIndex(item=>item.kind==='comment'&&chronological(item,commentsFrom)>=0):-1,gap=items.some((item,index)=>index<first&&item.kind==='comment')?first:-1;
 // A feed key keeps this button across timeline refreshes, so a click that spans a live update still lands.
 return (hasMore?`<button class="btn quiet" data-feed-key="load-older" ${UIAction('loadOlderActivity',task.id)}>Load older activity</button>`:'')+items.map((item,index)=>{
  if(item.kind==='activity')return `<div class="tl-act${/^(attached |deleted attachment: |restored attachment: |made .+ (temporary|permanent)$|Temporary file removed during storage cleanup: )/.test(item.text)?' attachment-activity':''}" ${item.blockId?`data-block-id="${esc(item.blockId)}" tabindex="-1"`:''} data-feed-key="activity-${esc(item.id||item.ts+':'+item.who+':'+item.text)}">${avatarHtml(item.who,16)}<span data-tip="${esc(item.text.replace(/[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g,''))}" data-tip-overflow><b>${esc(userById(item.who)?.name||item.actorName||(item.who==='system'?'System':item.who))}</b> ${esc(item.text.replace(/[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g,''))}</span>${item.actorAppName?`<span class="act-time activity-source">via ${esc(item.actorAppName)}</span>`:''}<time class="act-time" datetime="${new Date(item.ts).toISOString()}" ${exactTimeAttributes(item.ts)}>· ${ago(item.ts)}</time></div>`;
  return (index===gap?'<div class="comment-gap" data-feed-key="comment-gap">Earlier comments aren\'t loaded</div>':'')+commentRow(task,item,allowed);
 }).join('');
}
function composerHtml(task,inline=false){
 if(!canComment(task)||!inline&&commentMode.mode==='edit')return '';
 const c=context(task),d=editor(task),target=task.comments?.find(x=>x.id===c.target),name=userById(target?.who)?.name||target?.authorName||'Former user';
 // Cmd/Ctrl+S saves an edit as Save changes does; a new comment or reply is sent only with Enter.
 return `<div class="cmt-new collaboration-composer${inline?' inline-composer':''}" data-comment-task="${esc(task.id)}" data-comment-owner="${esc(me()?.id)}"${c.mode==='edit'?' data-save-shortcut':''}>${c.mode!=='comment'?`<div class="reply-context"><div class="reply-context-main"><strong>${c.mode==='edit'?commentIcons.edit+'Editing comment':commentIcons.reply+'Replying to '+esc(name)}</strong>${c.mode==='reply'?`<span class="reply-context-quote">${esc(target?.deleted?'Comment removed':target?.text||'')}</span>`:''}</div><button type="button" class="btn quiet" ${UIAction('cancelCommentMode',task.id)}>Cancel</button></div>`:''}<label class="sr-only" for="cmtIn">${c.mode==='edit'?'Edit comment':c.mode==='reply'?'Write a reply':'Write a comment'}</label><textarea id="cmtIn" class="ctl" maxlength="2000" placeholder="${c.mode==='reply'?'Write a reply — @ to mention':'Write a comment — @ to mention'}" ${UIAction.on('input','commentInput',UIAction.event,task.id)} ${UIAction.on('keydown','commentKey',UIAction.event)}>${esc(d.text)}</textarea><div class="comment-feedback" role="status"></div><div class="comment-composer-actions"><button type="button" class="btn primary" ${UIAction('addComment',task.id)}>${c.mode==='edit'?'Save changes':c.mode==='reply'?'Send reply':'Comment'}</button></div><div class="comment-notify-hint"></div></div>`;
}

function feedback(message){const el=document.querySelector('.comment-feedback');if(el)el.textContent=message;}
const canBoardTask=t=>hasPermission('manage_board',taskTrack(t)?.projectId);
/**
 * Change the chat above the comment box with `change`. A box being written in
 * that shows keeps its place on screen, as in a chat: the rows above it move
 * up instead of pushing it down. Returns whether it held the box there.
 */
function holdComposer(change){
 const box=document.activeElement?.closest?.('.comment-composer-home'),panel=box?.closest('.task-page'),view=panel?.getBoundingClientRect(),place=box?.getBoundingClientRect();
 change();
 if(!view||!box.isConnected||place.top>=view.bottom||place.bottom<=view.top)return false;
 panel.scrollTop+=box.getBoundingClientRect().top-place.top;return true;
}
/** Draw the open task's comments again, and with `composer` its comment box. */
function redrawComments(taskId,composer=false){
 if(state.view!=='task'||state.taskId!==taskId)return;
 const task=taskById(taskId),timeline=document.querySelector('.task-page .timeline'),before=timeline?.getBoundingClientRect().height,rows=UIMotion.rows(timeline,'[data-comment]','data-comment');
 if(timeline){if(!holdComposer(()=>setHTML(timeline,feedHtml(task))))UIMotion.height(timeline,before);UIMotion.reflow(timeline,'[data-comment]','data-comment',rows);}
 if(composer){const home=document.querySelector('.comment-composer-home');if(home)setHTML(home,composerHtml(task));UIMotion.enter(document.querySelector('.collaboration-composer .reply-context'));}
}
function refreshComments(task,composer=false){redrawComments(task.id,composer);mount();}
function taskFeedState(id){return taskPages.get(id)||{loaded:false,loading:true,error:false};}
// Retain one serialization for the mounted task; metadata does not duplicate the feed.
function feedSnapshotFor(task,meta=taskFeedState(task.id)){
 return {taskId:task.id,data:JSON.stringify([task.comments,task.activity,commentMode.mode,commentMode.target]),meta:JSON.stringify([meta.loaded,meta.loading,meta.error,meta.hasMore,meta.commentsFrom])};
}
function scrollWithinTask(el,center=false){
 const panel=el?.closest('.task-page');if(!panel)return;
 const item=el.getBoundingClientRect(),viewport=panel.getBoundingClientRect();
 const offset=center?(panel.clientHeight-item.height)/2:item.top<viewport.top?0:item.bottom>viewport.bottom?panel.clientHeight-item.height:null;
 if(offset===null)return;
 const top=Math.max(0,Math.min(panel.scrollHeight-panel.clientHeight,panel.scrollTop+item.top-viewport.top-offset));
 panel.scrollTo?.({top,behavior:UIMotion.reduced()?'auto':'smooth'});
}
function setMode(taskId,mode,target){const t=taskById(taskId);if(!t||!canComment(t))return;if(commentMode.mode===mode&&commentMode.target===target){const input=document.getElementById('cmtIn');input?.focus({preventScroll:true});scrollWithinTask(input?.closest('.collaboration-composer')||input);return;}capture();const c=t.comments.find(c=>c.id===target);if(target&&(!c||c.deleted))return;if(mode==='edit'&&(c.who!==me().id&&!me().admin))return;commentMode={mode,target};commentEditor=null;if(mode==='edit')Object.assign(editor(t),{text:c.text,mentions:structured(c.mentions),revision:c.revision});refreshComments(t,true);const input=document.getElementById('cmtIn');input?.focus({preventScroll:true});scrollWithinTask(input?.closest('.collaboration-composer')||input);}
const structured=v=>JSON.parse(JSON.stringify(v||[]));
function closeMentions(silent=false){const panel=document.querySelector('.mention-picker');if(panel&&!silent)UIMotion.exit(panel);panel?.remove();const input=mention?.input;input?.removeAttribute('aria-controls');input?.removeAttribute('aria-activedescendant');mention=null;}
function pickMention(index){if(!mention)return;const {taskId,start,end,options,input,kind}=mention,option=options[index],task=taskById(taskId);if(!option||!task||!input?.isConnected)return;const value=input.value.slice(0,start)+'@'+option.label+' '+input.value.slice(end);if(value.length>input.maxLength){(kind==='block'?blockFeedback:feedback)(`The ${kind==='block'?'reason':'comment'} is too long to add this mention.`);closeMentions();return;}const d=updateText(task,value,kind);d.mentions.push({start,end:start+option.label.length+1,id:option.id,label:option.label});input.value=value;const caret=start+option.label.length+2;closeMentions();input.focus();input.setSelectionRange(caret,caret);if(kind==='block')blockHint(task);else notifyHint(task);}
function paintMentions(){const panel=document.querySelector('.mention-picker');if(!panel||!mention)return;setHTML(panel,mention.options.map((o,i)=>`<button type="button" role="option" aria-selected="${i===mention.index}" id="mention-choice-${esc(i)}" data-mention-index="${esc(i)}"><strong>${esc(o.label==='everyone'?'@everyone':o.name)}</strong><small>${o.id==='everyone'?'All active project members':'@'+esc(o.label)}</small></button>`).join(''));panel.querySelectorAll('button').forEach((b,i)=>{b.onpointerdown=e=>e.preventDefault();b.onclick=()=>pickMention(i);});mention.input?.setAttribute('aria-activedescendant','mention-choice-'+mention.index);}
function suggest(input,task,kind='comment'){const before=input.value.slice(0,input.selectionStart),line=before.split('\n').at(-1),match=before.match(/(?:^|\s)@([a-z0-9._-]*)$/i);if(!match||before.split('```').length%2===0||line.split('`').length%2===0||/^\s*>/.test(line)){closeMentions();return;}const q=match[1].toLowerCase(),options=[{id:'everyone',label:'everyone',name:'Everyone'},...members(projectOf(task)).map(u=>({id:u.id,label:u.username||u.id,name:u.name}))].filter(o=>o.label.toLowerCase().includes(q)||o.name.toLowerCase().includes(q)).sort((a,b)=>Number(b.label.toLowerCase().startsWith(q))-Number(a.label.toLowerCase().startsWith(q)));if(!options.length){closeMentions();return;}
 const replacing=!!document.querySelector('.mention-picker');closeMentions(true);mention={input,kind,taskId:task.id,start:input.selectionStart-q.length-1,end:input.selectionStart,options,index:0};const el=document.createElement('div');el.className='mention-picker';el.id='mention-picker';el.setAttribute('role','listbox');el.setAttribute('aria-label','Mention project members');document.body.append(el);input.setAttribute('aria-controls',el.id);paintMentions();const r=input.getBoundingClientRect();el.style.width=Math.min(320,innerWidth-16)+'px';el.style.left=Math.max(8,Math.min(r.left,innerWidth-el.offsetWidth-8))+'px';el.style.top=Math.max(8,r.bottom+el.offsetHeight+8<innerHeight?r.bottom+6:r.top-el.offsetHeight-6)+'px';if(!replacing)UIMotion.enter(el);
}
function notifyHint(task){const el=document.querySelector('.comment-notify-hint');if(!el)return;const d=editor(task);el.textContent=d.mentions.some(m=>m.id==='everyone')?`Notify ${members(projectOf(task)).filter(u=>u.id!==me()?.id).length} project members`:'';}
function capture(){const input=document.getElementById('cmtIn'),task=taskById(input?.closest('[data-comment-task]')?.dataset.commentTask);if(input&&task&&input.closest('[data-comment-task]').dataset.commentOwner===me()?.id&&canComment(task))updateText(task,input.value);const block=document.getElementById('block-reason'),blockedTask=taskById(block?.dataset.blockTask);if(block&&!block.dataset.blockSaved&&blockedTask&&block.dataset.blockOwner===me()?.id&&canBoardTask(blockedTask))updateText(blockedTask,block.value,'block');}
function currentCommentInput(submitted){
 capture();
 const input=document.getElementById('cmtIn');
 return commentEditor?.editorId===submitted.editorId&&commentEditor?.interactionId===submitted.interactionId&&input?.closest('[data-comment-task]')?.dataset.commentTask===submitted.task.id?input:null;
}
function savedComment(task,c,mode,changed,submitted=null){
 capture();
 // The person writes something else by now: their next edit, a new comment
 // or a reply elsewhere. It stays as it is. Unless an edit is open in the
 // list, what they write is in the box at the foot, outside the list, so
 // the list shows this comment at once.
 const elsewhere=submitted&&(mode==='edit'?commentEditor?.interactionId!==submitted.interactionId:!!commentEditor?.text||commentMode.mode!==mode||(commentMode.target??null)!==(submitted.targetId??null));
 if(elsewhere){if(commentMode.mode!=='edit')refreshComments(task);if(changed)App.toast(mode==='edit'?'Comment updated':mode==='reply'?'Reply added':'Comment added');return;}
 commentEditor=null;commentMode={mode:'comment',target:null};closeMentions();refreshComments(task,true);if(changed)App.toast(mode==='edit'?'Comment updated':mode==='reply'?'Reply added':'Comment added');const focus=mode==='comment'?document.getElementById('cmtIn'):[...document.querySelectorAll('[data-comment]')].find(el=>el.dataset.comment===c.id);if(focus&&mode!=='comment'){focus.classList.add('comment-save-focus');focus.addEventListener('blur',()=>focus.classList.remove('comment-save-focus'),{once:true});}focus?.focus({preventScroll:true});scrollWithinTask(mode==='comment'?focus?.closest('.collaboration-composer')||focus:focus);
}
function post(taskId){const task=taskById(taskId);if(!task||!canComment(task)){feedback('You must be an active project member to comment.');return false;}if(!recovery.ensureOnline())return false;capture();const cxt=context(task),d=editor(task),text=d.text;if(!text.trim()){if(!commentsOnTheirWay(task))feedback('Write a comment first.');return false;}if(text.length>2000){feedback('Comments are limited to 2,000 characters.');return false;}
 const existing=cxt.mode==='edit'?task.comments.find(c=>c.id===cxt.target):null,target=cxt.mode==='reply'?task.comments.find(c=>c.id===cxt.target):null;
 if(cxt.mode==='edit'&&(!existing||existing.deleted||existing.who!==me().id&&!me().admin)||cxt.mode==='reply'&&(!target||target.deleted)){feedback('That comment is no longer available.');return false;}
 const selected=validTokens(text,d.mentions),eligible=new Set(members(projectOf(task)).map(u=>u.id));if(hasInvalidMention(selected,eligible,existing?.mentions)){feedback('A mentioned person is no longer an active project member. Remove that mention before sending.');return false;}
 // A new comment or reply leaves the box at once: what is typed next is a
 // new one, never joined to this one or sent with it again. It comes back
 // if it can't be sent. An edit stays until it is saved.
 const interaction=d.interactionId,leaves=!existing,pending={userId:me()?.id,taskId:task.id,mode:cxt.mode,target:cxt.target,text,mentions:structured(selected),revision:d.revision,interactionId:interaction,leaves};
 sendingComments.set(interaction,pending);if(leaves)emptyComposer(task);
 Promise.resolve(controller.saveComment({task,mode:cxt.mode,targetId:target?.id||null,commentId:existing?.id||null,revision:d.revision,text,mentions:selected,editorId:d.editorId,interactionId:interaction,unsent:(error)=>{if(leaves)returnUnsent(pending,error);}})).catch(()=>{}).finally(()=>sendingComments.delete(interaction));return false;
}
// A comment being written when the session ended, kept for the same person's next sign-in.
let resumedComment=null;
// The texts being sent, by their interaction: typing more starts a new one.
// A new comment or reply on its way `leaves` the box.
const sendingComments=new Map();
// New comments and replies that weren't saved, kept for their writer until
// the box on their task page is empty, or until they sign out in this tab.
// Each keeps its interaction, so sending it again after an unknown result
// can't add it twice.
const unsentComments=[];
/** Whether a new comment from this person on `task` is on its way. */
const commentsOnTheirWay=task=>[...sendingComments.values()].some(item=>item.leaves&&item.taskId===task.id&&item.userId===me()?.id);
/** One draft from a comment that wasn't sent and the text typed after it. */
function joined(first,second){const shift=first.text.length+2;return {text:`${first.text}\n\n${second.text}`,mentions:[...structured(first.mentions),...structured(second.mentions).map(m=>({...m,start:m.start+shift,end:m.end+shift}))]};}
// Empty the box after its comment was sent, in the same mode, so what is
// typed next is a new comment.
function emptyComposer(task){
 commentEditor=null;editor(task);
 const input=document.getElementById('cmtIn');if(input)input.value='';
 closeMentions();feedback('');notifyHint(task);
}
/**
 * A new comment or reply wasn't saved. After a refusal nothing was saved,
 * so with its task page open it goes back in the box, ahead of anything
 * typed since. After an unknown result it may be saved already, so it is
 * never joined to other text: like a comment whose page is closed, it
 * waits, with its interaction, until the box on its page is empty.
 */
function returnUnsent(pending,error){
 // Its writer signed out in this tab while it was on its way, so it goes too.
 if(!sendingComments.delete(pending.interactionId))return;
 const task=taskById(pending.taskId),host=document.querySelector('[data-comment-task]');
 if(task&&me()?.id===pending.userId&&mountedTaskId===task.id&&canComment(task)&&host?.dataset.commentTask===task.id){
  capture();
  if(commentEditor?.text&&!error?.uncertain){
   const current=commentEditor,merged=joined(pending,current),shift=merged.text.length-current.text.length,input=document.getElementById('cmtIn');
   Object.assign(current,{text:merged.text,mentions:validTokens(merged.text,merged.mentions),interactionId:id('interaction')});
   if(input){const focused=document.activeElement===input,start=input.selectionStart,end=input.selectionEnd;input.value=merged.text;if(focused)input.setSelectionRange(start+shift,end+shift);}
   notifyHint(task);return;
  }
 }
 unsentComments.push(pending);returnComments();
}
/** Put the oldest comment that wasn't saved back, alone, once the box on its task page is empty. */
function returnComments(){
 const userId=me()?.id;if(!userId||!unsentComments.length)return;
 // Anyone else never sees them.
 for(let index=unsentComments.length-1;index>=0;index--)if(unsentComments[index].userId!==userId)unsentComments.splice(index,1);
 const host=document.querySelector('[data-comment-task]'),task=taskById(host?.dataset.commentTask);
 if(!task||mountedTaskId!==task.id||!canComment(task)||host.dataset.commentOwner!==userId)return;
 capture();if(commentEditor?.text)return;
 const index=unsentComments.findIndex(item=>item.taskId===task.id);if(index<0)return;
 const [pending]=unsentComments.splice(index,1),input=document.getElementById('cmtIn');
 const target=pending.target?task.comments?.find(c=>c.id===pending.target):null,keep=pending.mode==='comment'||!!target&&!target.deleted;
 const mode=keep?{mode:pending.mode,target:pending.target}:{mode:'comment',target:null},moved=commentMode.mode!==mode.mode||commentMode.target!==mode.target;
 commentMode=mode;commentEditor=null;
 Object.assign(editor(task),{text:pending.text,mentions:validTokens(pending.text,pending.mentions),interactionId:pending.interactionId});
 if(moved)refreshComments(task,true);else if(input){input.value=pending.text;notifyHint(task);}
}
/**
 * The comment text the person typed and hasn't sent; an edit counts once it
 * differs from the saved comment. `sending` says the text is on its way. A
 * new comment that left the box is not here: if it isn't saved, it comes
 * back by itself.
 */
function commentDraft(){
 capture();
 const host=document.querySelector('[data-comment-task]'),task=taskById(host?.dataset.commentTask);
 if(!task||!commentEditor?.text.trim()||host.dataset.commentOwner!==me()?.id)return null;
 if(commentMode.mode==='edit'&&commentEditor.text===task.comments?.find(c=>c.id===commentMode.target)?.text)return null;
 return {userId:me()?.id,taskId:task.id,mode:commentMode.mode,target:commentMode.target,text:commentEditor.text,mentions:structured(commentEditor.mentions),revision:commentEditor.revision,sending:sendingComments.has(commentEditor.interactionId)};
}
// Put a kept comment back once its task page shows; a reply or an edit waits for
// its comment, and becomes a new comment when that comment is gone. Only the
// person who wrote it gets it back.
function resumeComment(){
 if(resumedComment&&resumedComment.userId!==me()?.id)resumedComment=null;
 const draft=resumedComment,task=draft&&taskById(draft.taskId);
 if(!task||state.view!=='task'||mountedTaskId!==task.id||!canComment(task)||!document.querySelector('[data-comment-task]'))return;
 const target=draft.target?task.comments?.find(c=>c.id===draft.target):null;
 if(draft.target&&!target&&!taskFeedState(task.id).loaded)return;
 resumedComment=null;
 const keep=target&&!target.deleted&&(draft.mode==='reply'||target.who===me()?.id||me()?.admin);
 commentMode=keep?{mode:draft.mode,target:draft.target}:{mode:'comment',target:null};commentEditor=null;
 Object.assign(editor(task),{text:draft.text,mentions:validTokens(draft.text,draft.mentions),revision:keep&&draft.mode==='edit'?draft.revision:null});
 refreshComments(task,true);
 const input=document.getElementById('cmtIn');if(input){input.focus({preventScroll:true});input.setSelectionRange(input.value.length,input.value.length);scrollWithinTask(input.closest('.collaboration-composer')||input);}
}
function mount(updateSnapshot=true){badge();mountCommentBodies();if(mention&&!mention.input.isConnected)closeMentions();const blockInput=document.getElementById('block-reason'),blockTask=taskById(blockInput?.dataset.blockTask);if(blockTask)blockHint(blockTask);const host=document.querySelector('[data-comment-task]'),task=taskById(host?.dataset.commentTask);if(task)notifyHint(task);if(updateSnapshot)feedSnapshot=task?feedSnapshotFor(task):null;controller.mount({view:state.view,taskId:task?.id,target:pendingTarget});
 if(pendingTarget)reachTarget();
 if(resumedComment)resumeComment();
 returnComments();
}
const findRow=({commentId,blockId})=>[...document.querySelectorAll(blockId?'[data-block-id]':'[data-comment]')].find(el=>blockId?el.dataset.blockId===blockId:el.dataset.comment===commentId);
/** Scroll to a row of the feed, flash it and give it focus. */
function goToRow(el){
 // Taken off and put back, so the flash plays again when the same row is chosen twice.
 el.classList.remove('comment-highlight');void el.offsetWidth;el.classList.add('comment-highlight');el.focus({preventScroll:true});scrollWithinTask(el,true);
}
/** Go to the target once the page has it, unless the person is at something else by then. */
function reachTarget(){
 const el=findRow(pendingTarget);if(!el)return;
 pendingTarget=null;if(focusRests())goToRow(el);
}
/** Go to a comment or a block reason on the open task's page, which reads one it doesn't have yet. */
function showTarget(target){
 pendingTarget=target;
 // After a failed read the page reads again only when someone asks, as here.
 if(!findRow(target)&&taskFeedState(state.taskId).error)retryTaskPage(state.taskId);else mount(false);
}
/** Retry the open task's comments and activity, with what the page still has to go to. */
export function retryTaskPage(id){return controller.loadTaskPage(id,pendingTarget);}
export {beforeRender as beforeCollaborationRender,blockReasonHtml,blockText,composerHtml,feedHtml,holdComposer,inboxHtml,inboxNav,mount as mountCollaboration,sizeCommentBodies,taskFeedState};

// Leaving oneloop would lose comments kept for an empty box. While no one
// is signed in, that is any of them, and any comment still on its way when
// the session ended, which comes back if it isn't saved.
recovery.trackUnsaved(()=>{const userId=me()?.id;return unsentComments.some(item=>!userId||item.userId===userId)||!userId&&[...sendingComments.values()].some(item=>item.leaves);},()=>{unsentComments.length=0;sendingComments.clear();});
Object.assign(App,{
 prepareBlock,
 closeMentions,
 loadOlderActivity:(taskId)=>controller.moreTask(taskId),
 commentDraft,restoreCommentDraft(draft){resumedComment=draft;mount(false);},
 addComment:post,replyComment:(taskId,target)=>setMode(taskId,'reply',target),editComment:(taskId,target)=>setMode(taskId,'edit',target),
 toggleCommentText(taskId,commentId){const comment=taskById(taskId)?.comments?.find(item=>item.id===commentId);if(!comment||comment.deleted)return;const key=commentBodyKey(comment),body=document.getElementById(`${key}-content`),before=body?.getBoundingClientRect().height;expandedCommentBodies.has(key)?expandedCommentBodies.delete(key):expandedCommentBodies.add(key);sizeCommentBodies();UIMotion.height(body,before);},
 cancelCommentMode(taskId){const task=taskById(taskId),previous=commentMode;commentEditor=null;commentMode={mode:'comment',target:null};refreshComments(task,true);
  // An edit ends in place, on its comment's menu; a reply ends in the box at the foot, where it was written.
  const row=previous.mode==='edit'?[...document.querySelectorAll('[data-comment]')].find(el=>el.dataset.comment===previous.target):null,focus=row?.querySelector('.comment-menu-button')||document.getElementById('cmtIn');focus?.focus({preventScroll:true});scrollWithinTask(focus?.closest('.collaboration-composer')||focus);},
 commentMenu(ev,taskId,commentId){const task=taskById(taskId),comment=task?.comments.find(c=>c.id===commentId);if(!comment||comment.deleted||!canComment(task)||comment.who!==me()?.id&&!me()?.admin)return;const r=ev.currentTarget.getBoundingClientRect();openMenu([{label:'Edit',icon:commentIcons.edit,fn:()=>{App.closeOverlays();setMode(taskId,'edit',commentId);}},{label:'Delete',icon:commentIcons.remove,danger:true,fn:()=>{App.closeOverlays();App.deleteComment(taskId,commentId);}}],r.right,r.bottom+4,{commentId,trigger:ev.currentTarget});},
 jumpToComment(taskId,commentId){const el=taskById(taskId)?.comments.some(c=>c.id===commentId)&&findRow({commentId});if(el)goToRow(el);},
 /** Go to the comment that an address names on the open task's page. */
 showComment(commentId){showTarget({commentId});},
 deleteComment(taskId,commentId){const task=taskById(taskId),c=task?.comments?.find(c=>c.id===commentId);if(!task||!c||c.deleted){App.toast('This comment is no longer available','error');return;}if(!canComment(task)||c.who!==me().id&&!me().admin){App.toast('You no longer have permission to delete this comment','error');return;}askConfirmation({title:'Delete comment?',text:'Replies will remain. You can undo this right after.',action:'Delete comment',confirm:()=>{if(taskById(taskId)!==task||c.deleted){App.toast('This comment is no longer available','error');return;}if(!canComment(task)||c.who!==me().id&&!me().admin){App.toast('You no longer have permission to delete this comment','error');return;}controller.deleteComment({task,comment:c});}});},
 delComment(taskId,index){const c=taskById(taskId)?.comments?.[index];if(c)App.deleteComment(taskId,c.id);},
 blockReasonInput(ev,taskId){const task=taskById(taskId);if(!task||!canBoardTask(task))return;updateText(task,ev.currentTarget.value,'block');blockFeedback('');suggest(ev.currentTarget,task,'block');blockHint(task);},
 commentInput(ev,taskId){const task=taskById(taskId);if(!task)return;updateText(task,ev.currentTarget.value);feedback('');suggest(ev.currentTarget,task);notifyHint(task);},
 commentKey(ev){
   if(ev.defaultPrevented||ev.isComposing||ev.keyCode===229)return;
   if(ev.key==='Enter'&&ev.repeat){ev.preventDefault();return;}
   if(mention&&mention.input===ev.currentTarget){
     if(ev.key==='Escape'){ev.preventDefault();ev.stopPropagation();closeMentions();}
     else if(['ArrowDown','ArrowUp'].includes(ev.key)){ev.preventDefault();mention.index=(mention.index+(ev.key==='ArrowDown'?1:-1)+mention.options.length)%mention.options.length;paintMentions();}
     else if(ev.key==='Enter'&&ev.shiftKey){closeMentions();}
     else if(['Enter','Tab'].includes(ev.key)){ev.preventDefault();pickMention(mention.index);}
     return;
   }
   const actionForm=ev.currentTarget.closest('form[data-block-action]');
   if(actionForm&&ev.key==='Enter'&&!ev.shiftKey&&!ev.altKey){ev.preventDefault();const submit=actionForm.querySelector('button[type="submit"],button:not([type])');if(!submit?.disabled)actionForm.requestSubmit();return;}
   const composer=ev.currentTarget.closest('.collaboration-composer');
   if(composer&&ev.key==='Escape'&&commentMode.mode!=='comment'){ev.preventDefault();ev.stopPropagation();App.cancelCommentMode(composer.dataset.commentTask);return;}
   if(!composer||ev.key!=='Enter'||ev.shiftKey||ev.altKey)return;
   ev.preventDefault();
   App.addComment(composer.dataset.commentTask);
 },

 inboxFilter(name,value){if(!['projects','archived','unread'].includes(name))return;if(name==='projects'){if(!Array.isArray(value))return;filter.projects=[...new Set(value)].filter(id=>visibleProjects().some(p=>p.id===id));}else {if(filter[name]===value)return;filter[name]=value;}inboxMeta.loaded=false;controller.loadInbox(filter);},
 retryInbox(){return controller.loadInbox(filter);},
 moreInbox(){controller.moreInbox(filter);},
 setNotificationRead(id,unread){if(!inboxWritable())return;const n=own().find(n=>n.id===id);if(n)controller.setRead(id,unread);},
 archiveNotification(id){if(!inboxWritable())return;const n=own().find(n=>n.id===id);if(n)controller.setArchived(id,!!n.archivedAt);},
 inboxBulk(action){if(!['read','archive'].includes(action)||action==='archive'&&filter.archived||!inboxWritable())return;controller.bulk(action,filter);},
 openNotification(id){const n=own().find(n=>n.id===id);if(n)controller.openNotification(n);}
});
window.addEventListener('hashchange',closeMentions);
document.addEventListener('pointerdown',e=>{if(mention&&!e.target.closest('.mention-picker')&&e.target!==mention.input)closeMentions();});
document.addEventListener('scroll',e=>{if(mention&&!e.target.closest?.('.mention-picker'))closeMentions();},true);

controller=collaborationController.bind(App,{
 filter:()=>({projects:[...filter.projects],archived:filter.archived,unread:filter.unread}),
 feedback,
 unreadCount(value){inboxMeta.unreadCount=Number(value)||0;badge();},
 inboxBusy,
 inboxPage(meta){const {items,...page}=meta;inboxMeta={...inboxMeta,...page};inboxBusy(false);if(state.view==='inbox')refreshInbox({...meta,items});else badge();},
 taskPage(taskId,meta){
  taskPages.set(taskId,meta);const task=taskById(taskId);if(!task||mountedTaskId!==task.id)return;
  const next=feedSnapshotFor(task,meta),sameData=feedSnapshot?.taskId===task.id&&feedSnapshot.data===next.data;
  if(sameData&&feedSnapshot.meta===next.meta&&!pendingTarget)return;
  feedSnapshot=next;
  // An open edit keeps the list as it is, unless the person goes to something in it.
  if(commentMode.mode==='edit'){if(!pendingTarget)return;capture();}
  App.refreshTaskActivity(task.id,sameData);mount(false);
 },
 commentSaved(taskId,comment,result){const task=taskById(taskId);if(task)savedComment(task,comment,result.mode,result.changed,result);},
 commentAcknowledged(submitted,comment){if(commentEditor?.editorId===submitted.editorId&&commentEditor.revision===submitted.revision)commentEditor.revision=comment.revision;},
 commentEditor:currentCommentInput,
 acceptCommentLatest(submitted,comment){
  const input=currentCommentInput(submitted);if(!input)return;
  Object.assign(commentEditor,{text:comment.text,mentions:structured(comment.mentions),revision:comment.revision,interactionId:id('interaction')});
  input.value=comment.text;closeMentions();feedback('');notifyHint(submitted.task);
 },
 commentDeleted(taskId,commentId){const task=taskById(taskId);if(!task)return;refreshComments(task);const comment=task.comments?.find(c=>c.id===commentId);if(comment)App.offerUndo('Comment deleted',again=>controller.restoreComment({task,comment,again}));else App.toast('Comment deleted');},
 commentRestored(taskId){const task=taskById(taskId);if(task){refreshComments(task);App.toast('Comment restored');}},
 canonicalTask(taskId){App.refreshTask(taskId);},
 taskFiles:reloadAttachments,
 showTarget,
 targetGone(){App.toast(`This ${pendingTarget?.blockId?'item':'comment'} is no longer available`,'info');pendingTarget=null;},
});
