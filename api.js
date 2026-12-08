






import{getToken,getRefreshToken,setTokens,clearTokens,endSupportSession,isImpersonated,supportSessionCustomerId}from'./auth.js';
import{isStaffLoggedIn}from'./staff-auth.js';
import{useT}from'./lib/i18n.js';

const tErrors=useT('errors');

export const ORG_SLUG='mcserverhost';
const BASE=`/api/v1/orgs/${ORG_SLUG}`;








export const WROTE_AT_HEADER='Coritan-Wrote-At';
export const READ_AFTER_HEADER='Coritan-Read-After';
const READ_AFTER_KEY='_cor_read_after';
const READ_AFTER_MS=10000;
const MILLISECONDS=/^\d+$/;

function readAfterStore(){
try{
return window.sessionStorage;
}catch{
return null;
}
}


function readLastWrite(){
try{
const saved=JSON.parse(readAfterStore()?.getItem(READ_AFTER_KEY)||'null');
if(saved&&MILLISECONDS.test(String(saved.at))&&Number.isFinite(saved.seen))return saved;
}catch{}
return null;
}

let lastWrite=readLastWrite();


export function noteWroteAt(value){
const at=String(value??'').trim();
if(!MILLISECONDS.test(at))return;
lastWrite={at,seen:Date.now()};
try{
readAfterStore()?.setItem(READ_AFTER_KEY,JSON.stringify(lastWrite));
}catch{}
}


function readAfter(){
return lastWrite&&Date.now()-lastWrite.seen<READ_AFTER_MS?lastWrite.at:null;
}


export function withReadAfter(headers){
const after=readAfter();
if(after)headers[READ_AFTER_HEADER]=after;
return headers;
}

let refreshInFlight=null;

async function refreshAccessToken(){
if(refreshInFlight)return refreshInFlight;
refreshInFlight=(async()=>{
const refresh=getRefreshToken();
if(!refresh)return false;
const res=await fetch(`${BASE}/auth/refresh`,{
method:'POST',
headers:withReadAfter({'Content-Type':'application/json','Cache-Control':'no-cache'}),
body:JSON.stringify({refresh_token:refresh}),
cache:'no-store',
});
noteWroteAt(res.headers?.get(WROTE_AT_HEADER));
if(res.ok){
const data=await res.json();
setTokens(data.access_token,data.refresh_token);
return true;
}
if(res.status===401||res.status===403)return false;
const err=new Error('The API is restarting. Retry in a moment.');
err.status=res.status||503;
err.transient=true;
throw err;
})().finally(()=>{refreshInFlight=null;});
return refreshInFlight;
}

function expireSession(){



if(isImpersonated()){
const customerId=supportSessionCustomerId();
const restored=endSupportSession();
window.location.href=restored||isStaffLoggedIn()
?(customerId?`/staff/customers/${customerId}`:'/staff')
:'/login';
return;
}
clearTokens();
if(!window.location.pathname.startsWith('/login')){
window.location.href='/login?next='+encodeURIComponent(window.location.pathname+(window.location.search||''));
}
}


function queryString(params){
const search=new URLSearchParams();
for(const[key,value]of Object.entries(params||{})){
if(value===undefined||value===null||value==='')continue;
search.set(key,String(value));
}
const out=search.toString();
return out?`?${out}`:'';
}









let rateLimitedUntil=0;

function rateLimitWait(){
return Math.max(0,rateLimitedUntil-Date.now());
}

function noteRateLimit(res){
const seconds=parseRetryAfter(res)??1;
rateLimitedUntil=Math.max(rateLimitedUntil,Date.now()+seconds*1000);
}


const inFlight=new Map();

async function request(path,options={}){



const{query,idempotencyKey,public:publicRead=false,...init}=options;
const base=path.startsWith('/')?path:`${BASE}/${path}`;
const url=base+queryString(query);
const method=(init.method||'GET').toUpperCase();
const isPublic=publicRead&&method==='GET';

if(method==='GET'){
const wait=rateLimitWait();
if(wait>0){
const err=new ApiError(429,'Too many requests',{
retryAfter:Math.ceil(wait/1000),
});
err.transient=true;
throw err;
}

if(!init.signal&&!idempotencyKey){

const key=`${isPublic?'public ':`${readAfter()??''} `}${url}`;
const running=inFlight.get(key);
if(running)return running.then(cloneBody);
const started=send(url,init,idempotencyKey,isPublic).finally(()=>{
inFlight.delete(key);
});
inFlight.set(key,started);
return started;
}
}
return send(url,init,idempotencyKey,isPublic);
}


function cloneBody(value){
if(value==null||typeof value!=='object')return value;
try{
return structuredClone(value);
}catch{
return value;
}
}

async function send(url,init,idempotencyKey,isPublic=false){
const headers={...(init.headers||{})};
if(idempotencyKey)headers['Idempotency-Key']=idempotencyKey;
if(!isPublic)headers['Cache-Control']='no-cache';




const explicitAuth=Boolean(headers.Authorization);
const token=explicitAuth||isPublic?null:getToken();
if(token)headers['Authorization']=`Bearer ${token}`;
if(!(init.body instanceof FormData)&&init.body!==undefined){
headers['Content-Type']='application/json';
}

let res;
try{
res=await fetch(url,{...init,headers:withReadAfter(headers),cache:isPublic?'default':'no-store'});
}catch(err){
if(init.signal?.aborted)throw new DOMException('Aborted','AbortError');
const wrap=new ApiError(0,err?.message||'Network error');
wrap.transient=true;
throw wrap;
}
noteWroteAt(res.headers?.get(WROTE_AT_HEADER));

if(res.status===401&&token){
if(init.signal?.aborted)throw new DOMException('Aborted','AbortError');
try{
const refreshed=await refreshAccessToken();
if(refreshed){
headers['Authorization']=`Bearer ${getToken()}`;
res=await fetch(url,{...init,headers:withReadAfter(headers),cache:'no-store'});
noteWroteAt(res.headers?.get(WROTE_AT_HEADER));
}else{
expireSession();
throw new ApiError(401,'Session expired');
}
}catch(err){
if(err instanceof ApiError)throw err;
if(err?.transient||err?.status===502||err?.status===503){
throw new ApiError(503,'The API is restarting. Retry in a moment.');
}
throw err;
}
}

if(!res.ok){


const isRead=(init.method||'GET').toUpperCase()==='GET';
if(res.status===429&&isRead)noteRateLimit(res);
const err=await res.json().catch(()=>({detail:'Request failed'}));
const wrapped=new ApiError(res.status,err.detail||err.message||'Request failed',{
retryAfter:parseRetryAfter(res),
code:typeof err.code==='string'?err.code:null,
});
if(res.status===429)wrapped.transient=true;
throw wrapped;
}
if(res.status===204)return null;
return res.json();
}


export function formatApiDetail(detail){
if(detail==null||detail==='')return'Request failed';
if(typeof detail==='string')return detail;
if(Array.isArray(detail)){
return(
detail
.map((item)=>{
if(typeof item==='string')return item;

if(item&&typeof item.msg==='string')return item.msg.replace(/^Value error, /,'');
return formatApiDetail(item);
})
.filter(Boolean)
.join('; ')||'Request failed'
);
}
if(typeof detail==='object'){
if(Array.isArray(detail.errors)&&detail.errors.length){
return detail.errors.map((e)=>(typeof e==='string'?e:formatApiDetail(e))).join('; ');
}
if(typeof detail.detail==='string')return detail.detail;
if(typeof detail.message==='string')return detail.message;
try{
return JSON.stringify(detail);
}catch{
return'Request failed';
}
}
return String(detail);
}

export function formatApiError(err){
if(!err)return'Request failed';
if(err instanceof ApiError)return formatApiDetail(err.detail)||err.message;
return err.message||'Request failed';
}

function parseRetryAfter(res){
const raw=res?.headers?.get?.('Retry-After');
if(raw==null||raw==='')return null;
const seconds=Number(String(raw).trim());
return Number.isFinite(seconds)&&seconds>0?Math.round(seconds):null;
}

export class ApiError extends Error{
constructor(status,message,extras){
super(formatApiDetail(message));
this.status=status;
this.detail=message;
this.retryAfter=extras&&extras.retryAfter!=null?extras.retryAfter:null;
this.code=extras&&extras.code?extras.code:null;
}
}

export const api=Object.assign(request,{






get(path,opts={}){
return request(path,{method:'GET',...opts});
},
post(path,body,opts={}){
return request(path,{
method:'POST',
body:body!=null?JSON.stringify(body):undefined,
...opts,
});
},
patch(path,body,opts={}){
return request(path,{
method:'PATCH',
body:body!=null?JSON.stringify(body):undefined,
...opts,
});
},
put(path,body,opts={}){
return request(path,{
method:'PUT',
body:body!=null?JSON.stringify(body):undefined,
...opts,
});
},
delete(path,opts={}){
return request(path,{method:'DELETE',...opts});
},
upload(path,formData,opts={}){
return request(path,{method:'POST',body:formData,...opts});
},

uploadWithProgress(path,formData,{query,onProgress,signal}={}){
const url=(path.startsWith('/')?path:`${BASE}/${path}`)+queryString(query);
return xhrTransfer({
method:'POST',
url,
body:formData,
onProgress,
signal,
progressOn:'upload',
});
},

downloadWithProgress(path,{query,onProgress,signal,knownSize,filenameHint}={}){
const url=(path.startsWith('/')?path:`${BASE}/${path}`)+queryString(query);
return xhrTransfer({
method:'GET',
url,
responseType:'blob',
onProgress,
signal,
knownSize,
filenameHint,
progressOn:'download',
});
},

async getBlob(path,opts={}){
const url=path.startsWith('/')?path:`${BASE}/${path}`;
const headers={'Cache-Control':'no-cache'};
const token=getToken();
if(token)headers.Authorization=`Bearer ${token}`;
let res;
try{
res=await fetch(url,{method:'GET',headers:withReadAfter(headers),cache:'no-store',signal:opts.signal});
}catch(err){
if(opts.signal?.aborted||err?.name==='AbortError'){
throw new DOMException('Aborted','AbortError');
}
throw new ApiError(0,err?.message||'Network error');
}
noteWroteAt(res.headers?.get(WROTE_AT_HEADER));
if(res.status===401&&token){
try{
const refreshed=await refreshAccessToken();
if(refreshed){
headers.Authorization=`Bearer ${getToken()}`;
res=await fetch(url,{method:'GET',headers:withReadAfter(headers),cache:'no-store',signal:opts.signal});
noteWroteAt(res.headers?.get(WROTE_AT_HEADER));
}else{
expireSession();
throw new ApiError(401,'Session expired');
}
}catch(err){
if(err instanceof ApiError)throw err;
throw new ApiError(503,'The API is restarting. Retry in a moment.');
}
}
if(!res.ok){
const err=await res.json().catch(()=>({detail:'Download failed'}));
throw new ApiError(res.status,err.detail||err.message||'Download failed');
}
return res.blob();
},
});

function bindAbort(xhr,signal){
if(!signal)return()=>{};
if(signal.aborted){
xhr.abort();
return()=>{};
}
const onAbort=()=>xhr.abort();
signal.addEventListener('abort',onAbort);
return()=>signal.removeEventListener('abort',onAbort);
}

function triggerBlobDownload(blob,filename){
const a=document.createElement('a');
a.href=URL.createObjectURL(blob);
a.download=filename;
a.click();
URL.revokeObjectURL(a.href);
}

function xhrTransfer({method,url,body,onProgress,signal,responseType,knownSize,filenameHint,progressOn}){
let xhr=null;
const promise=new Promise((resolve,reject)=>{
xhr=new XMLHttpRequest();
xhr.open(method,url);
if(responseType)xhr.responseType=responseType;
const token=getToken();
if(token)xhr.setRequestHeader('Authorization',`Bearer ${token}`);
xhr.setRequestHeader('Cache-Control','no-cache');
for(const[name,value]of Object.entries(withReadAfter({})))xhr.setRequestHeader(name,value);
const unbind=bindAbort(xhr,signal);
const progressTarget=progressOn==='upload'?xhr.upload:xhr;
progressTarget.onprogress=(ev)=>{
if(!onProgress)return;
const loaded=ev.loaded||0;
const total=ev.lengthComputable?ev.total:(knownSize||0);
onProgress({
loaded,
total:total||null,
pct:total?Math.min(100,Math.round((loaded/total)*100)):null,
});
};
xhr.onabort=()=>{
unbind();
reject(new DOMException('Cancelled','AbortError'));
};
xhr.onload=async()=>{
unbind();
noteWroteAt(xhr.getResponseHeader(WROTE_AT_HEADER));
if(xhr.status===401&&token){
try{
const refreshed=await refreshAccessToken();
if(!refreshed){
expireSession();
reject(new ApiError(401,'Session expired'));
return;
}
const retry=await fetch(url,{
method,
headers:withReadAfter({Authorization:`Bearer ${getToken()}`,'Cache-Control':'no-cache'}),
body:method==='POST'?body:undefined,
signal,
cache:'no-store',
});
noteWroteAt(retry.headers?.get(WROTE_AT_HEADER));
if(!retry.ok){
reject(new ApiError(retry.status,`Request failed (${retry.status})`));
return;
}
if(responseType==='blob'){
const blob=await retry.blob();
const expected=Number(retry.headers.get('Content-Length'))||Number(knownSize)||0;
if(expected&&blob&&blob.size<expected){
reject(new Error(tErrors('download.incomplete',{got:blob.size,expected})));
return;
}
const cd=retry.headers.get('Content-Disposition')||'';
const match=/filename\*=UTF-8''([^;]+)|filename="([^"]+)"/.exec(cd);
const filename=decodeURIComponent(match?.[1]||match?.[2]||'')||filenameHint||'download';
triggerBlobDownload(blob,filename);
resolve({filename});
return;
}
resolve(await retry.json().catch(()=>({})));
}catch(e){
reject(e?.name==='AbortError'?new DOMException('Cancelled','AbortError'):e);
}
return;
}
if(xhr.status<200||xhr.status>=300){
let detail=`Request failed (${xhr.status})`;
try{
const parsed=JSON.parse(xhr.responseText||'{}');
if(typeof parsed.detail==='string')detail=parsed.detail;
}catch{}
reject(new ApiError(xhr.status,detail));
return;
}
if(responseType==='blob'){
const blob=xhr.response;
const expected=Number(xhr.getResponseHeader('Content-Length'))||Number(knownSize)||0;
if(expected&&blob&&blob.size<expected){
reject(new Error(tErrors('download.incomplete',{got:blob.size,expected})));
return;
}
const cd=xhr.getResponseHeader('Content-Disposition')||'';
const match=/filename\*=UTF-8''([^;]+)|filename="([^"]+)"/.exec(cd);
const filename=decodeURIComponent(match?.[1]||match?.[2]||'')||filenameHint||'download';
triggerBlobDownload(blob,filename);
resolve({filename});
return;
}
try{
resolve(JSON.parse(xhr.responseText||'{}'));
}catch{
resolve({});
}
};
xhr.onerror=()=>{
unbind();
reject(new ApiError(0,'Network error'));
};
xhr.send(body||null);
});
promise.abort=()=>xhr?.abort();
return promise;
}

export function isAbortError(err){
return err?.name==='AbortError'||err?.code===20
||(typeof err?.message==='string'&&/abort|cancel/i.test(err.message));
}

export{refreshAccessToken};
