












import{h}from'../vendor/preact.mjs';
import{useEffect,useLayoutEffect,useMemo,useRef,useState}from'../vendor/hooks.mjs';
import htm from'../vendor/htm.mjs';
import{Icon}from'../lib/icons.js';
import{anchoredStyle,useAnchoredBox}from'./anchor.js';
import{leavingClass,usePresence}from'./presence.js';
import{Portal}from'./portal.js';

const html=htm.bind(h);

const isGroup=(opt)=>Array.isArray(opt?.options);


export function flatOptions(options){
return(options||[]).flatMap((opt)=>(isGroup(opt)?opt.options:[opt]));
}


const GROUPED_MENU={maxHeight:640,minBelow:320};

function optionIndex(options,value){
const i=options.findIndex((opt)=>String(opt.value)===String(value));
return i>=0?i:firstEnabledIndex(options);
}

function firstEnabledIndex(options){
const i=options.findIndex((opt)=>!opt.disabled);
return i>=0?i:0;
}

function stepEnabled(options,from,step){
const len=options.length;
if(!len)return 0;
let i=from;
for(let n=0;n<len;n+=1){
i=(i+step+len)%len;
if(!options[i]?.disabled)return i;
}
return from;
}







export function revealOption(list,node){
const pad=parseFloat(getComputedStyle(list).paddingTop)||0;
const top=node.offsetTop-pad;
const bottom=node.offsetTop+node.offsetHeight+pad;
if(top<list.scrollTop)list.scrollTop=top;
else if(bottom>list.scrollTop+list.clientHeight)list.scrollTop=bottom-list.clientHeight;
}

export function Select({
id,
value,
options:given=[],
onChange,
disabled=false,
placeholder='',
class:extraClass,
'aria-label':ariaLabel,
}){
const grouped=given.some(isGroup);
const options=useMemo(()=>flatOptions(given),[given]);
const[open,setOpen]=useState(false);
const[focus,setFocus]=useState(0);




const reveal=useRef(-1);
const menu=usePresence(open);
const wrap=useRef(null);
const menuNode=useRef(null);
const box=useAnchoredBox(open,()=>wrap.current?.querySelector('.mcsh-pick__btn'),grouped?GROUPED_MENU:undefined);
const current=options.find((opt)=>String(opt.value)===String(value));
const label=current?.label||placeholder||'';
const hint=current?.hint||'';

function focusOn(index){
reveal.current=index;
setFocus(index);
}







useLayoutEffect(()=>{
if(open)focusOn(optionIndex(options,value));
},[open]);

useEffect(()=>{
if(!open)return undefined;
const onDoc=(event)=>{
const target=event.target;
if(wrap.current?.contains(target)||menuNode.current?.contains(target))return;
setOpen(false);
};
const onKey=(event)=>{
if(event.key==='Escape'){
event.preventDefault();
setOpen(false);
return;
}
if(event.key==='ArrowDown'||event.key==='ArrowUp'){
event.preventDefault();
const step=event.key==='ArrowDown'?1:-1;
focusOn(stepEnabled(options,focus,step));
return;
}
if(event.key==='Home'){
event.preventDefault();
focusOn(firstEnabledIndex(options));
return;
}
if(event.key==='End'){
event.preventDefault();
focusOn(stepEnabled(options,options.length,-1));
return;
}
if(event.key==='Enter'||event.key===' '){
event.preventDefault();
const opt=options[focus];
if(opt&&!opt.disabled){
onChange?.(opt.value);
setOpen(false);
}
}
};
document.addEventListener('mousedown',onDoc);
window.addEventListener('keydown',onKey);
return()=>{
document.removeEventListener('mousedown',onDoc);
window.removeEventListener('keydown',onKey);
};
},[open,options,focus,onChange]);





useLayoutEffect(()=>{
if(!open){
reveal.current=-1;
return;
}
if(reveal.current<0)return;
const list=menuNode.current;
const node=list?.querySelector(`[data-pick-index="${reveal.current}"]`);
if(!node)return;
reveal.current=-1;
revealOption(list,node);
});

function toggle(){
if(!disabled)setOpen((v)=>!v);
}

function onTriggerKey(event){
if(disabled)return;
if(event.key==='ArrowDown'||event.key==='ArrowUp'||event.key==='Enter'||event.key===' '){
event.preventDefault();
if(!open)setOpen(true);
}
}

function optionRow(opt,index){
const selected=String(opt.value)===String(value);
return html`
      <button
        type="button"
        key=${String(opt.value)}
        data-pick-index=${index}
        role="option"
        aria-selected=${selected?'true':'false'}
        aria-disabled=${opt.disabled?'true':'false'}
        disabled=${Boolean(opt.disabled)}
        class=${[
selected?'is-active':'',
index===focus?'is-focus':'',
opt.disabled?'is-disabled':'',
].filter(Boolean).join(' ')}
        onMouseEnter=${()=>{if(!opt.disabled)setFocus(index);}}
        onClick=${()=>{
if(opt.disabled)return;
onChange?.(opt.value);
setOpen(false);
}}
      >
        ${opt.icon&&html`<span class="mcsh-pick__icon" aria-hidden="true">${opt.icon}</span>`}
        <span class="mcsh-pick__opt">
          <span class="mcsh-pick__opt-label">${opt.label}</span>
          ${opt.hint&&html`<span class="mcsh-pick__opt-hint">${opt.hint}</span>`}
        </span>
        ${selected&&html`<${Icon} name="check" size=${14} class="mcsh-pick__tick" />`}
      </button>
    `;
}


function menuRows(){
let index=-1;
const next=(opt)=>{
index+=1;
return optionRow(opt,index);
};
return given.map((opt)=>(isGroup(opt)
?html`
        <div key=${`group:${opt.label}`} class="mcsh-pick__group" role="group" aria-label=${opt.label}>
          <div class="mcsh-pick__group-label" aria-hidden="true">${opt.label}</div>
          ${opt.options.map(next)}
        </div>
      `
:next(opt)));
}

return html`
    <div
      class=${['mcsh-pick',extraClass,open?'is-open':''].filter(Boolean).join(' ')}
      ref=${wrap}
    >
      <button
        type="button"
        id=${id}
        class="mcsh-pick__btn"
        disabled=${disabled}
        aria-haspopup="listbox"
        aria-expanded=${open?'true':'false'}
        aria-label=${ariaLabel}
        onClick=${toggle}
        onKeyDown=${onTriggerKey}
      >
        ${current?.icon&&html`<span class="mcsh-pick__icon" aria-hidden="true">${current.icon}</span>`}
        <span class="mcsh-pick__copy">
          <span class=${current?'mcsh-pick__label':'mcsh-pick__label is-placeholder'}>${label}</span>
          ${hint&&html`<span class="mcsh-pick__hint">${hint}</span>`}
        </span>
        <${Icon} name="chevron-down" size=${16} />
      </button>
      ${menu.shown&&box
&&html`
        <${Portal}>
          <div
            ref=${menuNode}
            class=${leavingClass(
[
'mcsh-pick__menu',
'is-fixed',
wrap.current?.closest('.mcsh-dash')?'is-dash':'',
].filter(Boolean).join(' '),
menu.leaving,
)}
            role="listbox"
            style=${anchoredStyle(box)}
          >
            ${menuRows()}
          </div>
        <//>
        `}
    </div>
  `;
}
