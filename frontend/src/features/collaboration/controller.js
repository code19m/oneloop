// @ts-check

import {secondsToMilliseconds} from '../../data/time.js';

import {refreshPageWindow} from '../../data/page-window.js';
import {replaceTaskDetail} from '../../data/projection-store.js';
import {mapTaskActivity} from '../../data/activity-mapper.js';
import {mapInboxItem} from '../../data/inbox-mapper.js';
import {actionErrorFeedback,retryableFailure} from '../../app/action-feedback.js';
import {mentionFromWire,mentionsToWire} from '../../data/wire.js';

const chronological = (left, right) => left.ts - right.ts || String(left.id ?? '').localeCompare(String(right.id ?? ''));
// What a live read of an open task reads: the whole projection, or the task,
// its comments, its activity or its files.
const READ_ALL = 1, READ_TASK = 2, READ_COMMENTS = 4, READ_ACTIVITY = 8, READ_FILES = 16;
/** The records whose changes no card, plan, Pool or account screen shows: a task's page and the Knowledge base follow theirs themselves. */
export const ONLY_ON_THEIR_PAGE = ['comment', 'attachment', 'knowledge_source', 'task_event'];

/** The comment or the block reason that a link or a notification leads to. @typedef {{commentId?:string|null,blockId?:string|null}} Target */

/** Whether the loaded comments and activity of a task hold what a target names. @param {any} task @param {Target} target */
const holds = (task, { commentId, blockId }) => !!(blockId
  ? task.activity?.some((/** @type {any} */ visit) => visit.entries.some((/** @type {any} */ entry) => entry.blockId === blockId))
  : task.comments?.some((/** @type {any} */ item) => item.id === commentId));

/** @param {any} comment */
function mapComment(comment) {
  const deleted = comment.deletedAt != null || comment.content == null;
  return {
    id: comment.id,
    who: comment.authorId,
    authorName: comment.authorName,
    ts: secondsToMilliseconds(comment.createdAt),
    editedAt: comment.editedAt == null ? null : secondsToMilliseconds(comment.editedAt),
    deletedAt: comment.deletedAt == null ? null : secondsToMilliseconds(comment.deletedAt),
    deleted,
    text: deleted ? '' : String(comment.content ?? ''),
    parentId: comment.rootId === comment.id ? null : comment.rootId,
    replyToId: comment.replyToId ?? null,
    revision: comment.revision,
    mentions: (comment.mentions ?? []).map(mentionFromWire),
  };
}

function replace(array, items) { array.splice(0, array.length, ...items); }

/**
 * The first of a page's comments in feed order, as `{ts,id}`. Comments the
 * feed shows before it, while older pages aren't read, are only context: the
 * comments that replies answer, or one that a link leads to.
 * @param {any[]} items
 * @returns {{ts:number,id:string}|null}
 */
function firstComment(items) {
  return items.reduce((first, item) => {
    const next = { ts: secondsToMilliseconds(item.createdAt), id: item.id };
    return !first || chronological(next, first) < 0 ? next : first;
  }, /** @type {{ts:number,id:string}|null} */ (null));
}

/**
 * Install the controller that loads and saves comments, the Inbox and live
 * updates. views/app/collaboration.js keeps their markup, focus, keys and
 * the text being typed, and binds itself as the facade.
 */
export function installCollaborationController({ transport, recovery, eventSourceFactory = (url) => new EventSource(url), visibility = globalThis.document }) {
  if (!transport?.api || !transport?.commands || !transport?.data) throw new TypeError('Expected the runtime transport');
  const data=transport.data;
  let app=null,facade=/** @type {{feedback?:(message:string)=>void,filter:()=>{projects:string[],unread:boolean,archived:boolean},inboxBusy?:(busy:boolean)=>void,inboxPage?:(meta:any)=>void,unreadCount?:(count:number)=>void,taskPage?:(id:string,meta:any)=>void,commentSaved?:(id:string,comment:any,result:any)=>void,commentAcknowledged?:(input:any,comment:any)=>void,commentEditor?:(input:any)=>HTMLTextAreaElement|null,acceptCommentLatest?:(input:any,comment:any)=>void,commentDeleted?:(id:string,commentId:string)=>void,commentRestored?:(id:string,commentId:string)=>void,eventRemoved?:(task:any,event:any)=>void,eventRestored?:()=>void,canonicalTask?:(id:string)=>void,taskFiles?:(id:string)=>void,showTarget?:(target:Target)=>void,targetGone?:(target:Target)=>void}|null} */(null),source=null,unsubscribe=null;
  let sessionKey='',routeKey='',taskGeneration=0,inboxGeneration=0,inboxEntry=false,taskEntry=false;
  let projectReconcileTimer=null,projectReconcileProjectId=null,projectReconcileRunning=false;
  let sessionCheck=null,disposed=false;
  let taskController=null,inboxController=null;
  let taskRead=null,inboxRead=null;
  let taskPages=new Map();
  const interactions=new Map();
  const pendingProjectHints=new Map();
  const liveReads=new Map();
  const changedComments=new Set();
  // The revisions at which this tab's own commands deleted records, by ID.
  // The hint of such a deletion names a record the tab no longer has.
  const deletedHere=new Map();
  function clearLiveReads(prefix=''){
    for(const [key,job] of liveReads)if(key.startsWith(prefix)){clearTimeout(job.timer);liveReads.delete(key);job.finish({stale:true});}
  }
  // One current read and one accumulated follow-up per visible task/Inbox.
  // Flags retain a stronger metadata refresh when a later hint is narrower.
  function scheduleLiveRead(key,flags,run){
    const existing=liveReads.get(key);if(existing){existing.flags|=flags;return existing.done;}
    /** @type {(result:{stale:boolean})=>void} */ let finish=()=>{};const done=new Promise(resolve=>{finish=resolve;});
    const job={flags,timer:null,done,finish};liveReads.set(key,job);
    const flush=async()=>{
      job.timer=null;const pending=job.flags;job.flags=0;
      try{await run(pending);}catch(error){if(liveReads.get(key)===job)report(error,false);}
      finally{
        if(liveReads.get(key)!==job)return;
        if(job.flags)job.timer=setTimeout(flush,60);else {liveReads.delete(key);job.finish({stale:false});}
      }
    };
    job.timer=setTimeout(flush,60);return done;
  }
  let inboxPage={key:'',nextCursor:null,unreadCount:0,filteredCount:0,loaded:false};

  const currentSession=()=>`${data.session?.id ?? ''}:${data.session?.userId ?? ''}:${!!data.session?.temporary}`;
  const currentTask=(id)=>data.tasks.find((task)=>task.id===id||task.internalId===id);
  const report=(error,inline)=>{
    if(error?.status===401)return;
    const feedback=actionErrorFeedback(error);if(feedback.silent)return;
    const message=feedback.message||'The change could not be saved.';
    if(inline)facade?.feedback?.(message);app?.toast?.(message,'error');
  };

  async function readTask(task,options={}){
    const scope=currentSession(),route=routeKey;
    while(taskRead){await taskRead;if(disposed||scope!==currentSession()||route!==routeKey)return {stale:true};}
    const pending=performReadTask(task,options);taskRead=pending;
    try{return await pending;}finally{if(taskRead===pending)taskRead=null;}
  }

  /**
   * `comments` and `activity` say which of the two to read; a live change
   * reads only what it can change. Only comments come in pages, so `append`
   * reads more of them. The `changed` comments and the one of the `target`
   * come with the page however old they are.
   */
  async function performReadTask(task,{background=false,append=false,changed=/** @type {string[]} */([]),target=/** @type {Target|null} */(null),reconcile=false,comments:readComments=true,activity:readActivity=!append}={}){
    if(!task?.internalId)return {stale:true};
    const id=task.internalId,key=`${currentSession()}:${id}`,generation=++taskGeneration,expectedRoute=routeKey;
    taskController?.abort();taskController=new AbortController();
    // A read that failed may have left either part out of date.
    if(taskPages.get(id)?.error)readComments=readActivity=true;
    const page={commentsCursor:null,loaded:false,...taskPages.get(id),loading:true,error:false},{signal}=taskController;taskPages.set(id,page);
    const show=()=>facade?.taskPage?.(task.id,{loaded:page.loaded,loading:page.loading,error:page.error,commentsFrom:page.commentsCursor?page.commentsFrom:null,background});
    const readPage=(cursor)=>transport.api.comments(id,{cursor,limit:50,signal,background});
    const readComment=(commentId)=>transport.api.comment(id,commentId,{signal,background});
    if(!page.loaded&&!background)show();
    try{
      const [comments,activity,...named]=await Promise.all([
        readComments?readPage(append?page.commentsCursor:undefined):null,
        readActivity?transport.api.taskActivity(id,{signal,background}):null,
        // A link can outlive its comment; its task still opens.
        target?.commentId?readComment(target.commentId).catch(error=>{if(error?.status!==404)throw error;return null;}):null,
        ...changed.map(readComment),
      ]);
      // A reconnect reads as many pages of comments as the page shows.
      for(let index=1;reconcile&&comments?.nextCursor&&index<(page.commentsDepth??1);index++){const next=await readPage(comments.nextCursor);comments.items.push(...next.items);comments.context=[...(comments.context??[]),...(next.context??[])];comments.nextCursor=next.nextCursor;}
      // A task read can replace the task's object while this read runs; the result then goes to the object the page shows.
      const shown=currentTask(id);
      if(generation!==taskGeneration||key!==`${currentSession()}:${id}`||expectedRoute!==routeKey||!shown){page.loading=false;return {stale:true};}
      task=shown;
      if(comments){
        const kept=append?task.comments??[]:refreshPageWindow(task.comments??[],(comments.items??[]).map(mapComment),!!comments.nextCursor,item=>item.ts);
        const read=[comments,...named].flatMap(part=>[...(part?.context??[]),...(part?.items??[])]).map(mapComment);
        task.comments=[...new Map([...kept,...read].map(item=>[item.id,item])).values()].sort(chronological);
        if(append)page.commentsDepth=(page.commentsDepth??1)+1;
        if(append||reconcile||!page.commentsLoaded){page.commentsCursor=comments.nextCursor??null;page.commentsFrom=firstComment(comments.items??[]);}else if(!comments.nextCursor)page.commentsCursor=null;
        page.commentsLoaded=true;
      }
      if(activity){task.activity=mapTaskActivity(activity.visits,data.users,data);page.activityLoaded=true;}
      page.loaded=!!(page.commentsLoaded&&page.activityLoaded);page.loading=false;page.commentsRef=new WeakRef(task.comments);
      if(target&&!holds(task,target))facade?.targetGone?.(target);
      show();
      return {stale:false};
    }catch(error){
      page.loading=false;
      if(generation!==taskGeneration||key!==`${currentSession()}:${id}`||expectedRoute!==routeKey||!currentTask(id)||error?.code==='aborted')return {stale:true};
      page.error=true;show();
      if([403,404].includes(error?.status))recovery.handleRouteError(error,{background:true});else report(error,false);
      return {stale:false,error};
    }
  }

  const filterKey=(filter)=>JSON.stringify([filter.projects??[],!!filter.unread,!!filter.archived]);
  async function readInbox(filter,options={}){
    const scope=currentSession();
    if(inboxPage.key&&inboxPage.key!==`${scope}:${filterKey(filter)}`)inboxController?.abort();
    while(inboxRead){await inboxRead;if(disposed||scope!==currentSession())return {stale:true};}
    const pending=performReadInbox(filter,options);inboxRead=pending;
    try{return await pending;}finally{if(inboxRead===pending)inboxRead=null;}
  }

  async function performReadInbox(filter,{append=false,background=false}={}){
    const key=`${currentSession()}:${filterKey(filter)}`,generation=++inboxGeneration;
    if(!append)inboxController?.abort();
    inboxController=new AbortController();inboxPage={...inboxPage,key,loading:true,error:false,loaded:inboxPage.key===key&&inboxPage.loaded};
    if(inboxPage.loaded)facade?.inboxBusy?.(true);else facade?.inboxPage?.({...inboxPage,background});
    try{
      const read=(cursor)=>transport.api.inbox({projectIds:filter.projects??[],unreadOnly:!!filter.unread,archived:!!filter.archived,cursor,limit:50,signal:inboxController.signal,background});
      const depth=!append&&inboxPage.loaded?(inboxPage.depth??1):1;
      const page=await read(append?inboxPage.nextCursor:undefined);
      let fetched=1;
      while(fetched<depth&&page.nextCursor){const next=await read(page.nextCursor);page.items.push(...next.items);page.nextCursor=next.nextCursor;fetched++;}
      if(generation!==inboxGeneration||key!==`${currentSession()}:${filterKey(facade?.filter?.()??filter)}`)return {stale:true};
      const mapped=(page.items??[]).map((item)=>mapInboxItem(item));
      if(append){const byId=new Map(data.notifications.map((item)=>[item.id,item]));for(const item of mapped)byId.set(item.id,item);replace(data.notifications,[...byId.values()]);}
      else replace(data.notifications,mapped);
      inboxPage={key,depth:append?(inboxPage.depth??1)+1:fetched,nextCursor:page.nextCursor??null,unreadCount:Number(page.unreadCount??0),filteredCount:Number(page.filteredCount??mapped.length),loaded:true,loading:false,error:false};
      data.inboxUnreadCount=inboxPage.unreadCount;
      facade?.inboxPage?.({...inboxPage,append,items:append?mapped:undefined,background});
      return {stale:false};
    }catch(error){inboxPage={...inboxPage,loading:false,error:true};if(generation!==inboxGeneration||error?.code==='aborted')return {stale:true};facade?.inboxPage?.({...inboxPage,background});report(error,false);return {stale:false,error};}
  }

  async function execute(operation,payload,options={}){
    const expectedSession=currentSession();
    // The gateway owns uncertain reconciliation. It retries only an identical
    // intent and discards an older uncertain command when the payload changed.
    const result=await transport.commands.execute(operation,payload,options);
    if(expectedSession!==currentSession())return {stale:true,result};
    return {stale:false,result};
  }

  async function performSaveComment(input,acknowledged={revision:null}){
    const expectedTask=app?.context?.().taskId,expectedSession=currentSession();
    const editing=input.mode==='edit',operation=editing?'discussion.comment.edit':'discussion.comment.create';
    const payload=editing?{commentId:input.commentId,content:input.text,mentions:mentionsToWire(input.text,input.mentions)}:{taskId:input.task.internalId,content:input.text,replyToId:input.mode==='reply'?input.targetId:null,mentions:mentionsToWire(input.text,input.mentions)};
    const isCurrent=()=>currentSession()===expectedSession&&app?.context?.().taskId===expectedTask&&!!facade?.commentEditor?.(input);
    let response,notifyEditor=true;
    try{
      response=await execute(operation,payload,{expectedRevision:editing?input.revision:undefined,interactionKey:`${operation}:${input.commentId??input.task.internalId}:${input.interactionId}`});
    }catch(error){
      if(editing&&recovery.isRevisionConflict(error)){
        if(!isCurrent())return false;
        try{
          const resolved=await recovery.resolveConflict({
            error,
            reloadLatest:()=>readTask(currentTask(input.task.internalId),{background:true}),
            latestEntity:()=>currentTask(input.task.internalId)?.comments?.find((item)=>item.id===input.commentId),
            retry:(expectedRevision)=>execute(operation,payload,{expectedRevision,interactionKey:`${operation}:${input.commentId}:${input.interactionId}`}),
            target:{element:()=>facade?.commentEditor?.(input),latestValue:(item)=>item.text,acceptLatest:(item)=>facade?.acceptCommentLatest?.(input,item)},myValue:input.text,snapshot:false,isCurrent,
          });
          if(!resolved.saved)return false;response=resolved.result;notifyEditor=!resolved.stale;
        }catch(retryError){if(isCurrent())report(retryError,true);return false;}
      }else{report(error,true);input.unsent?.(error);return false;}
    }
    if(response.stale)return false;
    try{
      const entity=(response.result.entities??[]).find((item)=>item&&item.id&&item.authorId);
      if(!entity)throw new Error('The server did not return the saved comment.');
      const comment=mapComment(entity),task=currentTask(input.task.internalId);acknowledged.revision=comment.revision;if(!task)return false;
      const index=(task.comments??[]).findIndex((item)=>item.id===comment.id);if(index>=0)task.comments.splice(index,1,comment);else (task.comments??=[]).push(comment);
      task.comments.sort(chronological);
      // Typing after Save keeps the editor open; its next save builds on this one.
      if(editing&&currentSession()===expectedSession)facade?.commentAcknowledged?.(input,comment);
      if(notifyEditor&&(!editing||isCurrent())&&app?.context?.().view==='task'&&app.context().taskId===expectedTask)facade?.commentSaved?.(task.id,comment,{mode:input.mode,targetId:input.targetId??null,interactionId:input.interactionId,changed:(response.result.events??[]).length>0});
      // An edit is one of the task's changes too; a new comment shows only as itself.
      if(editing)void readActivityAgain(task);
      return true;
    }catch(error){report(error,true);return false;}
  }

  // Saves of one comment's edits run one at a time. A Save made before the
  // previous reply waits for it and builds on the revision that reply
  // acknowledged, so it never conflicts with the person's own edit; only the
  // newest text is sent.
  const commentEdits=new Map();
  function saveComment(input){
    const key=`comment:${input.interactionId}`;if(interactions.has(key))return interactions.get(key);
    if(input.mode!=='edit')return once(key,()=>performSaveComment(input));
    const editKey=`${currentSession()}:${input.commentId}`,queued=commentEdits.get(editKey);
    if(queued){queued.next=input;queued.keys.push(key);interactions.set(key,queued.promise);return queued.promise;}
    const state={next:input,keys:[key],promise:null};commentEdits.set(editKey,state);
    state.promise=(async()=>{
      const rebased=new Map();let saved=false;
      try{
        while(state.next){
          const next=state.next;state.next=null;
          let revision=next.revision;while(rebased.has(revision))revision=rebased.get(revision);
          const acknowledged={revision:null};
          saved=await performSaveComment({...next,revision},acknowledged);
          if(Number.isSafeInteger(revision)&&Number.isSafeInteger(acknowledged.revision)&&acknowledged.revision!==revision)rebased.set(revision,acknowledged.revision);
          if(!saved)break;
        }
        return saved;
      }finally{if(commentEdits.get(editKey)===state)commentEdits.delete(editKey);for(const item of state.keys)interactions.delete(item);}
    })();
    interactions.set(key,state.promise);return state.promise;
  }

  async function performDeleteComment(input){
    const expectedTask=app?.context?.().taskId;
    try{
      const response=await execute('discussion.comment.delete',{commentId:input.comment.id},{expectedRevision:input.comment.revision,interactionKey:`discussion.comment.delete:${input.comment.id}`});
      if(response.stale)return false;
      const entity=(response.result.entities??[]).find((item)=>item&&item.id===input.comment.id);
      const task=currentTask(input.task.internalId);if(!task||!entity)return false;
      const mapped=mapComment(entity),index=task.comments.findIndex((item)=>item.id===mapped.id);if(index>=0)task.comments.splice(index,1,mapped);
      if(app?.context?.().view==='task'&&app.context().taskId===expectedTask)facade?.commentDeleted?.(task.id,mapped.id);
      void readActivityAgain(task);return true;
    }catch(error){report(error,false);return false;}
  }

  // One run at a time of an interaction: a second press shares the first.
  function once(key,run){
    if(interactions.has(key))return interactions.get(key);
    const promise=run().finally(()=>interactions.delete(key));interactions.set(key,promise);return promise;
  }
  const deleteComment=(input)=>once(`delete:${input.comment.id}`,()=>performDeleteComment(input));

  // What an Undo that failed does. A failure worth trying again goes to
  // `again`, which offers Undo again; the retry keeps the interaction, so it
  // applies once.
  const undoFailed=(thing,again)=>(error)=>{
    if(again&&retryableFailure(error))again(actionErrorFeedback(error).message||`The ${thing} could not be restored.`);else report(error,false);
  };

  // Undo of a deletion: the comment comes back at the revision the deletion left.
  async function performRestoreComment(input){
    const expectedTask=app?.context?.().taskId;
    try{
      const response=await execute('discussion.comment.restore',{commentId:input.comment.id},{expectedRevision:input.comment.revision,interactionKey:`discussion.comment.restore:${input.comment.id}`});
      if(response.stale)return false;
      const entity=(response.result.entities??[]).find((item)=>item&&item.id===input.comment.id);
      const task=currentTask(input.task.internalId);if(!task||!entity)return false;
      const mapped=mapComment(entity),index=task.comments.findIndex((item)=>item.id===mapped.id);if(index>=0)task.comments.splice(index,1,mapped);
      if(app?.context?.().view==='task'&&app.context().taskId===expectedTask)facade?.commentRestored?.(task.id,mapped.id);
      void readActivityAgain(task);return true;
    }catch(error){undoFailed('comment',input.again)(error);return false;}
  }
  const restoreComment=(input)=>once(`restore:${input.comment.id}`,()=>performRestoreComment(input));

  /** Read `parts` of the open `task` again, in one read with those that other changes ask for at the same time. */
  function readAgain(task,parts){
    const id=task.internalId,{projectId}=app.context(),session=currentSession(),route=routeKey,left=()=>session!==currentSession()||route!==routeKey;
    return scheduleLiveRead(`task:${session}:${id}`,parts,async flags=>{
      if(left())return;
      if(flags&READ_ALL){const loaded=await transport.reload({projectId,background:true});if(loaded?.stale)return;}
      const current=currentTask(id);
      if(left()||!current)return;
      const next=flags&READ_TASK&&!(flags&READ_ALL)?await readCanonicalTask(current):current;
      if(!next||left())return;
      // A full refresh draws the files again with the page.
      if(flags&READ_FILES&&!(flags&READ_ALL))facade?.taskFiles?.(next.id);
      const comments=!!(flags&(READ_ALL|READ_COMMENTS)),activity=!!(flags&(READ_ALL|READ_ACTIVITY));
      if(comments||activity){
        const changed=comments?[...changedComments]:[];if(comments)changedComments.clear();
        await readTask(next,{background:true,changed,reconcile:!!(flags&READ_ALL),comments,activity});
      }
    });
  }
  /** Read the activity of `task` again after a change made here, if its page is still open. The change's own hint shares the read. */
  async function readActivityAgain(task){
    const context=app?.context?.();
    if(context?.view==='task'&&context.taskId===task.id)await readAgain(task,READ_ACTIVITY);
  }

  /**
   * Log an event on a task, remove one or undo that. Each changes how long the
   * events around it took, so the activity is read again before `done` hears
   * of it. Resolves to the event as the server has it, or null when that failed.
   */
  async function changeEvent(task,operation,payload,{expectedRevision=/** @type {number|undefined} */(undefined),interaction,done=/** @type {((task:any,event:any)=>void)|undefined} */(undefined),failed=(error)=>report(error,false)}){
    try{
      const response=await execute(operation,payload,{expectedRevision,interactionKey:`${operation}:${interaction}`});
      const event=(response.result.entities??[]).find((item)=>item?.entityType==='taskEvent')??null;
      // After a new sign-in the change still stands, but its page is gone.
      if(!event||response.stale)return event;
      await readActivityAgain(task);done?.(task,event);return event;
    }catch(error){failed(error);return null;}
  }
  /** `at` is when the event happened, in Unix seconds, or null for now. */
  const logEvent=({task,interactionId,event,starts,note,at})=>once(`event:${interactionId}`,()=>changeEvent(task,'task.event.log',
    {taskId:task.internalId,event,note,...(starts?{starts}:{}),...(at==null?{}:{at})},{interaction:interactionId}));
  const removeEvent=({task,event})=>once(`delete:${event.id}`,()=>changeEvent(task,'task.event.delete',{id:event.id},{expectedRevision:event.revision,interaction:event.id,done:facade?.eventRemoved}));
  const restoreEvent=({task,event,again})=>once(`restore:${event.id}`,()=>changeEvent(task,'task.event.restore',{id:event.id},{expectedRevision:event.revision,interaction:event.id,done:facade?.eventRestored,failed:undoFailed('event',again)}));

  async function readCanonicalTask(task){
    const expectedSession=currentSession(),expectedRoute=routeKey;
    try{
      const view=await transport.api.task(task.internalId,{background:true});
      if(!view||currentSession()!==expectedSession||routeKey!==expectedRoute||!currentTask(task.internalId))return null;
      if(currentTask(task.internalId).revision>view.revision)return currentTask(task.internalId);
      const mapped=replaceTaskDetail(data,view);
      facade?.canonicalTask?.(mapped.id);
      return mapped;
    }catch(error){if(currentSession()!==expectedSession||routeKey!==expectedRoute)return null;if([403,404].includes(error?.status))recovery.handleRouteError(error,{background:true});else if(error?.code!=='aborted'&&error?.code!=='network_error')report(error,false);return null;}
  }

  function refreshInbox(filter){
    const session=currentSession();
    return scheduleLiveRead(`inbox:${session}`,1,()=>session===currentSession()?readInbox(filter,{background:true}):null);
  }

  async function changeInbox(operation,id){
    try{const response=await execute(operation,{notificationId:id},{interactionKey:`${operation}:${id}`});if(response.stale)return false;await refreshInbox(facade.filter());return true;}catch(error){report(error,false);return false;}
  }
  async function bulkInbox(operation,filter){
    try{await execute(operation,{filter:{projectIds:filter.projects??[],unreadOnly:!!filter.unread,archived:!!filter.archived}},{interactionKey:`${operation}:${filterKey(filter)}`});await refreshInbox(filter);return true;}catch(error){report(error,false);return false;}
  }

  async function openNotification(item){
    if(!item)return;
    try{
      if(!item.readAt)await execute('inbox.markRead',{notificationId:item.id},{interactionKey:`inbox.markRead:${item.id}`});
      if(!item.destinationAvailable||!item.taskId){app.toast('This item is no longer available','info');await readInbox(facade.filter());return;}
      // A task removed since the Inbox loaded is reported here; the Inbox stays.
      const loaded=await transport.reload({taskId:item.taskId,routeErrors:false});if(loaded?.stale)return;
      const task=loaded?.unavailable?null:currentTask(item.taskId);if(!task){app.toast('This item is no longer available','info');await readInbox(facade.filter());return;}
      app.openTask(task.id,{commentId:item.commentId});
      if(item.blockId)facade?.showTarget?.({blockId:item.blockId});
    }catch(error){report(error,false);}
  }

  function entityRevision(entityType,entityId){
    if(!entityType||!entityId)return null;
    // A task's checklist has its own version, which each change to it raises.
    if(entityType==='checklist'){const version=currentTask(entityId)?.checklistVersion;return Number.isSafeInteger(version)?version:null;}
    if(entityType==='task_event'){
      const visits=/** @type {any[]} */(currentTask(app?.context?.().taskId)?.activity??[]);
      return visits.flatMap((visit)=>visit.entries).find((entry)=>entry.id===entityId)?.revision??deletedHere.get(entityId)??null;
    }
    const collections={project:data.projects,track:data.tracks,epic:data.epics,milestone:data.milestones,task:data.tasks,pool_item:data.pool};
    const collection=collections[entityType];if(!collection)return null;
    const item=collection.find((entry)=>entry.id===entityId||entry.internalId===entityId);
    if(!item)return deletedHere.get(entityId)??null;
    return Number.isFinite(item.revision)?Number(item.revision):null;
  }

  /**
   * What a live change can change on its task's page, and so what the page
   * reads again: the task, its comments, its activity or its files. A change
   * to the task carries the task's new revision; when the page already has
   * it, only the change's activity is new. A task hint without a revision is
   * the new order of the task's files. Checklist changes stay out of the
   * activity, and the task carries its checklist.
   */
  function taskPageParts(hint){
    switch(hint.entityType){
      case 'checklist':return hintIsCovered(hint)?0:READ_TASK;
      // A new comment shows only as itself.
      case 'comment':return hint.entityRevision===1?READ_COMMENTS:READ_COMMENTS|READ_ACTIVITY;
      case 'task_event':return hintIsCovered(hint)?0:READ_ACTIVITY;
      case 'attachment':return READ_FILES|READ_ACTIVITY;
      case 'task':return hint.entityRevision==null?READ_FILES|READ_ACTIVITY:hintIsCovered(hint)?READ_ACTIVITY:READ_TASK|READ_ACTIVITY;
      case 'task_block':return READ_TASK|READ_ACTIVITY;
      case 'knowledge_source':return 0;
      // A change that names no record can have changed anything the page shows.
      default:return READ_TASK|READ_COMMENTS|READ_ACTIVITY|READ_FILES;
    }
  }

  function hintIsCovered(hint){
    // A re-spaced column moved cards that no tab read yet, the acting one included.
    if(hint?.respaced)return false;
    const revision=hint?.entityRevision;if(!Number.isSafeInteger(revision)||revision<1)return false;
    const current=entityRevision(hint.entityType,hint.entityId);return current!==null&&current>=revision;
  }

  function clearProjectReconcile(){
    if(projectReconcileTimer)clearTimeout(projectReconcileTimer);
    projectReconcileTimer=null;projectReconcileProjectId=null;pendingProjectHints.clear();
  }

  function scheduleProjectReconcile(projectId,{full=false,hint=/** @type {any} */({})}={}){
    if(projectReconcileProjectId&&projectReconcileProjectId!==projectId)clearProjectReconcile();
    projectReconcileProjectId=projectId;
    // A later hint of the same task never replaces the one that says its column was re-spaced.
    const identity=hint.respaced?'respaced:column':hint.entityType&&hint.entityId?`${hint.entityType}:${hint.entityId}`:`${hint.kind??'reconcile'}:project`;
    const previous=pendingProjectHints.get(identity);
    const previousRevision=previous?.hint?.entityRevision,nextRevision=hint.entityRevision;
    if(!previous||previousRevision==null||nextRevision==null||nextRevision>=previousRevision){
      pendingProjectHints.set(identity,{hint,full:full||!!previous?.full});
    }else if(full&&!previous.full){
      previous.full=true;
    }
    if(projectReconcileTimer)return;
    const flush=()=>{
      projectReconcileTimer=null;
      const context=app?.context?.();
      if(!context||context.projectId!==projectReconcileProjectId){clearProjectReconcile();return;}
      if(projectReconcileRunning||context.movePending){projectReconcileTimer=setTimeout(flush,60);return;}
      const pending=[...pendingProjectHints.values()];clearProjectReconcile();
      const uncovered=pending.filter((item)=>!hintIsCovered(item.hint));
      if(!uncovered.length)return;
      const needsFull=uncovered.some((item)=>item.full);
      projectReconcileRunning=true;
      transport.reload({projectId,background:true,viewOnly:!needsFull,hints:uncovered.map(item=>item.hint)}).catch(()=>{}).finally(()=>{projectReconcileRunning=false;});
    };
    projectReconcileTimer=setTimeout(flush,60);
  }

  async function reconcile(kind='reconcile',hint=/** @type {any} */({})){
    const context=app?.context?.();if(!context||!data.session)return;
    if(kind==='inbox.changed'||kind==='reconcile'||context.view==='inbox'&&hint.entityType==='comment'){
      const session=currentSession();scheduleLiveRead(`inbox:${session}`,1,()=>session===currentSession()?readInbox(facade.filter(),{background:true}):null);
      if(kind==='inbox.changed'||context.view==='inbox'&&hint.entityType==='comment')return;
    }
    if(hint.projectId&&context.projectId&&hint.projectId!==context.projectId)return;
    const metadataChange=['project','membership','track','epic','milestone','pool_item'].includes(hint.entityType);
    if(context.view==='task'){
      const task=currentTask(context.taskId);if(!task)return;
      if(!metadataChange&&hint.taskId&&hint.taskId!==task.internalId)return;
      const parts=kind==='reconcile'||metadataChange?READ_ALL:taskPageParts(hint);
      if(!parts)return;
      // A new comment comes with the latest page; any other may be on an older one.
      if(hint.entityType==='comment'&&hint.entityId&&hint.entityRevision!==1)changedComments.add(hint.entityId);
      void readAgain(task,parts);
      return;
    }
    // These hints cannot change cards, timeline planning, Pool or account screens.
    if(kind==='activity.changed'){
      if(ONLY_ON_THEIR_PAGE.includes(hint.entityType))return;
      // Besides its task's page, a checklist shows only as a Board card's counts.
      if(hint.entityType==='checklist'&&context.view!=='board')return;
      const accessChange=['project','membership'].includes(hint.entityType);
      if(['inbox','profile','users','storage','settings'].includes(context.view)&&!accessChange)return;
    }
    if(kind==='activity.changed'||kind==='reconcile'){
      scheduleProjectReconcile(context.projectId,{full:kind==='reconcile'||metadataChange,hint:{...hint,kind}});
    }
  }

  function visibilityChanged(){
    if(visibility?.visibilityState==='hidden'){
      source?.close?.();source=null;
      clearProjectReconcile();clearLiveReads();
    }else if(!source){
      // No bootstrap cursor: the server must reconcile changes missed while hidden.
      startEvents();
    }
  }

  // A newer tab of the same person took this tab's stream. The tab reconnects
  // when it is used or shown again, so tabs over the limit don't take turns.
  function resumeOnUse(){
    if(!source)startEvents();
  }
  function waitForUse(){
    for(const name of ['pointerdown','keydown'])visibility?.addEventListener?.(name,resumeOnUse,{once:true});
  }
  function stopWaitingForUse(){
    for(const name of ['pointerdown','keydown'])visibility?.removeEventListener?.(name,resumeOnUse);
  }

  function startEvents(initial=false){
    stopWaitingForUse();
    source?.close?.();source=null;if(disposed||!data.session||data.session.temporary||visibility?.visibilityState==='hidden')return;
    try{
      source=eventSourceFactory('/api/events'+(initial&&data.syncCursor?`?cursor=${encodeURIComponent(data.syncCursor)}`:''));
      const activeSource=source;
      source.addEventListener?.('open',()=>{if(source!==activeSource)return;transport.publish?.({type:'live-open'});recovery.liveConnected();});
      const receive=(event)=>{if(source!==activeSource)return;let payload={};try{payload=JSON.parse(event.data||'{}');}catch{}
        // The first event names the person the stream is for: the one the
        // browser's cookie names now. Someone else's stream ends this tab's session.
        if(Object.hasOwn(payload,'userId')&&recovery.ownsAnswer(payload.userId)===false){source?.close?.();source=null;return;}
        const kind=payload.kind||event.type,context=app?.context?.();if(kind==='ready')return;const visibleTask=context?.view==='task'?currentTask(context.taskId):null;transport.publish?.({type:'sse',kind,taskId:visibleTask&&(!payload.taskId||payload.taskId===visibleTask.internalId)?context.taskId:null,...(payload.entityType?{entityType:payload.entityType}:{}),...(payload.projectId?{projectId:payload.projectId}:{})});void reconcile(kind,payload);};
      source.addEventListener?.('reconcile',receive);source.addEventListener?.('hint',receive);
      source.addEventListener?.('replaced',()=>{if(source!==activeSource)return;source?.close?.();source=null;waitForUse();recovery.livePaused(resumeOnUse);});
      source.addEventListener?.('error',()=>{
        if(source!==activeSource)return;
        source?.close?.();source=null;
        recovery.liveDisconnected(()=>startEvents());
        if(sessionCheck)return;
        const expectedSession=currentSession();
        const check=transport.api.me({background:true}).then((answer)=>{
          if(expectedSession===currentSession())recovery.ownsAnswer(answer?.user?.id);
        },(error)=>{
          if(expectedSession===currentSession()&&error?.status===401&&!recovery.sessionExpired())globalThis.location?.reload?.();
        }).finally(()=>{if(sessionCheck===check)sessionCheck=null;});
        sessionCheck=check;
      });
    }catch(error){report(error,false);}
  }

  const controller={
    bind(nextApp,nextFacade){
      app=nextApp;facade=nextFacade;sessionKey=currentSession();
      if(Number.isFinite(data.inboxUnreadCount))facade?.unreadCount?.(data.inboxUnreadCount);
      unsubscribe?.();unsubscribe=transport.subscribe((change)=>{
        const next=currentSession();
        if(next!==sessionKey){sessionKey=next;taskGeneration++;inboxGeneration++;taskController?.abort();inboxController?.abort();taskPages=new Map();deletedHere.clear();clearProjectReconcile();clearLiveReads();sessionCheck=null;inboxPage={key:'',nextCursor:null,unreadCount:0,filteredCount:0,loaded:false};startEvents(true);}
        if(change?.type==='command')for(const entity of change.result?.entities??[])if(entity?.deleted&&entity.id&&Number.isSafeInteger(entity.revision))deletedHere.set(entity.id,entity.revision);
        if(change?.type==='bootstrap'){
          if(Number.isFinite(change.projection?.inboxUnreadCount))facade?.unreadCount?.(change.projection.inboxUnreadCount);
          // A new projection reads the open page's comments and activity again.
          for(const page of taskPages.values())page.commentsRef=null;
        }
      });
      visibility?.removeEventListener?.('visibilitychange',visibilityChanged);
      visibility?.addEventListener?.('visibilitychange',visibilityChanged);
      startEvents(true);return controller;
    },
    beforeRender(context){const next=JSON.stringify([context.userId,context.view,context.projectId,context.taskId]);if(next!==routeKey){taskGeneration++;taskController?.abort();clearLiveReads('task:');changedComments.clear();inboxEntry=context.view==='inbox';taskEntry=context.view==='task';}routeKey=next;},
    /** @param {{view:string,taskId?:string,target?:Target|null}} context the page that shows, and what it still has to lead to */
    mount(context){
      if(!data.session)return;
      if(context.view==='task'){
        const task=currentTask(context.taskId),page=task&&taskPages.get(task.internalId),target=context.target;
        const older=!!task&&!!target&&!holds(task,target);
        // A visit reads the page once, and again for a target older than what
        // it read. A refresh that replaces the task keeps its comments, unless
        // it comes back without them; reading them again then is passive. A
        // queued live read for the task reads the page itself, once, but not
        // an older target.
        if(task&&(taskEntry||older||!page?.loaded||page.commentsRef?.deref()!==task.comments)&&!page?.loading&&!page?.error&&(older||!liveReads.has(`task:${currentSession()}:${task.internalId}`))){taskEntry=false;readTask(task,{background:!!page?.loaded&&!older,target});}
      }else if(context.view==='inbox'){
        const key=`${currentSession()}:${filterKey(facade.filter())}`;if((inboxEntry||!inboxPage.loaded||inboxPage.key!==key)&&!inboxPage.loading&&!(inboxPage.error&&inboxPage.key===key)){inboxEntry=false;readInbox(facade.filter(),{background:inboxPage.loaded});}
      }
    },
    saveComment,deleteComment,restoreComment,logEvent,removeEvent,restoreEvent,
    loadInbox:(filter)=>readInbox(filter),
    moreInbox:(filter)=>inboxPage.nextCursor?readInbox(filter,{append:true}):Promise.resolve({done:true}),
    moreComments(id){const task=currentTask(id);return taskPages.get(task?.internalId)?.commentsCursor?once(`older:${task.internalId}`,()=>readTask(task,{append:true})):Promise.resolve({done:true});},
    /** Read a task's page again, as after a failure, with what it still has to lead to. @param {string} id @param {Target|null} [target] */
    loadTaskPage(id,target=null){const task=currentTask(id);return task?readTask(task,{target}):Promise.resolve({done:true});},
    setRead:(id,currentlyRead)=>changeInbox(currentlyRead?'inbox.markUnread':'inbox.markRead',id),
    setArchived:(id,currentlyArchived)=>changeInbox(currentlyArchived?'inbox.restore':'inbox.archive',id),
    bulk:(action,filter)=>bulkInbox(action==='read'?'inbox.bulkMarkRead':'inbox.bulkArchive',filter),
    openNotification,
    dispose(){disposed=true;stopWaitingForUse();visibility?.removeEventListener?.('visibilitychange',visibilityChanged);unsubscribe?.();source?.close?.();source=null;taskController?.abort();inboxController?.abort();clearProjectReconcile();clearLiveReads();sessionCheck=null;},
  };
  globalThis.OneloopCollaboration=controller;
  return controller;
}
