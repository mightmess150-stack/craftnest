








































import{useEffect}from'../vendor/hooks.mjs';


const ANSWER_MS=1500;

const MIN_PX=4;
const SLIDE_MS=160;
const FADE_MS=120;
const EASE='cubic-bezier(.2, .7, .2, 1)';
const PRESSES=['pointerdown','keydown','input','change'];

const INLINE=new Set([
'SPAN','A','B','I','EM','STRONG','CODE','SMALL','LABEL','OPTION','BR',
'SVG','PATH','CIRCLE','RECT','LINE','POLYLINE','USE','G','TEXT','TSPAN',
]);

function asksForLessMotion(){
try{
return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}catch{
return false;
}
}


const sliding=new Map();


const taken=new Set();


function offsetOf(el){
const value=getComputedStyle(el).translate;
if(!value||value==='none')return[0,0];
const[x,y='0px']=value.split(' ');
return[parseFloat(x)||0,parseFloat(y)||0];
}

function canGlide(){
try{
return typeof Element.prototype.animate==='function'&&CSS.supports('translate','1px 1px');
}catch{
return false;
}
}






function measure(roots,skip){
const places=new Map();
const left=window.scrollX;
const top=window.scrollY;
const pinned=new Set();
const carried=new Map();
const slide=new Map();
for(const el of sliding.keys())slide.set(el,offsetOf(el));
const note=(el,parent)=>{
const above=(parent&&carried.get(parent))||[0,0];
const own=slide.get(el)||[0,0];
const total=[above[0]+own[0],above[1]+own[1]];
carried.set(el,total);
return total;
};
const place=(el,total)=>{
const box=el.getBoundingClientRect();

if(box.width||box.height)places.set(el,[box.left+left-total[0],box.top+top-total[1]]);
};
for(const root of roots){
place(root,note(root,root.parentElement));
for(const el of root.querySelectorAll('*')){
const parent=el.parentElement;
if((parent&&pinned.has(parent))||(skip&&el.matches(skip))){
pinned.add(el);
continue;
}
const total=note(el,parent);
if(!INLINE.has(el.tagName.toUpperCase()))place(el,total);
}
}
return places;
}


function carrier(el,places){
for(let up=el.parentElement;up;up=up.parentElement)if(places.has(up))return up;
return null;
}


function glide(before,after){
const moves=new Map();
for(const[el,[x,y]]of after){
const was=before.get(el);
if(!was)continue;
const dx=was[0]-x;
const dy=was[1]-y;
if(Math.abs(dx)<MIN_PX&&Math.abs(dy)<MIN_PX)continue;
const up=carrier(el,after);
if(up&&before.has(up)){
const upWas=before.get(up);
const upNow=after.get(up);
if(Math.abs((upWas[0]-upNow[0])-dx)<1&&Math.abs((upWas[1]-upNow[1])-dy)<1)continue;
}
moves.set(el,[dx,dy]);
}
for(const el of[...moves.keys()])if(taken.has(el))moves.delete(el);
if(!moves.size)return;


for(const[el,slide]of[...sliding]){
if(taken.has(el))continue;
if(!el.isConnected){
slide.cancel();
sliding.delete(el);
continue;
}
const[x,y]=offsetOf(el);
const[dx=0,dy=0]=moves.get(el)||[];
moves.set(el,[dx+x,dy+y]);
slide.cancel();
sliding.delete(el);
}
const given=[...moves.keys()];
for(const el of given)taken.add(el);
setTimeout(()=>{for(const el of given)taken.delete(el);},0);
for(const[el,[dx,dy]]of moves){
const slide=el.animate(
[{translate:`${dx}px ${dy}px`},{translate:'0px 0px'}],
{duration:SLIDE_MS,easing:EASE},
);
sliding.set(el,slide);
const done=()=>{if(sliding.get(el)===slide)sliding.delete(el);};
slide.finished.then(done,()=>{});
slide.oncancel=done;
}

for(const el of after.keys()){
if(before.has(el))continue;
const up=carrier(el,after);
if(!up||!before.has(up))continue;
el.animate([{opacity:0},{opacity:1}],{
duration:FADE_MS,delay:SLIDE_MS*0.45,easing:'ease-out',fill:'backwards',
});
}
}





export function useGlide({skip='',root='main'}={}){
useEffect(()=>{
if(!canGlide()||typeof MutationObserver==='undefined')return undefined;
const roots=()=>[document.querySelector(root),document.querySelector('main ~ footer')].filter(Boolean);
let places=measure(roots(),skip);
let until=0;
let queued=false;

function arm(){
places=measure(roots(),skip);
until=performance.now()+ANSWER_MS;
}

function settle(){
queued=false;
const after=measure(roots(),skip);
if(performance.now()<until&&!asksForLessMotion())glide(places,after);
places=after;
}

function onChange(){
if(queued||performance.now()>=until)return;
queued=true;
queueMicrotask(settle);
}

for(const type of PRESSES)window.addEventListener(type,arm,{capture:true,passive:true});
const watch=new MutationObserver(onChange);
const main=document.querySelector(root);
if(main)watch.observe(main,{childList:true,subtree:true,attributes:true,characterData:true});
return()=>{
for(const type of PRESSES)window.removeEventListener(type,arm,{capture:true});
watch.disconnect();
};
},[skip,root]);
}
