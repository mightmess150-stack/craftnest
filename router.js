










import{h,Component,options as preactOptions}from'./vendor/preact.mjs';
import{useState,useEffect,useLayoutEffect}from'./vendor/hooks.mjs';
import htm from'./vendor/htm.mjs';
import{isLoggedIn}from'./auth.js';
import{isStaffLoggedIn}from'./staff-auth.js';
import{MainLayout}from'./components/layout.js';
import{NotFound}from'./components/not-found.js';
import{MaintenancePage,maintenanceApplies}from'./components/maintenance.js';
import{useBranding}from'./lib/branding.js';
import{PageSkeleton}from'./components/skeleton.js';
import{confirmLeaveAsync,shouldBlockLeave}from'./lib/leave-guards.js';
import{assetPrefix,useT,whenNamespacesReady,whenTranslationsReady}from'./lib/i18n.js';
import{applyDirection,currentLanguage,detectLanguage,localizedPath,onTranslationsLoaded,splitLocale}from'./lib/i18n.js';
import{NOT_FOUND_META,setDocumentMeta,syncDocumentMeta}from'./lib/seo.js';
import{installMetaTranslator}from'./lib/seo-locale.js';
import{createShellRecovery}from'./lib/stale-shell.js';
import{ensureStylesheet}from'./lib/stylesheets.js';
import{pageView}from'./lib/tags.js';
import{reportError}from'./lib/tag-items.js';

const html=htm.bind(h);
const te=useT('errors');
const tn=useT('navigation');


installMetaTranslator();









export function localePath(path){
return localizedPath(path,currentLanguage());
}


export function localeHref(code){
return`${localizedPath(getCurrentHref(),code)}${location.hash||''}`;
}




const _previousVnode=preactOptions.vnode;
preactOptions.vnode=(vnode)=>{
if(vnode.type==='a'&&!(vnode.props&&vnode.props.hreflang)){
const href=vnode.props&&vnode.props.href;
if(typeof href==='string'&&href.charCodeAt(0)===47&&href.charCodeAt(1)!==47){
const localized=localePath(href);
if(localized!==href)vnode.props.href=localized;
}
}
if(_previousVnode)_previousVnode(vnode);
};








const PENDING_GRACE_MS=250;


const SHELL_PROBE_TIMEOUT_MS=8000;








const shellRecovery=createShellRecovery({
ownPrefix:assetPrefix,
fetchShell:async()=>{
const init={
cache:'no-store',
credentials:'same-origin',
headers:{Accept:'text/html'},
};
if(typeof AbortSignal!=='undefined'&&typeof AbortSignal.timeout==='function'){
init.signal=AbortSignal.timeout(SHELL_PROBE_TIMEOUT_MS);
}
const res=await fetch(getCurrentHref(),init);
const type=res.headers.get('content-type')||'';
if(!type.toLowerCase().includes('text/html'))throw new Error(`shell answered ${type||res.status}`);
return res.text();
},
reload:()=>location.reload(),
storage:(()=>{
try{
return window.sessionStorage||null;
}catch{
return null;
}
})(),
});

let _routes=[];
const _componentCache=new Map();

let _lastRendered=null;

export function registerRoutes(routes){
_routes=routes;
}

function cacheKey(route){
return route.module||route.path;
}










export function primeComponent(moduleKey,component){
if(!moduleKey||typeof component!=='function')return;
whenTranslationsReady().then(()=>{
_componentCache.set(moduleKey,component);
});
}

async function resolveComponent(route){
const key=cacheKey(route);
if(_componentCache.has(key))return _componentCache.get(key);

const styled=ensureStylesheet(route.css||'app');
if(route.component){
await styled;
_componentCache.set(key,route.component);
return route.component;
}
if(typeof route.load!=='function'){
throw new Error('Route has no component or load()');
}






const copy=!readsCopy(route)
?Promise.resolve()
:Array.isArray(route.ns)?whenNamespacesReady(route.ns):whenTranslationsReady();
const[mod]=await Promise.all([route.load(),copy,styled]);
const resolved=typeof mod==='function'?mod:null;
if(!resolved)throw new Error('Route load() did not return a component');
_componentCache.set(key,resolved);
return resolved;
}






export function readsCopy(route){
if(!route)return true;
return!(route.staff||String(route.module||'').startsWith('staff-auth-'));
}

let _afterStaffLanding=null;







export function startCopyOnStorefrontRoute(start){
_afterStaffLanding=typeof start==='function'?start:null;
}








export function shellKind(route){
if(route.staff&&route.shell!=='bare')return'staff';
if(route.shell==='bare')return'bare';
const mod=route.module||'';
if(mod.startsWith('auth-')||mod.startsWith('staff-auth-'))return'bare';
return'main';
}












export function isPanelRoute(route,path,signedIn=false){


if(!route||!(route.auth||route.staff||(route.panelWhenSignedIn&&signedIn)))return false;
const pathname=String(path||'').split('?')[0];
return!(pathname==='/community'||pathname.startsWith('/community/'));
}






let _StaffLayout=null;
let _staffLayoutLoad=null;

function loadStaffLayout(){
if(!_staffLayoutLoad){
_staffLayoutLoad=import('./components/staff-layout.js').then((m)=>{
_StaffLayout=m.StaffLayout;
return _StaffLayout;
});
_staffLayoutLoad.catch(()=>{
_staffLayoutLoad=null;
});
}
return _staffLayoutLoad;
}


export function prefetchRoute(path){
const pathname=splitLocale((path||'/').split('?')[0].split('#')[0]||'/').path;
const match=matchRoute(pathname);
if(!match)return;
const{route}=match;
if(route.staff&&!isStaffLoggedIn())return;
if(route.auth&&!isLoggedIn())return;
if(shellKind(route)==='staff')loadStaffLayout().catch(()=>{});
const key=cacheKey(route);
if(_componentCache.has(key)||route.component)return;
if(typeof route.load!=='function')return;
resolveComponent(route).catch(()=>{

});
}

export function prefetchPanelRoutes(paths){
for(const path of paths)prefetchRoute(path);
}





export async function warmCurrentRoute(){
const path=getCurrentPath();
const match=matchRoute(path);
if(!match)return;

const{route}=match;
if(route.staff&&!isStaffLoggedIn()){
const next=getCurrentHref();
redirectBeforeMount(`/staff/login?next=${encodeURIComponent(next)}`);
const loginMatch=matchRoute('/staff/login');
if(!loginMatch)return;
try{
await resolveComponent(loginMatch.route);
}catch{

}
return;
}
if(route.auth&&!isLoggedIn()){
const next=getCurrentHref();
redirectBeforeMount(`/login?next=${encodeURIComponent(next)}`);
const loginMatch=matchRoute('/login');
if(!loginMatch)return;
try{
await resolveComponent(loginMatch.route);
}catch{

}
return;
}

if(shellKind(route)==='staff')loadStaffLayout().catch(()=>{});
try{
await resolveComponent(route);
}catch{

}
}

function serverPanelId(pathname){
const match=String(pathname||'').match(/^\/servers\/([^/]+)/);
return match?match[1]:null;
}











const TRAIL_MAX=24;

function historyState(){
const state=window.history.state;
return state&&typeof state==='object'?state:{};
}

function historyIndex(){
const n=historyState().mcshIndex;
return Number.isInteger(n)?n:null;
}

function historyTrail(){
const trail=historyState().mcshTrail;
return Array.isArray(trail)?trail.filter((href)=>typeof href==='string'):[];
}


let _index=null;

function stampLanding(){
if(typeof window==='undefined')return;
_index=historyIndex();
if(_index!==null)return;
_index=0;
try{
window.history.replaceState({...historyState(),mcshIndex:0},'',location.href);
}catch{

}
}
stampLanding();


function replaceHere(url){
window.history.replaceState({...historyState(),mcshIndex:_index??0},'',url);
}


function redirectBeforeMount(url){
replaceHere(url);
_href=getCurrentHref();
}


const GUARD_SETTLE_MS=1000;

let _skipGuardOnce=false;












export function closeTo(href){
const target=href||'/';
const trail=historyTrail();
const at=trail.lastIndexOf(target);
if(at!==-1){

skipNextGuard();
window.history.go(at-trail.length);
return;
}
navigate(target,{replace:true,skipLeaveGuard:true});
}








export function navigate(path,options=false){
const replace=typeof options==='object'&&options!==null?Boolean(options.replace):Boolean(options);
const skipLeave=typeof options==='object'&&options!==null&&options.skipLeaveGuard;


const requested=path||'/';
const target=splitLocale(requested.split(/[?#]/)[0]).locale?requested:localePath(requested);
const nextUrl=unlocalized(requested);
const nextNoHash=nextUrl.split('#')[0]||'/';
const nextPathname=nextNoHash.split('?')[0]||'/';
const current=`${location.pathname}${location.search||''}${
location.hash||''
}`;
if(target===current){
if(target.includes('#')){
const id=target.split('#')[1];
document.getElementById(id)?.scrollIntoView({behavior:'smooth'});
}
return;
}
if(
nextPathname===getCurrentPath()
&&target.split('#')[0]===`${location.pathname}${location.search||''}`
&&nextUrl.includes('#')
){
const id=nextUrl.split('#')[1];
document.getElementById(id)?.scrollIntoView({behavior:'smooth'});
return;
}
const fromHref=getCurrentHref();
const fromPanel=serverPanelId(getCurrentPath());
const toPanel=serverPanelId(nextPathname);
const leavingPanel=Boolean(fromPanel)&&fromPanel!==toPanel;
if(!skipLeave&&leavingPanel&&shouldBlockLeave({from:fromHref,to:nextNoHash,leavingPanel})){


confirmLeaveAsync({from:fromHref,to:nextNoHash,leavingPanel}).then((leave)=>{
if(leave)navigate(nextUrl,{replace,skipLeaveGuard:true});
});
return;
}



if(detectLanguage(target.split(/[?#]/)[0])!==currentLanguage()&&typeof location.assign==='function'){
if(replace)location.replace(target);
else location.assign(target);
return;
}

prefetchRoute(nextPathname);
rememberScroll();
_pendingKind='push';
if(replace){
replaceHere(target);
}else{
_index=(_index??0)+1;
const mcshTrail=[...historyTrail(),fromHref].slice(-TRAIL_MAX);
window.history.pushState({mcshIndex:_index,mcshTrail},'',target);
}
window.dispatchEvent(new PopStateEvent('popstate'));
const hash=location.hash;
if(hash){
requestAnimationFrame(()=>{
document.querySelector(hash)?.scrollIntoView({behavior:'smooth'});
});
}
}






export function getCurrentPath(){
return splitLocale(addressPath()).path;
}


function addressPath(){
return location.pathname||'/';
}


function addressHref(){
return`${addressPath()}${location.search||''}`;
}


function unlocalized(path){
const raw=String(path||'/');
const cut=raw.search(/[?#]/);
const head=cut<0?raw:raw.slice(0,cut);
return`${splitLocale(head).path}${cut<0?'':raw.slice(cut)}`;
}







export function getCurrentHref(){
return`${getCurrentPath()}${location.search||''}`;
}








let _href=typeof window!=='undefined'?getCurrentHref():'/';
const _hrefListeners=new Set();

function commitHref(href){
_href=href;
for(const fn of _hrefListeners)fn(href);
}


export function useLocationHref(){
const[href,setHref]=useState(()=>_href);
useEffect(()=>{
_hrefListeners.add(setHref);
setHref(_href);
return()=>_hrefListeners.delete(setHref);
},[]);
return href;
}


export function getQuery(){
const out={};
for(const[key,value]of new URLSearchParams(location.search||'')){
out[key]=value;
}
return out;
}








const _scrollByKey=new Map();
let _scrollKey='initial';
let _pendingKind=null;
let _navKind='push';

if(typeof history!=='undefined'&&'scrollRestoration'in history){
history.scrollRestoration='manual';
}

function historyKey(){
return`${location.pathname}${location.search||''}`;
}

function rememberScroll(){
_scrollByKey.set(_scrollKey,window.scrollY||0);
}










const IN_PAGE_PARAMS=['tab','dir','scheduleId'];





function sameModule(a,b){
const left=matchRoute(a.split('?')[0]);
const right=matchRoute(b.split('?')[0]);
if(!left||!right)return false;
if(cacheKey(left.route)!==cacheKey(right.route))return false;
const id=(params)=>JSON.stringify(
Object.entries(params).filter(([k])=>!IN_PAGE_PARAMS.includes(k)).sort(),
);
return id(left.params)===id(right.params);
}

function applyScroll(previousKey,nextKey,restored){
if(restored&&_scrollByKey.has(nextKey)){
window.scrollTo(0,_scrollByKey.get(nextKey));
return;
}
if(previousKey&&sameModule(previousKey,nextKey))return;
if(!location.hash)window.scrollTo(0,0);
}









let _scrollTodo=null;

function decodePart(part){
try{
return decodeURIComponent(part);
}catch{
return part;
}
}

function matchPath(pattern,path){
const patternParts=pattern.split('/').filter(Boolean);
const pathParts=path.split('/').filter(Boolean);
const last=patternParts[patternParts.length-1]||'';
const splat=last.startsWith(':')&&last.endsWith('*');



if(splat){
const prefix=patternParts.slice(0,-1);
if(pathParts.length<prefix.length)return null;
const params={};
for(let i=0;i<prefix.length;i++){
if(prefix[i].startsWith(':')){
params[prefix[i].slice(1)]=decodePart(pathParts[i]);
}else if(prefix[i]!==pathParts[i]){
return null;
}
}
params[last.slice(1,-1)]=pathParts.slice(prefix.length).map(decodePart).join('/');
return params;
}

if(patternParts.length!==pathParts.length)return null;
const params={};
for(let i=0;i<patternParts.length;i++){
if(patternParts[i].startsWith(':')){
params[patternParts[i].slice(1)]=decodePart(pathParts[i]);
}else if(patternParts[i]!==pathParts[i]){
return null;
}
}
return params;
}

function matchRoute(path){
for(const route of _routes){
const params=matchPath(route.path,path);
if(params!==null)return{route,params};
}
return null;
}


export function currentRoute(){
return matchRoute(getCurrentPath())?.route||null;
}





function LoadingShell({shape='list'}){
return html`
    <div class="mcsh-route-loading-wrap" aria-busy="true" aria-live="polite">
      <p class="mcsh-muted mcsh-route-loading mcsh-sr-only">${tn('router.loading')}</p>
      <${PageSkeleton} shape=${shape} />
    </div>
  `;
}








function leaveForHome(event){
event.preventDefault();
location.assign('/');
}

function RouteLoadError({onRetry}){
return html`
    <div class="mcsh-page mcsh-fade-in">
      <div class="mcsh-wrap" style="padding-top:5rem;text-align:center">
        <h1 class="mcsh-h2">${te('route.couldNotLoad')}</h1>
        <p class="mcsh-lede">${te('route.checkConnection')}</p>
        <div class="mcsh-hero__actions">
          <button type="button" class="mcsh-btn mcsh-btn-accent" onClick=${onRetry}>${te('route.retry')}</button>
          <a class="mcsh-btn mcsh-btn-ghost" href="/" onClick=${leaveForHome}>${tn('router.backToHome')}</a>
        </div>
      </div>
    </div>
  `;
}

function defaultShape(shell){
if(shell==='bare')return'auth';
if(shell==='staff')return'list';
return'marketing';
}


function StaffShell({children}){
const[Layout,setLayout]=useState(()=>_StaffLayout);
const[error,setError]=useState(null);

useEffect(()=>{
if(Layout)return undefined;
let cancelled=false;
loadStaffLayout().then(
(loaded)=>{
if(!cancelled)setLayout(()=>loaded);
},
(err)=>{
const report=(outcome)=>{
if(cancelled||outcome==='reloading')return;
setError(err||new Error('Failed to load the staff console'));
};
shellRecovery.recover(err).then(report,()=>report('unknown'));
},
);
return()=>{
cancelled=true;
};
},[Layout]);

if(error)return html`<${RouteLoadError} onRetry=${()=>location.reload()} />`;
if(!Layout)return html`<${LoadingShell} shape="list" />`;
return html`<${Layout}>${children}<//>`;
}













class PageBoundary extends Component{
constructor(props){
super(props);
this.state={failed:null};
}

static getDerivedStateFromError(error){
return{failed:error};
}

componentDidCatch(error){
console.error('MCServerHost page failed to render',error);
reportError(error,true);
}

componentDidUpdate(prev){

if(prev.route!==this.props.route&&this.state.failed){
this.setState({failed:null});
}
}

render(){
if(this.state.failed){
return html`<${RouteLoadError} onRetry=${()=>this.setState({failed:null})} />`;
}
return this.props.children;
}
}


let _routePending=false;
const _pendingListeners=new Set();

function setRoutePending(next){
if(_routePending===next)return;
_routePending=next;
for(const fn of _pendingListeners)fn(next);
}

export function useRoutePending(){
const[pending,setPending]=useState(_routePending);
useEffect(()=>{
_pendingListeners.add(setPending);
setPending(_routePending);
return()=>_pendingListeners.delete(setPending);
},[]);
return pending;
}

function LazyPage({route,params,shell}){
const key=cacheKey(route);
const[,bump]=useState(0);
const[error,setError]=useState(null);
const[waited,setWaited]=useState(false);
const Component=route.component||_componentCache.get(key)||null;

if(Component){
_lastRendered={key,Component,params,shell};
}

useLayoutEffect(()=>{
if(!Component||!_scrollTodo)return;
const todo=_scrollTodo;
_scrollTodo=null;
applyScroll(todo.previousKey,todo.nextKey,todo.restored);
},[Component]);

useEffect(()=>{
if(Component){
setWaited(false);
return undefined;
}
const timer=setTimeout(()=>setWaited(true),PENDING_GRACE_MS);
return()=>clearTimeout(timer);
},[key,Component]);

useEffect(()=>{
if(Component)return undefined;
setRoutePending(true);
return()=>setRoutePending(false);
},[key,Component]);

useEffect(()=>{
if(Component){
setError(null);
return undefined;
}
if(!route.component&&typeof route.load!=='function'){
setError(new Error('Route has no component or load()'));
return undefined;
}
let cancelled=false;
setError(null);
resolveComponent(route)
.then(()=>{
if(!cancelled){
setError(null);
bump((n)=>n+1);
}
})
.catch((err)=>{




const report=(outcome)=>{
if(cancelled||outcome==='reloading')return;
setError(err||new Error('Failed to load page'));
};
shellRecovery.recover(err).then(report,()=>report('unknown'));
});
return()=>{
cancelled=true;
};
},[key,Component]);

if(error){



return html`<${RouteLoadError} onRetry=${()=>location.reload()} />`;
}

if(Component){


return html`<${PageBoundary} route=${key}><${Component} ...${params} /><//>`;
}

const held=_lastRendered;
if(!waited&&held&&held.Component&&held.shell===shell){
const Held=held.Component;
return html`
      <div class="mcsh-route-pending" aria-busy="true" aria-live="polite">
        <${Held} ...${held.params} />
      </div>
    `;
}

return html`<${LoadingShell} shape=${route.skeleton||defaultShape(shell)} />`;
}
















function skipNextGuard(){
_skipGuardOnce=true;
setTimeout(()=>{_skipGuardOnce=false;},GUARD_SETTLE_MS);
}

function guardedPop(from,to){
const fromPanel=serverPanelId(from.split('?')[0]);
const leavingPanel=Boolean(fromPanel)&&fromPanel!==serverPanelId(to.split('?')[0]);
const ctx={from,to,leavingPanel};
const reason=shouldBlockLeave(ctx);
if(!reason)return false;


const landedIndex=historyIndex();
const delta=(landedIndex!==null&&_index!==null&&landedIndex-_index)||-1;
try{
window.history.go(-delta);
}catch{

}
confirmLeaveAsync({...ctx,reason}).then((leave)=>{
if(!leave)return;



skipNextGuard();
if(getCurrentHref()===to)window.dispatchEvent(new PopStateEvent('popstate'));
else window.history.go(delta);
});
return true;
}

export function Router(){
const[location,setLocation]=useState(()=>_href);
const[,setCopyVersion]=useState(0);



useEffect(()=>onTranslationsLoaded(()=>setCopyVersion((n)=>n+1)),[]);

useEffect(()=>{
const handler=()=>{
const to=getCurrentHref();
const programmatic=_pendingKind==='push';


const skipGuard=!programmatic&&_skipGuardOnce;
if(!programmatic)_skipGuardOnce=false;
if(!programmatic&&!skipGuard&&to!==_href&&guardedPop(_href,to)){
_pendingKind=null;
return;
}
_index=historyIndex()??_index;


rememberScroll();
_navKind=_pendingKind||'pop';
_pendingKind=null;
commitHref(to);
setLocation(to);
};
window.addEventListener('popstate',handler);
return()=>window.removeEventListener('popstate',handler);
},[]);

const currentPath=location.split('?')[0]||'/';
const match=matchRoute(currentPath);



const branding=useBranding();
const underMaintenance=maintenanceApplies(branding,currentPath,{staff:isStaffLoggedIn()});

useEffect(()=>{
if(match)syncDocumentMeta(currentPath,location.includes('?')?location.slice(location.indexOf('?')):'');
else setDocumentMeta(NOT_FOUND_META);
applyDirection(undefined,currentPath);
document.documentElement.classList.toggle(
'mcsh-panel-route',
Boolean(match)&&isPanelRoute(match.route,currentPath,isLoggedIn()),
);
},[location,currentPath,Boolean(match)]);




useEffect(()=>{
pageView(addressHref());
},[location]);



useLayoutEffect(()=>{
const previousKey=_scrollKey;
const nextKey=historyKey();
const restored=_navKind==='pop'&&_scrollByKey.has(nextKey);
_scrollKey=nextKey;
const route=match?.route;
const ready=Boolean(route&&(route.component||_componentCache.has(cacheKey(route))));
if(ready){
_scrollTodo=null;
applyScroll(previousKey,nextKey,restored);
}else{
_scrollTodo={previousKey,nextKey,restored};
}
},[location,currentPath,Boolean(match)]);




useEffect(()=>{
if(!_afterStaffLanding||(match&&!readsCopy(match.route)))return;
const start=_afterStaffLanding;
_afterStaffLanding=null;
const own=match&&Array.isArray(match.route.ns)?whenNamespacesReady(match.route.ns):Promise.resolve();
own.then(start,start);
},[currentPath,Boolean(match)]);

const unresolved=!match||Boolean(match.route.auth&&!isLoggedIn());
useEffect(()=>{
if(unresolved)ensureStylesheet('app');
},[unresolved]);

if(underMaintenance){
return html`<${MaintenancePage} maintenance=${branding.maintenance} />`;
}

if(!match){
return html`
      <${MainLayout}>
        <${NotFound} />
      <//>
    `;
}

const{route,params}=match;
if(route.staff&&!isStaffLoggedIn()){
navigate('/staff/login?next='+encodeURIComponent(location));
return html`
      <div class="mcsh-page" aria-busy="true">
        <p class="mcsh-muted mcsh-route-loading mcsh-sr-only">${te('route.takingYouToStaffSignIn')}</p>
        <${PageSkeleton} shape="auth" />
      </div>
    `;
}
if(route.auth&&!isLoggedIn()){
navigate('/login?next='+encodeURIComponent(location));
return html`
      <${MainLayout}>
        <div class="mcsh-page" aria-busy="true">
          <p class="mcsh-muted mcsh-route-loading mcsh-sr-only">${te('route.takingYouToLogIn')}</p>
          <${PageSkeleton} shape="auth" />
        </div>
      <//>
    `;
}

const shell=shellKind(route);
const page=html`<${LazyPage} route=${route} params=${params} shell=${shell} />`;


if(shell==='bare')return page;
if(shell==='staff')return html`<${StaffShell}>${page}<//>`;
return html`<${MainLayout}>${page}<//>`;
}
