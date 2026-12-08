






import{h}from'../vendor/preact.mjs';
import{useEffect,useState}from'../vendor/hooks.mjs';
import htm from'../vendor/htm.mjs';
import{useT}from'../lib/i18n.js';
import{Icon}from'../lib/icons.js';
import{TOAST_EXIT_MS,leavingClass,presenceMs}from'./presence.js';

const html=htm.bind(h);
const tc=useT('common');

const LIFETIME_MS=5000;

let _seq=0;
let _toasts=[];
const _listeners=new Set();

function emit(){
for(const fn of _listeners){
try{
fn(_toasts);
}catch{

}
}
}

function dismiss(id){
const item=_toasts.find((t)=>t.id===id);
if(!item||item.leaving)return;
_toasts=_toasts.map((t)=>(t.id===id?{...t,leaving:true}:t));
emit();
setTimeout(()=>{
_toasts=_toasts.filter((t)=>t.id!==id);
emit();
},presenceMs(TOAST_EXIT_MS));
}

const ICONS={ok:'check-circle',error:'alert-triangle',info:'info'};



function normaliseKind(kind){
const k=kind==='success'?'ok':kind;
return ICONS[k]?k:'info';
}





export function showToast(message,kind='ok'){
const text=String(message||'').trim();
if(!text)return;
const id=++_seq;
_toasts=[..._toasts,{id,text,kind:normaliseKind(kind)}].slice(-4);
emit();
setTimeout(()=>dismiss(id),LIFETIME_MS);
}

export function toastError(err){
showToast(err?.message||String(err||tc('labels.somethingWentWrong')),'error');
}

export function ToastContainer(){
const[items,setItems]=useState(_toasts);
useEffect(()=>{
_listeners.add(setItems);
return()=>_listeners.delete(setItems);
},[]);

if(!items.length)return null;
return html`
    <div class="mcsh-toasts" role="status" aria-live="polite">
      ${items.map(
(t)=>html`
          <div class=${leavingClass(`mcsh-toast mcsh-toast--${t.kind}`,t.leaving)} key=${t.id}>
            <span class="mcsh-toast__icon" aria-hidden="true">
              <${Icon} name=${ICONS[t.kind]} size=${14} />
            </span>
            <span class="mcsh-toast__text">${t.text}</span>
            <button
              type="button"
              class="mcsh-toast__close"
              aria-label=${tc('actions.dismiss')}
              onClick=${()=>dismiss(t.id)}
            >
              <${Icon} name="x" size=${14} />
            </button>
          </div>
        `,
)}
    </div>
  `;
}
