

















import{useEffect,useRef,useState}from'../vendor/hooks.mjs';
import{AUTH_EVENT}from'../auth.js';








export const MAX_ENTRIES=300;






const entries=new Map();
let epoch=0;


function trim(){
if(entries.size<=MAX_ENTRIES)return;
for(const[key,entry]of entries){
if(entry.subs.size||entry.flights)continue;
entries.delete(key);
if(entries.size<=MAX_ENTRIES)return;
}
}

function entryFor(key){
let entry=entries.get(key);
if(entry){

entries.delete(key);
entries.set(key,entry);
return entry;
}
entry={data:null,has:false,at:0,mark:'',error:null,flight:null,flights:0,asked:0,landed:0,subs:new Set()};
entries.set(key,entry);
trim();
return entry;
}


export function size(){
return entries.size;
}

function tell(entry){
for(const fn of[...entry.subs])fn();
}






export function version(key){
const entry=entries.get(key);
return entry?`${entry.has?entry.at:''}:${entry.error?'x':''}`:'';
}


export function peek(key){
const entry=entries.get(key);
return entry&&entry.has?{data:entry.data,at:entry.at}:null;
}


export function isFresh(key,ttl,now=Date.now()){
const entry=entries.get(key);
return Boolean(entry&&entry.has&&now-entry.at<ttl);
}


export function subscribe(key,fn){
const entry=entryFor(key);
entry.subs.add(fn);
return()=>{
entry.subs.delete(fn);

if(entries.get(key)===entry)entryFor(key);
};
}






export function lastError(key){
return entries.get(key)?.error||null;
}







function markOf(data){
let text;
try{
text=JSON.stringify(data);
}catch{
return'';
}
if(typeof text!=='string')return'';
let a=0xdeadbeef;
let b=0x41c6ce57;
for(let i=0;i<text.length;i+=1){
const c=text.charCodeAt(i);
a=Math.imul(a^c,2654435761);
b=Math.imul(b^c,1597334677);
}
a=Math.imul(a^(a>>>16),2246822507)^Math.imul(b^(b>>>13),3266489909);
b=Math.imul(b^(b>>>16),2246822507)^Math.imul(a^(a>>>13),3266489909);
return`${text.length}:${(4294967296*(2097151&b)+(a>>>0)).toString(36)}`;
}







export function publish(key,data,now=Date.now()){
const entry=entryFor(key);
const mark=markOf(data);

const unchanged=entry.has&&(entry.data===data||(mark!==''&&mark===entry.mark));
if(!unchanged)entry.data=data;
entry.mark=mark;
entry.has=true;
entry.at=now;
const hadError=entry.error!=null;
entry.error=null;
if(!unchanged||hadError)tell(entry);
return entry.data;
}


export function patch(key,fn){
const entry=entryFor(key);
return publish(key,fn(entry.has?entry.data:null));
}









export function fetchInto(key,load,{force=false}={}){
const entry=entryFor(key);
if(entry.flight&&!force)return entry.flight;
const started=epoch;
entry.asked+=1;
entry.flights+=1;
const turn=entry.asked;

const counts=()=>started===epoch&&turn>entry.landed&&entries.get(key)===entry;
const flight=Promise.resolve()
.then(()=>load(undefined))
.then((data)=>{
if(!counts())return data;
entry.landed=turn;
return publish(key,data);
})
.catch((err)=>{
if(counts()){
entry.landed=turn;
entry.error=err;
tell(entry);
}
throw err;
})
.finally(()=>{
entry.flights-=1;
if(entry.flight===flight)entry.flight=null;
});
entry.flight=flight;
return flight;
}


export function warm(key,load,ttl=20000){
if(isFresh(key,ttl)||entries.get(key)?.flight)return Promise.resolve();
return fetchInto(key,load).then(()=>undefined,()=>undefined);
}





export function markStale(key){
for(const[name,entry]of entries){
if(name===key||name.startsWith(`${key}:`))entry.at=0;
}
}






export function forgetAll(){
epoch+=1;

for(const[key,entry]of[...entries]){
entry.data=null;
entry.has=false;
entry.at=0;
entry.mark='';
entry.error=null;
entry.flight=null;
if(entry.subs.size)tell(entry);
else entries.delete(key);
}
}


export const FRESH_MS=20000;

if(typeof window!=='undefined'){



window.addEventListener(AUTH_EVENT,(event)=>{
const detail=event?.detail;
if(detail?.type!=='refresh'&&!detail?.quiet)forgetAll();
});
window.addEventListener('storage',(event)=>{
if(event.storageArea===window.localStorage&&event.key==null)forgetAll();
});
}














export function useResource(key,load,{words=(err)=>err?.message||'',ttl=FRESH_MS}={}){
const[,redraw]=useState(0);
const drawn=useRef('');
const loadRef=useRef(load);
loadRef.current=load;
const wordsRef=useRef(words);
wordsRef.current=words;

useEffect(()=>{
const stop=subscribe(key,()=>redraw((n)=>n+1));

if(version(key)!==drawn.current)redraw((n)=>n+1);
if(!isFresh(key,ttl)){
fetchInto(key,(signal)=>loadRef.current(signal)).catch(()=>{});
}
return stop;
},[key]);

const known=peek(key);
const failed=lastError(key);
drawn.current=version(key);


const acts=useRef(null);
if(!acts.current||acts.current.key!==key){
acts.current={
key,
reload:()=>fetchInto(key,(signal)=>loadRef.current(signal),{force:true}).catch(()=>{}),
setData:(next)=>patch(key,(now)=>(typeof next==='function'?next(now):next)),
};
}
return{
data:known?known.data:null,
error:failed?wordsRef.current(failed):'',
reload:acts.current.reload,
setData:acts.current.setData,
};
}
