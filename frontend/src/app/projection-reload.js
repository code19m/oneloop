// @ts-check

import { ApiError } from '../data/api-client.js';
import { leaveAdminPage, leaveUnavailableProject } from '../features/recovery/controller.js';
import { boardFiltered, normalizeBoardFilters } from '../data/board-filters.js';
import { toWireScope } from '../data/wire.js';
import { lastSwitch, pageOf, projectIdOf, readAddress, rememberSwitch } from './address.js';

/** @typedef {{projectId?:string,taskId?:string|null,view?:string,filters?:ReturnType<typeof normalizeBoardFilters>}&Record<string,any>} BootstrapScope */

/**
 * What the bootstrap loads for an address, with `scope` over it: a task
 * page's task; or the project the address names, else the one on screen,
 * with the Board's first pages for the address's filters, the Roadmap or
 * metadata only. The filters belong to the address's page, so a load that
 * names another project or page, as a project switch does, leaves them out.
 * Before `projects` load, the server finds the project by what the address
 * calls it.
 * @param {string} hash @param {any[]} projects @param {any} app @param {Record<string,any>} [scope]
 * @returns {BootstrapScope}
 */
export function routeScope(hash, projects, app, scope = {}) {
  const {page,project,taskId,filters}=readAddress(hash);
  if(page==='task'&&taskId)return {taskId,view:'task',...scope};
  const projectId=project===null?app?.context().projectId:projectIdOf(project,projects);
  const view=page==='board'?'board':page==='roadmap'?'roadmap':'metadata';
  const shown=projectId?{projectId,view}:{view},next={...shown,...scope};
  const samePage=scope.view===undefined&&next.projectId===shown.projectId;
  return samePage&&view==='board'&&boardFiltered(filters)?{...next,filters:normalizeBoardFilters(filters)}:next;
}

/**
 * Load the projection as someone signs in, for the page the tab shows. An
 * address that names no project, with none on screen, opens the project of
 * the last switch in this browser, which the server opens only for the
 * person who made it and while they can open it; when it can't, their switch
 * is forgotten. A task they can't open loads only metadata, and a project
 * that the address names but they can't open loads the first project
 * instead: the address then shows Page not found.
 * @param {{bootstrap:any,api:any,data:any,getApp:()=>any,location?:{hash:string}}} options
 */
export function createSignInLoad({ bootstrap, api, data, getApp, location = globalThis.location }) {
  /** @type {{key:string,response:Promise<any>}|null} */ let early = null;
  /** The scope of the page the tab shows, with the last switch when the page names no project. */
  const withSwitch = (/** @type {BootstrapScope} */ scope) => {
    const last = lastSwitch();
    return last && !scope.projectId && !scope.taskId ? { ...scope, lastSwitch: last } : scope;
  };
  return Object.freeze({
    /**
     * Start the first load's read while the page checks the session. Both
     * answer for the same cookie, so neither waits for the other, and the
     * server answers for whoever signed in. The load uses the read if it
     * still asks for the same page, and a session change drops it.
     */
    prefetch() {
      const scope = routeScope(location.hash, data.projects, getApp());
      early = { key: JSON.stringify(scope), response: api.bootstrap(withSwitch(scope)) };
      early.response.catch(() => {});
    },
    /** A session change drops the early read. */
    sessionChanged() { early = null; },
    async load() {
      const person = data.session?.userId, last = lastSwitch(), scope = routeScope(location.hash, data.projects, getApp());
      const first = early?.key === JSON.stringify(scope) ? { ...scope, response: early.response } : withSwitch(scope);
      early = null;
      try {
        const loaded = await bootstrap.load(first), opened = loaded?.projection?.selectedProjectId;
        // Another project opened than the one of this person's switch: they can no longer open it.
        if (person && last?.userId === person && !scope.projectId && !scope.taskId && opened && opened !== last.projectId) rememberSwitch(person, null);
        return loaded;
      } catch (error) {
        if (!(error instanceof ApiError) || ![403, 404].includes(error.status)) throw error;
        if (scope.taskId) return bootstrap.load({ view: 'metadata' });
        if (!scope.projectId) throw error;
        return bootstrap.load({ view: scope.view });
      }
    },
  });
}

/**
 * Reload the projection and every window the page shows beyond it. A live
 * (background) refresh never interrupts a load someone started: it waits for
 * that load, then refreshes whatever is shown by then.
 * @param {{data:any,bootstrap:any,reads:any,getApp:()=>any,getBridge:()=>any,getRecovery:()=>any,location?:{hash:string}}} options
 */
export function createProjectionReload({ data, bootstrap, reads, getApp, getBridge, getRecovery, location = globalThis.location }) {
  let projectionGeneration=0;
  const projectionScope=()=>{
    const context=getApp()?.context()??{};
    return JSON.stringify([data.session?.id,data.session?.userId,pageOf(location.hash,data.projects),context.view,context.projectId,context.taskId]);
  };

  /** The epic panel reads after its page, whose answer says which epics there are. @param {Promise<any>} page @param {{background:boolean}} options */
  async function withPanel(page,options){
    const result=await page,panel=result?.stale?null:await getBridge()?.readPanel(options);
    return panel?.stale?panel:result;
  }

  return async function reloadProjection(scope={}){
    const app=getApp(),recovery=getRecovery();
    if(scope.background){
      await bootstrap.idle();
      await reads.idle();
      // A change in a project that is no longer shown needs no refresh.
      if(scope.projectId&&scope.projectId!==app?.context().projectId)return {stale:true};
    }
    const generation=++projectionGeneration,requestedScope=projectionScope();
    const requestIsCurrent=()=>generation===projectionGeneration&&requestedScope===projectionScope();
    // A bootstrap's answer still fits while its page shows; a newer bootstrap drops it by itself.
    const stillShown=()=>requestedScope===projectionScope();
    const complete=(result)=>{
      if(requestIsCurrent()&&!result?.stale){recovery?.refreshSucceeded();app?.namePage();}
      return result;
    };
    try{
      const previous=app?.context(),previousName=data.projects.find((item)=>item.id===previous?.projectId)?.name;
      // A track, epic or milestone that changed moves no project, member or Pool item: the Roadmap reads its
      // tracks, epics and milestones alone. An epic's change may have moved its tasks, so then the lanes of the
      // view come too, and an open epic drawer reads its tasks and activity again.
      const structure=scope.hints?.length&&scope.hints.every(hint=>['track','epic','milestone'].includes(hint.entityType));
      if(structure&&previous?.view==='roadmap'&&previous.projectId&&scope.projectId===previous.projectId&&data.projects.some((item)=>item.id===previous.projectId)){
        const options={background:!!scope.background};
        return complete(scope.hints.some(hint=>hint.entityType==='epic')?await withPanel(reads.roadmap(previous.projectId,options),options):await reads.roadmapStructure(previous.projectId,options));
      }
      if(scope.viewOnly&&app&&previous?.projectId&&data.projects.some((item)=>item.id===previous.projectId)){
        // Hints of tasks, their blocks and checklists patch their cards. A
        // column that was re-spaced moved cards no hint names, so the Board
        // reads its cards again.
        if(previous.view==='board')return complete(scope.hints?.every(hint=>['task','task_block','checklist'].includes(hint.entityType)&&!hint.respaced)?await reads.patchBoard(previous.projectId,previous.board,scope.hints):await reads.board(previous.projectId,previous.board,{background:!!scope.background}));
        if(previous.view==='roadmap'){
          // Hints of tasks and their blocks name what changed in the lanes,
          // which read those tasks again with their counts. An open epic
          // drawer lists tasks, so it reads them again too. A live read waits
          // for a Load more someone started instead of cancelling it.
          const named=scope.hints?.every(hint=>['task','task_block'].includes(hint.entityType)&&!hint.respaced&&(hint.taskId??hint.entityId))?scope.hints.map(hint=>hint.taskId??hint.entityId):null,options={background:!!scope.background};
          return complete(await withPanel(named?reads.patchRoadmap(previous.projectId,named,options):reads.roadmap(previous.projectId,options),options));
        }
      }
      let loaded,destinationError;
      try { loaded=await bootstrap.load({...routeScope(location.hash,data.projects,app,scope),isCurrent:stillShown}); }
      catch(error) {
        if (!(error instanceof ApiError) || ![403,404].includes(error.status) || !requestIsCurrent()) throw error;
        destinationError=error;
        loaded=await bootstrap.load({view:'board',background:!!scope.background,isCurrent:stillShown});
      }
      if(loaded?.stale||!app)return loaded;
      if(leaveUnavailableProject(data,app,previous,previousName)||leaveAdminPage(data,app,previous))return loaded;
      if(destinationError){
        // A caller that opens something from another page reports it there instead.
        if(scope.routeErrors===false)return {...loaded,unavailable:true};
        recovery?.handleRouteError(destinationError,{background:!!scope.background});return {...loaded,error:destinationError};
      }
      // The load may bring what the address names, such as a project that was
      // new to this tab. Its page then loads as it does after a sign-in.
      const missing=app.context().view==='notfound';
      if(missing)app.resolveRoute();
      // Only the server knows the task of a file's address, whose page loads once more unless the server refused it.
      const {page,taskId}=readAddress(location.hash),unknownTask=page==='task'&&!taskId&&!['403','404'].includes(recovery?.pageError);
      const current=app.context(),found=missing&&(current.view!=='notfound'||unknownTask),bridge=getBridge();
      if(found){recovery?.clearPageError();app.refreshAfterDialog();}
      const readOptions={background:!!scope.background};
      // The bootstrap replaces only its own projection. Reload every window
      // shown beyond it: the Board cards, the open Pool scope, the open epic
      // drawer and the loaded account pages.
      const windows=[];
      if(current.modal?.type==='pool'||current.modal?.poolId)windows.push(reads.pool(current.projectId,toWireScope(current.poolTab),false,undefined,readOptions));
      if(bridge&&!found)windows.push(bridge.readPanel(readOptions));
      // Its error page went with that, so when the load fails, the page says so again. Retry reports its own failure.
      if(found)windows.push(bridge.loadCurrentRoute({reuseBootstrap:true,...readOptions}).catch((error)=>{if(scope.background)recovery?.handleRouteError(error);throw error;}));
      else if(current.view==='board'&&data.projects.some((item)=>item.id===current.projectId)){
        // A Board bootstrap carries the first page of each column for its filters.
        if(!reads.adoptBoard(current.projectId,current.board))windows.push(reads.board(current.projectId,current.board,readOptions));
      }
      else if(current.view==='roadmap')app.refreshRoadmap();
      else if(bridge&&['profile','users','settings'].includes(current.view))windows.push(bridge.loadCurrentRoute({refresh:true,background:!!scope.background}));
      else if(data.projects.some((item)=>item.id===current.projectId)){app.refreshCounts();if(current.view==='task')app.refreshTask(current.taskId);}
      else app.refresh();
      const results=await Promise.all(windows);
      return complete(results.find(result=>result?.stale)??loaded);
    }catch(error){
      if(scope.background&&requestIsCurrent())recovery?.refreshFailed(error);
      throw error;
    }
  };
}
