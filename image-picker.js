









import{h}from'../vendor/preact.mjs';
import{useEffect,useId,useRef,useState}from'../vendor/hooks.mjs';
import htm from'../vendor/htm.mjs';
import{EditorField}from'./community-ui.js';
import{Portal}from'./portal.js';
import{leavingClass,useOverlay}from'./presence.js';
import{showToast}from'./toast.js';
import{Icon}from'../lib/icons.js';
import{currentLanguage,intlTag,useT}from'../lib/i18n.js';
import{useBranding}from'../lib/branding.js';
import{
STOPS_THE_QUEUE,
checkImageFile,
mediaApi,
mediaConfig,
mediaErrorCode,
mediaErrorMessage,
}from'../lib/community-media-api.js';

const html=htm.bind(h);


const t=useT('community');
const tc=useT('common');





let focusHook=null;
let focusLoad=null;

export function loadDialogFocus(){
if(focusHook)return Promise.resolve(focusHook);
if(!focusLoad){
focusLoad=import('./staff-dialog.js')
.then((mod)=>{
focusHook=mod.useDialogFocus||null;
return focusHook;
})
.catch(()=>null)
.finally(()=>{
if(!focusHook)focusLoad=null;
});
}
return focusLoad;
}

function preloadDialogFocus(){
loadDialogFocus();
}


function useFallbackFocus(ref,active,onClose){
const closeRef=useRef(onClose);
closeRef.current=onClose;
useEffect(()=>{
if(!active)return undefined;
const root=ref.current;
if(!root)return undefined;
const opener=document.activeElement;
(root.querySelector('[data-autofocus]')||root).focus({preventScroll:true});
const onKey=(e)=>{
if(e.key==='Escape')closeRef.current?.();
};
document.addEventListener('keydown',onKey);
return()=>{
document.removeEventListener('keydown',onKey);
if(opener&&document.contains(opener))opener.focus({preventScroll:true});
};
},[active,ref]);
}

function FocusTrap({use,root,onClose}){
use(root,true,onClose);
return null;
}






export function imageMarkdown(alt,url){
const text=String(alt||'').replace(/[[\]\\\r\n]+/g,' ').replace(/\s+/g,' ').trim();
return`![${text}](${url})`;
}





export function insertBlock(value,start,end,block){
const before=value.slice(0,start);
const after=value.slice(end);
const lead=before&&!before.endsWith('\n')?'\n':'';
const tail=after.startsWith('\n')?'':'\n';
return{
next:before+lead+block+tail+after,
caret:before.length+lead.length+block.length+1,
};
}

function escapeRegExp(text){
return text.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
}





export function withoutUploadMarks(text){
const value=String(text||'');
if(!value.includes('!['))return value;
const one=escapeRegExp(t('images.uploadingPlaceholder'));
const numbered=escapeRegExp(t('images.uploadingPlaceholderNumbered',{n:'\u0000'})).replace('\u0000','\\d+');
return value.replace(new RegExp(`!\\[(?:${one}|${numbered})\\]\\(\\)\\n?`,'g'),'');
}

function carriesFiles(e){
return Array.from(e.dataTransfer?.types||[]).includes('Files');
}

function imageFiles(list){
return Array.from(list||[]).filter((file)=>String(file?.type||'').startsWith('image/'));
}





const KB=1024;
const MB=KB*1024;
const GB=MB*1024;

function numberWords(value,digits){
try{
return new Intl.NumberFormat(intlTag(currentLanguage()||'en'),{maximumFractionDigits:digits}).format(value);
}catch{
return String(Math.round(value));
}
}


export function sizeWords(bytes){
const n=Math.max(0,Number(bytes)||0);
if(n>=1000*MB)return t('images.sizeGb',{n:numberWords(n/GB,n<10*GB?1:0)});
if(n>=1000*KB||n===0)return t('images.sizeMb',{n:numberWords(n/MB,n<10*MB?1:0)});
return t('images.sizeKb',{n:numberWords(Math.max(1,Math.round(n/KB)),0)});
}

function dateWords(iso){
const when=iso?new Date(iso):null;
if(!when||Number.isNaN(when.getTime()))return'';
try{
return new Intl.DateTimeFormat(intlTag(currentLanguage()||'en'),{day:'numeric',month:'short',year:'numeric'}).format(when);
}catch{
return when.toISOString().slice(0,10);
}
}

const KINDS={
guide_image:'images.kindGuideImage',
guide_cover:'guides.coverImage',
forum_image:'images.kindForumImage',
forum_avatar:'members.avatar',
forum_banner:'members.banner',
};


function imageWords(item,{size=false}={}){
const date=dateWords(item.created_at);
const vars={
kind:t(KINDS[item.purpose]||'images.image'),
width:item.width,
height:item.height,
size:sizeWords(item.bytes),
date,
};
if(size)return t(date?'images.pickedLine':'images.pickedLineNoDate',vars);
return t(date?'images.tileName':'images.tileNameNoDate',vars);
}


function useMyImages(){
const[state,setState]=useState({status:'idle',items:[],usedBytes:0,quotaBytes:0,reason:''});
const request=useRef(null);
useEffect(()=>()=>request.current?.abort(),[]);

async function load({quiet=false}={}){
request.current?.abort();
const controller=new AbortController();
request.current=controller;
if(!quiet)setState((prev)=>({...prev,status:'loading'}));
try{
const res=await mediaApi.list({signal:controller.signal});
setState({
status:'ready',
items:(Array.isArray(res?.items)?res.items:[]).filter((item)=>item&&item.token&&item.url),
usedBytes:Number(res?.used_bytes)||0,
quotaBytes:Number(res?.quota_bytes)||0,
reason:'',
});
}catch(err){
if(controller.signal.aborted||err?.name==='AbortError')return;
const reason=mediaErrorCode(err)?mediaErrorMessage(err):'';

setState((prev)=>(quiet&&prev.status==='ready'?prev:{...prev,status:'error',reason}));
}
}

return{...state,load};
}






function FileThumb({file}){
const canvas=useRef(null);
const[drawn,setDrawn]=useState(false);
useEffect(()=>{
let alive=true;
setDrawn(false);
if(typeof createImageBitmap!=='function')return undefined;
createImageBitmap(file)
.then((bitmap)=>{
const node=canvas.current;
if(!alive||!node){
bitmap.close?.();
return;
}
const ratio=Math.min(2,window.devicePixelRatio||1);
const scale=Math.min(1,240/bitmap.width,135/bitmap.height);
const width=Math.max(1,Math.round(bitmap.width*scale));
const height=Math.max(1,Math.round(bitmap.height*scale));
node.width=Math.round(width*ratio);
node.height=Math.round(height*ratio);
node.style.width=`${width}px`;
node.style.height=`${height}px`;
node.getContext('2d')?.drawImage(bitmap,0,0,node.width,node.height);
bitmap.close?.();
setDrawn(true);
})
.catch(()=>{});
return()=>{
alive=false;
};
},[file]);
return html`<canvas ref=${canvas} class=${`mcsh-image-thumb${drawn?'':' is-empty'}`} aria-hidden="true"></canvas>`;
}

const TABS=['upload','link','mine'];
const TAB_LABELS={upload:'images.tabUpload',link:'images.tabLink',mine:'images.tabMine'};













export function ImageDialog({purpose,config,title,initialAlt='',describe=true,keep='',onClose}){
const[tab,setTab]=useState('upload');
const[file,setFile]=useState(null);
const[link,setLink]=useState('');
const[alt,setAlt]=useState(initialAlt||'');
const[pickedToken,setPickedToken]=useState('');
const[refused,setRefused]=useState([]);
const[error,setError]=useState('');
const[notice,setNotice]=useState('');
const[busy,setBusy]=useState(false);
const[deleting,setDeleting]=useState('');
const[over,setOver]=useState(false);
const[trap]=useState(()=>focusHook||useFallbackFocus);
const mine=useMyImages();
const result=useRef(null);
const request=useRef(null);
const panel=useRef(null);
const fileInput=useRef(null);
const pressedOutside=useRef(false);
const id=useId();
const{leaving,close}=useOverlay(()=>onClose(result.current));
const heading=title||t('images.dialogTitle');
const picked=mine.items.find((item)=>item.token===pickedToken)||null;

useEffect(()=>()=>request.current?.abort(),[]);

function cancel(){
request.current?.abort();
close();
}

function select(next){
if(next===tab)return;
setTab(next);
setError('');
setNotice('');
if(next==='mine'&&mine.status==='idle')mine.load();
}

function choose(list){
const first=Array.from(list||[]).find(Boolean);
if(!first)return;
setFile(first);
setError(checkImageFile(first,config));
}

function onTabKey(e){
const at=TABS.indexOf(tab);
let next=null;
if(e.key==='ArrowRight')next=TABS[(at+1)%TABS.length];
else if(e.key==='ArrowLeft')next=TABS[(at+TABS.length-1)%TABS.length];
else if(e.key==='Home')next=TABS[0];
else if(e.key==='End')next=TABS[TABS.length-1];
if(!next)return;
e.preventDefault();
select(next);
document.getElementById(`${id}-tab-${next}`)?.focus();
}

function usedHere(item){
return Boolean(keep)&&keep.includes(`/media/${item.token}`);
}

function usedElsewhere(item){
return Boolean(item.used)||refused.includes(item.token);
}

function pick(item){
setPickedToken(item.token);
setError('');
setNotice('');
}

function retry(){
document.getElementById(`${id}-tab-mine`)?.focus();
mine.load();
}

async function removeImage(item){
if(deleting)return;
const index=mine.items.findIndex((entry)=>entry.token===item.token);
setDeleting(item.token);
setError('');
setNotice('');
try{
await mediaApi.remove(item.token);
setPickedToken('');
setNotice(t('images.deleted'));
}catch(err){
if(err?.status===404){
setPickedToken('');
setNotice(t('images.deleted'));
}else if(mediaErrorCode(err)==='in_use'){
setRefused((list)=>[...list,item.token]);
}else{
setError(mediaErrorMessage(err,config));
}
}
await mine.load({quiet:true});
setDeleting('');


requestAnimationFrame(()=>{
const radios=Array.from(panel.current?.querySelectorAll(`input[name="${id}-mine"]`)||[]);
const next=radios.find((radio)=>radio.value===item.token)||radios[Math.min(index,radios.length-1)];
(next||document.getElementById(`${id}-tab-mine`))?.focus();
});
}

function onDragOver(e){
if(!carriesFiles(e))return;
e.preventDefault();
e.dataTransfer.dropEffect='copy';
setOver(true);
}

function onDragLeave(e){
if(e.currentTarget.contains(e.relatedTarget))return;
setOver(false);
}

function onDrop(e){
if(!carriesFiles(e))return;
e.preventDefault();
setOver(false);
if(busy)return;
select('upload');
choose(e.dataTransfer.files);
}



function onKeyDown(e){
if(e.key!=='Escape'||e.defaultPrevented)return;
e.preventDefault();
e.stopPropagation();
cancel();
}

function onPaste(e){
if(busy)return;
const data=e.clipboardData;
const files=imageFiles(data?.files);
if(!files.length||data.getData('text/plain'))return;
e.preventDefault();
select('upload');
choose(files);
}

async function submit(e){
e?.preventDefault?.();
if(busy||deleting)return;
if(tab==='mine'){
if(!picked){
setError(t('images.chooseAnImageFirst'));
return;
}
result.current={url:picked.url,alt:alt.trim(),width:picked.width,height:picked.height,image:picked};
close();
return;
}
let store;
if(tab==='upload'){
const problem=checkImageFile(file,config);
if(problem){
setError(problem);
return;
}
store=(signal)=>mediaApi.upload(file,purpose,{signal});
}else{
const url=link.trim();
if(!url){
setError(t('images.enterALinkFirst'));
return;
}
if(!/^https?:\/\/\S+$/i.test(url)){
setError(t('images.errorLinkShape'));
return;
}
store=(signal)=>mediaApi.link(url,purpose,{signal});
}
const controller=new AbortController();
request.current=controller;
setError('');
setBusy(true);
try{
const image=await store(controller.signal);
result.current={url:image.url,alt:alt.trim(),width:image.width,height:image.height,image};
close();
}catch(err){
if(controller.signal.aborted||err?.name==='AbortError')return;
setError(mediaErrorMessage(err,config));
setBusy(false);
}
}

const tabId=(name)=>`${id}-tab-${name}`;
const panelId=`${id}-panel`;
const uploadPanel=html`
    <div class=${`mcsh-image-drop${over?' is-over':''}${file?' has-file':''}`}
      onClick=${(e)=>{if(!e.target.closest('button, input'))fileInput.current?.click();}}>
      ${file?html`<${FileThumb} file=${file} />`:html`<span class="mcsh-image-drop-icon"><${Icon} name="image" size=${26} /></span>`}
      <p class="mcsh-image-drop-text">${file?file.name:t('images.dropHere')}</p>
      <button type="button" class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm" data-autofocus="true"
        onClick=${()=>fileInput.current?.click()}>
        <${Icon} name="upload" size=${14} /> ${file?t('images.chooseAnotherFile'):t('images.chooseFile')}
      </button>
      <input ref=${fileInput} type="file" hidden accept=${config.accept}
        onChange=${(e)=>{choose(e.currentTarget.files);e.currentTarget.value='';}} />
    </div>
    <p class="mcsh-field-hint">${t('images.uploadHint',{mb:config.maxUploadMb})}</p>
  `;
const linkPanel=html`
    <${EditorField} label=${t('images.linkLabel')} hint=${t('images.linkHint')}>
      <input maxlength="2048" class="mcsh-input" type="url" inputMode="url" autocomplete="off" spellcheck=${false}
        placeholder="https://" value=${link} data-autofocus="true"
        onInput=${(e)=>{setLink(e.currentTarget.value);if(error)setError('');}} />
    <//>
  `;
const space=mine.status==='ready'&&mine.quotaBytes>0
?t('images.mineSpace',{used:sizeWords(mine.usedBytes),quota:sizeWords(mine.quotaBytes)})
:'';
const pickedNote=!picked?''
:usedElsewhere(picked)?t('images.errorInUse')
:usedHere(picked)?t('images.inUseHere'):'';
let mineBody;
if(mine.status==='error'){
mineBody=html`
      <div class="mcsh-image-mine-state" role="alert">
        <p>${mine.reason||t('images.mineError')}</p>
        <button type="button" class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm" onClick=${retry}>${t('images.mineRetry')}</button>
      </div>
    `;
}else if(mine.status!=='ready'){
mineBody=html`<p class="mcsh-image-mine-state" role="status">${t('images.mineLoading')}</p>`;
}else if(!mine.items.length){
mineBody=html`<p class="mcsh-image-mine-state">${t('images.mineEmpty')}</p>`;
}else{
mineBody=html`
      <div class="mcsh-image-mine-grid" role="radiogroup" aria-label=${t('images.tabMine')}>
        ${mine.items.map((item)=>{
const used=usedElsewhere(item)||usedHere(item);
return html`
            <label key=${item.token} class=${`mcsh-image-tile${item.token===pickedToken?' is-picked':''}`}>
              <input type="radio" name=${`${id}-mine`} value=${item.token} checked=${item.token===pickedToken}
                aria-label=${imageWords(item)} aria-describedby=${used?`${id}-mine-used`:undefined}
                onChange=${()=>pick(item)} />
              <img src=${item.preview||item.url} width="120" height="90" alt="" loading="lazy" decoding="async" />
              ${used?html`<span class="mcsh-image-tile-badge" aria-hidden="true">${t('images.inUse')}</span>`:null}
            </label>
          `;
})}
      </div>
      <span id=${`${id}-mine-used`} class="mcsh-sr-only">${t('images.inUse')}</span>
      ${picked?html`
        <div class="mcsh-image-mine-picked">
          <p class="mcsh-image-mine-about">
            <span id=${`${id}-mine-picked`}>${imageWords(picked,{size:true})}</span>
            <span class="mcsh-image-mine-note" aria-live="polite">${pickedNote}</span>
          </p>
          ${pickedNote?null:html`
            <button type="button" class="mcsh-btn mcsh-btn-danger mcsh-btn--sm" aria-describedby=${`${id}-mine-picked`}
              aria-disabled=${deleting?'true':undefined} aria-busy=${deleting?'true':undefined}
              onClick=${()=>removeImage(picked)}>
              <${Icon} name="trash" size=${13} /> ${deleting?t('images.deleting'):t('images.delete')}
            </button>
          `}
        </div>
      `:html`<p class="mcsh-field-hint">${t('images.mineHint')}</p>`}
    `;
}
const minePanel=html`
    <p class="mcsh-image-mine-space" aria-live="polite">${[notice,space].filter(Boolean).join(' ')}</p>
    ${mineBody}
  `;

return html`
    <${Portal}>
      <div class=${leavingClass('mcsh-modal-scrim mcsh-image-scrim',leaving)}
        onPointerDown=${(e)=>{pressedOutside.current=!panel.current?.contains(e.target);}}
        onClick=${(e)=>{
const outside=pressedOutside.current&&!panel.current?.contains(e.target);
pressedOutside.current=false;
if(outside)cancel();
}}
        onDragEnter=${onDragOver} onDragOver=${onDragOver} onDragLeave=${onDragLeave} onDrop=${onDrop}>
        <div ref=${panel} class="mcsh-modal mcsh-image-dialog" role="dialog" aria-modal="true"
          aria-labelledby=${`${id}-title`} aria-busy=${busy?'true':undefined} tabindex="-1"
          onKeyDown=${onKeyDown} onPaste=${onPaste}>
          <${FocusTrap} use=${trap} root=${panel} onClose=${cancel} />
          <div class="mcsh-modal__head">
            <h2 id=${`${id}-title`} class="mcsh-image-dialog-title">${heading}</h2>
            <button type="button" class="mcsh-btn mcsh-btn-quiet" aria-label=${tc('actions.close')} onClick=${cancel}>
              <${Icon} name="x" size=${16} />
            </button>
          </div>
          <form class="mcsh-image-dialog-form" noValidate onSubmit=${submit}>
            <div class="mcsh-modal__body">
              <div class="mcsh-forum-composer-tabs mcsh-image-tabs" role="tablist" aria-label=${heading}>
                ${TABS.map((name)=>html`
                  <button key=${name} type="button" role="tab" id=${tabId(name)}
                    aria-selected=${tab===name?'true':'false'} aria-controls=${panelId}
                    tabindex=${tab===name?'0':'-1'}
                    class=${`mcsh-forum-composer-tab${tab===name?' is-active':''}`}
                    onClick=${()=>select(name)} onKeyDown=${onTabKey}>
                    ${t(TAB_LABELS[name])}
                  </button>
                `)}
              </div>
              <div id=${panelId} class="mcsh-image-panel" role="tabpanel" aria-labelledby=${tabId(tab)}>
                ${tab==='upload'?uploadPanel:tab==='link'?linkPanel:minePanel}
              </div>
              ${describe?html`
                <${EditorField} label=${t('images.descriptionLabel')} hint=${t('images.descriptionHint')}>
                  <input class="mcsh-input" maxLength="200" value=${alt} onInput=${(e)=>setAlt(e.currentTarget.value)} />
                <//>
              `:null}
              ${error?html`<p class="mcsh-image-dialog-error" role="alert">${error}</p>`:null}
            </div>
            <div class="mcsh-modal__foot">
              <button type="button" class="mcsh-btn mcsh-btn-ghost" onClick=${cancel}>${tc('actions.cancel')}</button>
              <button type="submit" class="mcsh-btn mcsh-btn-accent"
                aria-disabled=${busy||deleting?'true':undefined} aria-busy=${busy?'true':undefined}>
                ${busy?(tab==='upload'?t('images.uploadingBusy'):t('images.copyingBusy')):t('images.add')}
              </button>
            </div>
          </form>
        </div>
      </div>
    <//>
  `;
}









export function ImageToolButton({onOpen,variant='forum',disabled=false}){
const label=t('images.image');
if(variant==='guide'){
return html`
      <button type="button" class="mcsh-editor-tool mcsh-editor-tool--image" title=${label} aria-haspopup="dialog"
        disabled=${disabled} onPointerEnter=${preloadDialogFocus} onFocus=${preloadDialogFocus} onClick=${onOpen}>
        <${Icon} name="image" size=${14} /> ${label}
      </button>
    `;
}
return html`
    <button type="button" class="mcsh-forum-tool" title=${label} aria-label=${label} aria-haspopup="dialog"
      disabled=${disabled} onPointerEnter=${preloadDialogFocus} onFocus=${preloadDialogFocus} onClick=${onOpen}>
      <${Icon} name="image" size=${15} />
    </button>
  `;
}

















export function useImageInsert({textarea,update,purpose,alsoUses}){
const branding=useBranding();
const config=mediaConfig(branding);
const enabled=config.uploadsEnabled;
const[dialog,setDialog]=useState(null);
const[pending,setPending]=useState(0);
const[over,setOver]=useState(false);
const updateRef=useRef(update);
updateRef.current=update;
const alsoUsesRef=useRef(alsoUses);
alsoUsesRef.current=alsoUses;
const configRef=useRef(config);
configRef.current=config;
const inFlight=useRef(new Set());
const queue=useRef(Promise.resolve());

function selection(current){
const box=textarea.current;
if(!box)return[current.length,current.length];
const start=Math.min(box.selectionStart??current.length,current.length);
const end=Math.min(box.selectionEnd??start,current.length);
return[start,Math.max(start,end)];
}

function focusAt(caret){
requestAnimationFrame(()=>{
const box=textarea.current;
if(!box)return;
box.focus();
box.setSelectionRange(caret,caret);
});
}

async function open(){
if(!configRef.current.uploadsEnabled)return;
const box=textarea.current;
const value=box?box.value:'';
const[start,end]=selection(value);
const selected=value.slice(start,end).trim();
await loadDialogFocus();
setDialog({
start,
end,
value,
alt:selected&&!selected.includes('\n')&&selected.length<=200?selected:'',
keep:`${value}\n${alsoUsesRef.current?.()||''}`,
});
}

function closed(result){
const at=dialog;
setDialog(null);
if(!result?.url||!at)return;
let caret=null;
updateRef.current((current)=>{
const[start,end]=current===at.value?[at.start,at.end]:selection(current);
const out=insertBlock(current,start,end,imageMarkdown(result.alt,result.url));
caret=out.caret;
return out.next;
});
if(caret!=null)focusAt(caret);
}

function placeholder(text,taken){
for(let n=1;;n+=1){
const label=n===1?t('images.uploadingPlaceholder'):t('images.uploadingPlaceholderNumbered',{n});
const mark=`![${label}]()`;
if(!text.includes(mark)&&!taken.includes(mark)&&!inFlight.current.has(mark))return mark;
}
}


function settle(mark,markdown){
inFlight.current.delete(mark);
setPending((n)=>Math.max(0,n-1));
const box=textarea.current;
const focused=Boolean(box)&&document.activeElement===box;
const selStart=box?.selectionStart??0;
const selEnd=box?.selectionEnd??0;
let from=-1;
let to=-1;
let length=0;
updateRef.current((current)=>{
from=current.indexOf(mark);
if(from<0)return current;
to=from+mark.length;
const replacement=markdown||'';
if(!markdown){
if(current[to]==='\n')to+=1;
else if(from>0&&current[from-1]==='\n')from-=1;
}
length=replacement.length;
return current.slice(0,from)+replacement+current.slice(to);
});
if(!focused||from<0)return;
const shift=(pos)=>(pos<=from?pos:pos>=to?pos+length-(to-from):from+length);
requestAnimationFrame(()=>{
if(document.activeElement===box)box.setSelectionRange(shift(selStart),shift(selEnd));
});
}

function uploadFiles(files){
const cfg=configRef.current;
const accepted=[];
for(const file of files){
const problem=checkImageFile(file,cfg);
if(problem)showToast(problem,'error');
else accepted.push(file);
}
if(!accepted.length)return;
const box=textarea.current;
const now=box?box.value:'';
const marks=[];
for(let i=0;i<accepted.length;i+=1)marks.push(placeholder(now,marks));
marks.forEach((mark)=>inFlight.current.add(mark));
let caret=null;
updateRef.current((current)=>{
const[start,end]=selection(current);
const out=insertBlock(current,start,end,marks.join('\n'));
caret=out.caret;
return out.next;
});
if(caret!=null)focusAt(caret);
setPending((n)=>n+accepted.length);
let stopped=false;
accepted.forEach((file,index)=>{
const mark=marks[index];
queue.current=queue.current.then(async()=>{
if(stopped){
settle(mark,'');
return;
}
try{
const image=await mediaApi.upload(file,purpose);
settle(mark,imageMarkdown('',image.url));
}catch(err){
settle(mark,'');
showToast(mediaErrorMessage(err,cfg),'error');
if(STOPS_THE_QUEUE.has(mediaErrorCode(err)))stopped=true;
}
});
});
}

function onPaste(e){
if(!configRef.current.uploadsEnabled)return;
const data=e.clipboardData;
const files=imageFiles(data?.files);


if(!files.length||data.getData('text/plain'))return;
e.preventDefault();
uploadFiles(files);
}



function onDragOver(e){
if(!carriesFiles(e))return;
e.preventDefault();
const on=configRef.current.uploadsEnabled;
e.dataTransfer.dropEffect=on?'copy':'none';
setOver(on);
}

function onDragLeave(e){
if(e.currentTarget.contains(e.relatedTarget))return;
setOver(false);
}

function onDrop(e){
if(!carriesFiles(e))return;
e.preventDefault();
setOver(false);
if(!configRef.current.uploadsEnabled)return;
uploadFiles(Array.from(e.dataTransfer.files||[]));
}

return{
config,
enabled,
busy:pending>0,
over,
open,
dialog:dialog&&enabled
?html`<${ImageDialog} purpose=${purpose} config=${config} initialAlt=${dialog.alt} keep=${dialog.keep} onClose=${closed} />`
:null,
bind:{
onPaste,
onDragEnter:onDragOver,
onDragOver,
onDragLeave,
onDrop,
onFocus:enabled?preloadDialogFocus:undefined,
},
};
}
