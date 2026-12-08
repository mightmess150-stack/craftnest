


import{h}from'../vendor/preact.mjs';
import{useCallback,useEffect,useRef,useState}from'../vendor/hooks.mjs';
import htm from'../vendor/htm.mjs';
import{useT}from'../lib/i18n.js';
import{Icon}from'../lib/icons.js';
import{OverlayClose,leavingClass,useOverlay,usePresence}from'./presence.js';
import{Portal}from'./portal.js';
import{useScrollLock}from'./scroll-lock.js';
import{showToast}from'./toast.js';

const html=htm.bind(h);
const tc=useT('common');
const te=useT('errors');

export function Spinner({size=32}){
return html`<div class="mcsh-spinner" style=${`width:${size}px;height:${size}px`} role="status" aria-label=${tc('labels.loading')}></div>`;
}

export function SectionHead({eyebrow,title,lede,children}){
return html`
    <div class="mcsh-section__head">
      ${eyebrow&&html`<p class="mcsh-eyebrow">${eyebrow}</p>`}
      <h2 class="mcsh-h2" style=${eyebrow?'margin-top:0.75rem':''}>${title}</h2>
      ${lede&&html`<p>${lede}</p>`}
      ${children}
    </div>
  `;
}

export function PageHead({eyebrow,title,lede,actions}){
return html`
    <header class="mcsh-app-head">
      <div class="mcsh-row mcsh-row--between mcsh-row--wrap">
        <div>
          ${eyebrow&&html`<p class="mcsh-eyebrow">${eyebrow}</p>`}
          <h1 style=${eyebrow?'margin-top:0.5rem':''}>${title}</h1>
          ${lede&&html`<p>${lede}</p>`}
        </div>
        ${actions&&html`<div class="mcsh-row mcsh-gap-sm">${actions}</div>`}
      </div>
    </header>
  `;
}

export function EmptyState({icon='package',title,children,action}){
return html`
    <div class="mcsh-empty">
      <${Icon} name=${icon} size=${28} class="mcsh-quiet" />
      <h3>${title}</h3>
      ${children&&html`<p>${children}</p>`}
      ${action}
    </div>
  `;
}








export function EmptyCard({icon='server',title,body,action}){
return html`
    <div class="mcsh-slist-empty">
      <span class="mcsh-slist-empty__mark"><${Icon} name=${icon} size=${28} /></span>
      <h2>${title}</h2>
      ${body&&html`<p>${body}</p>`}
      ${action}
    </div>
  `;
}

export function ErrorState({message,onRetry}){
return html`
    <div class="mcsh-empty">
      <${Icon} name="alert-triangle" size=${28} class="mcsh-danger" />
      <h3>${te('load.title')}</h3>
      <p>${message||te('load.body')}</p>
      ${onRetry
&&html`<button type="button" class="mcsh-btn mcsh-btn-ghost" onClick=${onRetry}>${te('load.tryAgain')}</button>`}
    </div>
  `;
}

const STATUS_TONE={
running:'accent',
active:'accent',
online:'accent',
paid:'accent',
starting:'info',
installing:'info',
pending:'warn',
unpaid:'warn',
sleeping:'info',
suspended:'warn',
stopping:'warn',
offline:'danger',
stopped:'danger',
failed:'danger',
cancelled:'danger',
overdue:'danger',

unreachable:'warn',
};





export function StatusPill({status,label}){
const key=String(status||'').toLowerCase();
const tone=STATUS_TONE[key]||'';
const word=key?tc(`status.${key}`,{defaultValue:key.charAt(0).toUpperCase()+key.slice(1)}):tc('status.unknown');
return html`
    <span class=${`mcsh-pill${tone?` mcsh-pill--${tone}`:''}`}>
      ${label||word}
    </span>
  `;
}

export function StatusDot({status}){
const key=String(status||'').toLowerCase();
let cls='mcsh-dot';
if(['running','active','online'].includes(key))cls+=' mcsh-dot--on';
else if(['starting','installing','restarting'].includes(key))cls+=' mcsh-dot--busy';
else if(['stopping','sleeping','suspended'].includes(key))cls+=' mcsh-dot--warn';
else if(['offline','stopped','failed'].includes(key))cls+=' mcsh-dot--off';
return html`<span class=${cls} aria-hidden="true"></span>`;
}


export function CopyValue({value,label}){
const[done,setDone]=useState(false);
const copy=useCallback(async()=>{
try{
await navigator.clipboard.writeText(value);
setDone(true);
setTimeout(()=>setDone(false),1600);
}catch{
showToast(tc('labels.clipboardBlocked'),'error');
}
},[value]);

if(!value)return html`<span class="mcsh-quiet">—</span>`;
return html`
    <button
      type="button"
      class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm mcsh-mono"
      onClick=${copy}
      title=${label?`Copy ${label}`:'Copy'}
    >
      <span class="mcsh-truncate">${value}</span>
      <${Icon} name=${done?'check':'copy'} size=${13} />
    </button>
  `;
}

export function Modal({title,children,footer,onClose,leaving:leavingFromParent}){
const exit=useOverlay(onClose);
const managed=leavingFromParent==null;
const leaving=managed?exit.leaving:leavingFromParent;
const close=managed?exit.close:onClose;

useEffect(()=>{
const onKey=(e)=>{
if(e.key==='Escape')close?.();
};
window.addEventListener('keydown',onKey);
return()=>window.removeEventListener('keydown',onKey);
},[close]);

return html`
    <${Portal}>
    <${OverlayClose.Provider} value=${close}>
      <div
        class=${leavingClass('mcsh-modal-scrim',leaving)}
        onClick=${(e)=>{
if(e.target===e.currentTarget)close?.();
}}
      >
        <div class="mcsh-modal" role="dialog" aria-modal="true" aria-label=${title}>
          <div class="mcsh-modal__head">
            <span>${title}</span>
            <button
              type="button"
              aria-label=${tc('actions.close')}
              class="mcsh-btn mcsh-btn-quiet"
              onClick=${close}
            >
              <${Icon} name="x" size=${16} />
            </button>
          </div>
          <div class="mcsh-modal__body">${children}</div>
          ${footer&&html`<div class="mcsh-modal__foot">${footer}</div>`}
        </div>
      </div>
    <//>
    <//>
  `;
}











export function ConfirmDialog({title,body,icon,danger,confirmLabel,cancelLabel,leaving,onAnswer}){



useScrollLock();
useEffect(()=>{
const onKey=(e)=>{
if(e.key==='Escape')onAnswer(false);
};
window.addEventListener('keydown',onKey);
return()=>window.removeEventListener('keydown',onKey);
},[onAnswer]);

const mark=icon||(danger?'alert-triangle':'help-circle');
return html`
    <${Portal}>
    <${OverlayClose.Provider} value=${()=>onAnswer(false)}>
      <div
        class=${leavingClass('mcsh-db-modal-scrim mcsh-confirm-scrim',leaving)}
        onClick=${(e)=>{
if(e.target===e.currentTarget)onAnswer(false);
}}
      >
        <div class="mcsh-db-modal mcsh-confirm" role="alertdialog" aria-modal="true" aria-label=${title}>
          <div class="mcsh-db-modal-head">
            <div class="mcsh-db-modal-head-main">
              <span class=${`mcsh-db-modal-mark ${danger?'mcsh-db-modal-mark--red':'mcsh-db-modal-mark--green'}`}>
                <${Icon} name=${mark} size=${20} />
              </span>
              <h2 class="mcsh-db-modal-title">${title}</h2>
            </div>
            <button type="button" class="mcsh-db-modal-close" aria-label=${tc('actions.close')} onClick=${()=>onAnswer(false)}>
              <${Icon} name="x" size=${20} />
            </button>
          </div>
          <div class="mcsh-db-modal-body">${body}</div>
          <div class="mcsh-db-modal-foot">
            <button type="button" class="mcsh-btn mcsh-btn-ghost" onClick=${()=>onAnswer(false)}>
              ${cancelLabel||tc('actions.cancel')}
            </button>
            <button
              type="button"
              class=${`mcsh-btn ${danger?'mcsh-btn-danger':'mcsh-btn-accent'}`}
              onClick=${()=>onAnswer(true)}
            >
              ${confirmLabel||tc('actions.confirm')}
            </button>
          </div>
        </div>
      </div>
    <//>
    <//>
  `;
}










export function useConfirm(){
const[pending,setPending]=useState(null);
const held=useRef(null);
if(pending)held.current=pending;
const{shown,leaving}=usePresence(!!pending);
const current=pending||(shown?held.current:null);

const confirm=useCallback(
(options)=>
new Promise((resolve)=>{
setPending({...options,resolve});
}),
[],
);

const close=(answer)=>{
if(pending)pending.resolve(answer);
setPending(null);
};

const modal=
current&&shown
?html`
          <${ConfirmDialog}
            title=${current.title||tc('labels.areYouSure')}
            body=${current.body}
            icon=${current.icon}
            danger=${Boolean(current.danger)}
            confirmLabel=${current.confirmLabel}
            cancelLabel=${current.cancelLabel}
            leaving=${leaving}
            onAnswer=${close}
          />
        `
:null;

return{confirm,modal};
}

export function Field({label,hint,error,children,id}){
return html`
    <div class="mcsh-field">
      ${label&&html`<label class="mcsh-label" for=${id}>${label}</label>`}
      ${children}
      ${error
?html`<p class="mcsh-error-text">${error}</p>`
:hint&&html`<p class="mcsh-hint">${hint}</p>`}
    </div>
  `;
}

export function Alert({tone='info',children}){
const icon={error:'alert-triangle',ok:'check-circle',warn:'alert-triangle',info:'info'}[tone];
return html`
    <div class=${`mcsh-alert mcsh-alert--${tone}`}>
      <${Icon} name=${icon} size=${16} />
      <div>${children}</div>
    </div>
  `;
}






export function UsageBar({kind='cpu',label,value,sub,pct,aside}){
const icon={cpu:'cpu',mem:'memory',disk:'hard-drive',time:'clock',players:'users'}[kind]||'activity';
return html`
    <div class=${aside?'mcsh-stat mcsh-stat--aside':'mcsh-stat'}>
      <div class="mcsh-stat__head">
        <span class=${`mcsh-stat__chip mcsh-stat__chip--${kind}`}><${Icon} name=${icon} size=${13} /></span>
        ${label}
      </div>
      <div class="mcsh-stat__value">${value}</div>
      ${typeof pct==='number'
&&html`
          <div class=${`mcsh-bar mcsh-bar--${kind}`}>
            <span style=${`width:${Math.max(0,Math.min(100,pct))}%`}></span>
          </div>
        `}
      ${aside
?html`<div class="mcsh-stat__sub"><p class="mcsh-quiet mcsh-xs">${sub}</p>${aside}</div>`
:sub&&html`<p class="mcsh-quiet mcsh-xs" style="margin-top:0.375rem">${sub}</p>`}
    </div>
  `;
}
