

















import{h}from'../vendor/preact.mjs';
import{useEffect,useId,useLayoutEffect,useRef,useState}from'../vendor/hooks.mjs';
import{memo}from'../vendor/compat.mjs';
import htm from'../vendor/htm.mjs';
import{
communityChatApi,
communityCooldownSecondsLeft,
newClientNonce,
onCommunityWake,
setCommunityCooldown,
}from'../lib/community-api.js';
import{createCommunitySocket}from'../lib/community-chat-ws.js';
import{discordImageAttrs,isEmojiOnly,plainChatText,renderChatMarkup,safeUrl}from'../lib/chat-markup.js';
import{sizedLinkedFace}from'../lib/media.js';
import{isLoggedIn,onAuthChange}from'../auth.js';
import{api,formatApiError}from'../api.js';
import{toDate}from'../lib/format.js';
import{go}from'../lib/nav.js';
import{currentLanguage,intlTag,useT}from'../lib/i18n.js';
import{Icon}from'../lib/icons.js';
import{Portal}from'./portal.js';
import{prefersReducedMotion}from'./presence.js';
import{useScrollLock}from'./scroll-lock.js';
import{SkeletonRows}from'./skeleton.js';

const html=htm.bind(h);


const t=useT('community');


const TICK_MS=1000;

const POLL_LIVE_MS=3000;

const POLL_RECONCILE_MS=30000;

const MAX_CATCHUP_PAGES=10;
const MAX_RENDERED=200;

const STICK_TO_BOTTOM_PX=80;
const CHANNEL_REFRESH_MS=60000;
const DEFAULT_MAX_LENGTH=500;

const COUNT_FROM=0.8;
const EXCERPT_MAX=120;
const NOTE_MAX=300;
const HIGHLIGHT_MS=1600;
const NOTICE_MS=6000;

const MENU_ROOM_PX=180;

const BLOCK_RECHECK_MAX_S=3600;
const BLOCKED_CODES=new Set(['chat_paused','chat_banned','chat_muted','verify_email','account_too_new']);
const REPORT_REASONS=['spam','scam','harassment','hate','sexual','other'];
const ATTACHMENT_KINDS=new Set(['image','video','audio','file','sticker']);

const LOCAL_ICONS={
video:[
'm16 13 5.223 3.482a.5.5 0 0 0 .777-.416V7.87a.5.5 0 0 0-.752-.432L16 10.5',
'M4 6h10a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2Z',
],
audio:['M9 18V5l12-2v13','M9 18a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z','M21 16a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z'],
sticker:[
'M15.5 3H5a2 2 0 0 0-2 2v14c0 1.1.9 2 2 2h14a2 2 0 0 0 2-2V8.5L15.5 3Z',
'M14 3v4a2 2 0 0 0 2 2h4',
'M8 13h.01',
'M16 13h.01',
'M10 16s.8 1 2 1c1.3 0 2-1 2-1',
],
};
const FOCUSABLE='a[href], button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';


function chatLocale(){
const lang=currentLanguage()||'en';
const own=typeof navigator!=='undefined'?String(navigator.language||''):'';
return intlTag(own.toLowerCase().split('-')[0]===lang?own:lang);
}

const DATE_FORMATS={
time:{hour:'2-digit',minute:'2-digit'},
full:{weekday:'long',year:'numeric',month:'long',day:'numeric',hour:'2-digit',minute:'2-digit'},
day:{weekday:'long',month:'long',day:'numeric'},
dayYear:{weekday:'long',year:'numeric',month:'long',day:'numeric'},
};
const formatters=new Map();

function formatDate(date,locale,kind){
if(!date)return'';
const key=`${locale}|${kind}`;
let fmt=formatters.get(key);
if(!fmt){
try{
fmt=new Intl.DateTimeFormat(locale,DATE_FORMATS[kind]);
}catch{
fmt=new Intl.DateTimeFormat(undefined,DATE_FORMATS[kind]);
}
formatters.set(key,fmt);
}
return fmt.format(date);
}

function dayKey(date){
return date?`${date.getFullYear()}-${date.getMonth()+1}-${date.getDate()}`:'';
}

function dayLabel(date,locale){
const now=new Date();
const midnight=(d)=>new Date(d.getFullYear(),d.getMonth(),d.getDate()).getTime();
const days=Math.round((midnight(now)-midnight(date))/86400000);
if(days===0)return t('chat.today');
if(days===1)return t('chat.yesterday');
return formatDate(date,locale,date.getFullYear()===now.getFullYear()?'day':'dayYear');
}

function initials(name){
return String(name||'?').trim().slice(0,1).toUpperCase()||'?';
}

function markupLabels(){
return{
user:t('chat.mentionUser'),
role:t('chat.mentionRole'),
channel:t('chat.mentionChannel'),
spoiler:t('chat.showSpoiler'),
};
}





const markupCache=new WeakMap();

function messageMarkup(m,locale){
let out=markupCache.get(m);
if(!out){
out=renderChatMarkup(m.body,{
prefix:'mcsh-cchat-md',
mentions:m.mentions||{},
labels:markupLabels(),
locale,
});
markupCache.set(m,out);
}
return out;
}

function attachmentsOf(m){
return Array.isArray(m?.attachments)?m.attachments.filter((a)=>a&&typeof a==='object'):[];
}

function attachmentKind(item){
const kind=String(item?.kind||'').toLowerCase();
return ATTACHMENT_KINDS.has(kind)?kind:'file';
}

function attachmentKindLabel(kind){
switch(kind){
case'image':return t('chat.attachmentImage');
case'video':return t('chat.attachmentVideo');
case'audio':return t('chat.attachmentAudio');
case'sticker':return t('chat.attachmentSticker');
default:return t('chat.attachmentFile');
}
}

function attachmentText(item){
const kind=attachmentKindLabel(attachmentKind(item));
const name=String(item?.name||'').trim();
return name?t('chat.attachmentLabel',{kind,name}):kind;
}


function excerptOf(m){
const text=String(m?.body||'').trim()
?plainChatText(m.body,m.mentions||{},markupLabels())
:attachmentsOf(m).map(attachmentText).join(', ');
const line=text.replace(/\s+/g,' ').trim();
return line.length>EXCERPT_MAX?`${line.slice(0,EXCERPT_MAX-1).trimEnd()}…`:line;
}

function reasonLabel(reason){
switch(reason?.value){
case'spam':return t('chat.reasonSpam');
case'scam':return t('chat.reasonScam');
case'harassment':return t('chat.reasonHarassment');
case'hate':return t('chat.reasonHate');
case'sexual':return t('chat.reasonSexual');
case'other':return t('chat.reasonOther');
default:return String(reason?.label||reason?.value||'');
}
}

function reportReasons(config){
const listed=Array.isArray(config?.report_reasons)
?config.report_reasons.filter((r)=>r&&r.value)
:[];
return listed.length?listed:REPORT_REASONS.map((value)=>({value}));
}

function countOf(value){
if(value==null||value==='')return null;
const n=Number(value);
return Number.isFinite(n)&&n>=0?n:null;
}


function tabStops(root){
if(!root)return[];
const groups=new Map();
const stops=[];
for(const el of root.querySelectorAll(FOCUSABLE)){
if(el.closest('[inert]')||!el.getClientRects().length)continue;
if(el.type==='radio'&&el.name){
const seen=groups.get(el.name);
if(!seen){
groups.set(el.name,el);
stops.push(el);
}else if(el.checked&&!seen.checked){
stops[stops.indexOf(seen)]=el;
groups.set(el.name,el);
}
continue;
}
stops.push(el);
}
return stops;
}


function sortKey(msg){
return msg.pending?Number.MAX_SAFE_INTEGER:Number(msg.id)||0;
}

function samePending(pending,incoming){
if(pending.client_nonce&&incoming.client_nonce){
return pending.client_nonce===incoming.client_nonce;
}
return(
!incoming.pending
&&incoming.author_kind===pending.author_kind
&&String(incoming.author_name)===String(pending.author_name)
&&String(incoming.body)===String(pending.body)
);
}










function mergeMessages(previous,incoming){
if(!incoming?.length)return previous;
const byId=new Map();
for(const msg of previous){
if(msg.pending&&incoming.some((row)=>samePending(msg,row)))continue;
byId.set(String(msg.id),msg);
}
for(const msg of incoming)byId.set(String(msg.id),msg);
return[...byId.values()].sort((a,b)=>sortKey(a)-sortKey(b)).slice(-MAX_RENDERED);
}

function newestId(messages){
let newest=0;
for(const msg of messages){
if(msg.pending)continue;
const id=Number(msg.id)||0;
if(id>newest)newest=id;
}
return newest;
}

function oldestId(messages){
let oldest=0;
for(const msg of messages){
if(msg.pending)continue;
const id=Number(msg.id)||0;
if(id&&(!oldest||id<oldest))oldest=id;
}
return oldest;
}

function LocalIcon({name,size=14}){
const paths=LOCAL_ICONS[name];
if(!paths)return null;
return html`
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width=${size}
      height=${size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="2"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
    >
      ${paths.map((d)=>html`<path d=${d} />`)}
    </svg>
  `;
}

function AttachmentIcon({kind}){
if(LOCAL_ICONS[kind])return html`<${LocalIcon} name=${kind} />`;
return html`<${Icon} name=${kind==='image'?'image':'file'} size=${14} />`;
}

function AttachmentChip({item,href}){
const kind=attachmentKind(item);
const label=attachmentText(item);
if(!href){
return html`
      <span class="mcsh-cchat-file">
        <${AttachmentIcon} kind=${kind} />
        <span class="mcsh-cchat-file-label">${label}</span>
      </span>
    `;
}
return html`
    <a class="mcsh-cchat-file" href=${href} target="_blank" rel="noopener" title=${t('chat.openInDiscord')}>
      <${AttachmentIcon} kind=${kind} />
      <span class="mcsh-cchat-file-label">${label}</span>
      <span class="mcsh-sr-only">${t('chat.openInDiscord')}</span>
      <${Icon} name="external-link" size=${12} class="mcsh-cchat-file-open" />
    </a>
  `;
}

function ReplyPreview({reply,present,onJump}){
if(reply.missing){
return html`
      <p class="mcsh-cchat-reply is-missing">
        <span class="mcsh-cchat-reply-arrow"><${Icon} name="corner-up-left" size=${12} /></span>
        <span class="mcsh-cchat-reply-text">${t('chat.originalMessageWasRemoved')}</span>
      </p>
    `;
}
const inner=html`
    <span class="mcsh-cchat-reply-arrow"><${Icon} name="corner-up-left" size=${12} /></span>
    <span class="mcsh-sr-only">${t('chat.inReplyTo')}</span>
    <strong class="mcsh-cchat-reply-name">${reply.author_name}</strong>
    <span class="mcsh-cchat-reply-text" dir="auto">${reply.excerpt}</span>
  `;
if(!present)return html`<p class="mcsh-cchat-reply">${inner}</p>`;
return html`
    <button
      type="button"
      class="mcsh-cchat-reply"
      title=${t('chat.showTheOriginal')}
      onClick=${()=>onJump(reply.id)}
    >${inner}</button>
  `;
}

function MessageTime({at,locale}){
if(!at)return null;
const full=formatDate(at,locale,'full');
return html`
    <time class="mcsh-cchat-time" dateTime=${at.toISOString()} title=${full}>
      <span aria-hidden="true">${formatDate(at,locale,'time')}</span>
      <span class="mcsh-sr-only">${full}</span>
    </time>
  `;
}






const MessageRow=memo(function MessageRow({m,locale,own,actions,open,up,highlighted,replyPresent,act}){
const menuId=useId();
const at=toDate(m.created_at);
const edited=m.edited_at&&!m.pending?toDate(m.edited_at):null;
const files=attachmentsOf(m);
const jump=m.pending?'':safeUrl(m.jump_url);
const face=sizedLinkedFace(m.author_avatar_url,64);
const hasText=String(m.body??'').trim()!=='';
const list=actions?actions.split(' '):[];
const item=(name,icon,label,danger)=>html`
    <button
      type="button"
      role="menuitem"
      tabindex="-1"
      class=${`mcsh-cchat-menu-item${danger?' is-danger':''}`}
      onClick=${()=>act.pick(name,m)}
    >
      <${Icon} name=${icon} size=${15} />
      <span>${label}</span>
    </button>
  `;

return html`
    <div
      class=${`mcsh-cchat-msg${m.author_kind==='customer'?' is-web':''}${m.pending?' is-pending':''}${highlighted?' is-highlighted':''}`}
      data-mid=${String(m.id)}
    >
      <div class="mcsh-cchat-avatar" aria-hidden="true">
        ${face
?html`<img ...${discordImageAttrs(face)} src=${face} alt="" aria-hidden="true" loading="lazy" width="32" height="32" />`
:html`<span>${initials(m.author_name)}</span>`}
      </div>
      <div class="mcsh-cchat-msg-body">
        ${m.reply?html`<${ReplyPreview} reply=${m.reply} present=${replyPresent} onJump=${(id)=>act.jumpTo(id)} />`:null}
        <div class="mcsh-cchat-msg-meta">
          <strong class="mcsh-cchat-author" dir="auto">${m.author_name}</strong>
          ${m.author_badge==='staff'?html`<span class="mcsh-cchat-badge is-staff">${t('chat.staff')}</span>`:null}
          ${m.author_kind==='customer'?html`
            <span class="mcsh-cchat-badge is-web" title=${t('chat.sentFromTheWebsite')}>${t('chat.website')}</span>
          `:null}
          ${m.pending
?html`<span class="mcsh-cchat-time">${t('chat.sending')}</span>`
:html`<${MessageTime} at=${at} locale=${locale} />`}
          ${edited?html`
            <span class="mcsh-cchat-edited" title=${t('chat.editedAt',{when:formatDate(edited,locale,'full')})}>${t('chat.edited')}</span>
          `:null}
        </div>
        ${hasText?html`
          <div class=${`mcsh-cchat-md mcsh-cchat-text${isEmojiOnly(m.body)?' is-jumbo':''}`} dir="auto">
            ${m.pending?m.body:messageMarkup(m,locale)}
          </div>
        `:null}
        ${files.length?html`
          <ul class="mcsh-cchat-files">
            ${files.map((file,i)=>html`<li key=${i}><${AttachmentChip} item=${file} href=${jump} /></li>`)}
          </ul>
        `:null}
      </div>
      ${list.length?html`
        <div class=${`mcsh-cchat-actions${open?' is-open':''}`}>
          <button
            type="button"
            class="mcsh-cchat-more"
            aria-label=${t('chat.messageActions')}
            title=${t('chat.messageActions')}
            aria-haspopup="menu"
            aria-expanded=${open?'true':'false'}
            aria-controls=${open?menuId:undefined}
            onClick=${(e)=>act.toggleMenu(e,m)}
            onKeyDown=${(e)=>act.onMoreKey(e,m)}
          >
            <${Icon} name="more-horizontal" size=${16} />
          </button>
          ${open?html`
            <div
              class=${`mcsh-cchat-menu${up?' is-up':''}`}
              role="menu"
              id=${menuId}
              aria-label=${t('chat.messageActions')}
              onKeyDown=${(e)=>act.onMenuKey(e)}
            >
              ${list.includes('reply')?item('reply','corner-up-left',t('chat.reply')):null}
              ${list.includes('report')?item('report','flag',t('chat.report')):null}
              ${list.includes('delete')?item('delete','trash',t('chat.delete'),true):null}
              ${list.includes('discord')&&jump?html`
                <a
                  role="menuitem"
                  tabindex="-1"
                  class="mcsh-cchat-menu-item"
                  href=${jump}
                  target="_blank"
                  rel="noopener"
                  onClick=${()=>act.closeMenu(false)}
                >
                  <${Icon} name="external-link" size=${15} />
                  <span>${t('chat.openInDiscord')}</span>
                </a>
              `:null}
            </div>
          `:null}
        </div>
      `:null}
    </div>
  `;
});

function DialogQuote({message}){
return html`
    <blockquote class="mcsh-cchat-dialog-quote">
      <strong>${message.author_name}</strong>
      <span>${excerptOf(message)}</span>
    </blockquote>
  `;
}





function ChatDialog({title,busy,onClose,children}){
const titleId=useId();
const ref=useRef(null);
const downOnScrimRef=useRef(false);
const live=useRef({busy,onClose});
live.current={busy,onClose};
useScrollLock();

useEffect(()=>{
const el=ref.current;
const first=el?.querySelector('[data-autofocus]')||tabStops(el)[0]||el;
first?.focus();
},[]);

useEffect(()=>{
const onKey=(e)=>{
const el=ref.current;
if(!el)return;
if(e.key==='Escape'){
e.preventDefault();
e.stopPropagation();
if(!live.current.busy)live.current.onClose();
return;
}
if(e.key!=='Tab')return;
const stops=tabStops(el);
if(!stops.length){
e.preventDefault();
el.focus();
return;
}
const first=stops[0];
const last=stops[stops.length-1];
const active=document.activeElement;
const inside=el.contains(active)&&active!==el;
const onFirst=active===first
||(first.type==='radio'&&active?.type==='radio'&&active.name===first.name);
if(e.shiftKey&&(!inside||onFirst)){
e.preventDefault();
last.focus();
}else if(!e.shiftKey&&(!inside||active===last)){
e.preventDefault();
first.focus();
}
};
document.addEventListener('keydown',onKey,true);
return()=>document.removeEventListener('keydown',onKey,true);
},[]);

return html`
    <${Portal}>
      <div
        class="mcsh-cchat-dialog-scrim"
        onMouseDown=${(e)=>{
downOnScrimRef.current=e.target===e.currentTarget;
}}
        onClick=${(e)=>{
const fromScrim=downOnScrimRef.current&&e.target===e.currentTarget;
downOnScrimRef.current=false;
if(fromScrim&&!busy)onClose();
}}
      >
        <div
          class="mcsh-cchat-dialog"
          role="dialog"
          aria-modal="true"
          aria-labelledby=${titleId}
          tabindex="-1"
          ref=${ref}
        >
          <h2 class="mcsh-cchat-dialog-title" id=${titleId}>${title}</h2>
          ${children}
        </div>
      </div>
    <//>
  `;
}

function ReportDialog({message,reasons,onClose,onReported}){
const group=useId();
const noteId=useId();
const[reason,setReason]=useState('');
const[note,setNote]=useState('');
const[busy,setBusy]=useState(false);
const[error,setError]=useState('');
const[done,setDone]=useState(false);
const closeRef=useRef(null);

useEffect(()=>{
if(done)closeRef.current?.focus();
},[done]);

const submit=async(e)=>{
e?.preventDefault?.();
if(!reason||busy)return;
setBusy(true);
setError('');
try{
const res=await communityChatApi.report(message.id,reason,note.trim());
setDone(true);
onReported(res);
}catch(err){
setError(formatApiError(err));
}finally{
setBusy(false);
}
};

return html`
    <${ChatDialog} title=${t('chat.reportMessage')} busy=${busy} onClose=${onClose}>
      ${done?html`
        <p class="mcsh-cchat-dialog-text" role="status">${t('chat.reportThanks')}</p>
        <div class="mcsh-cchat-dialog-foot">
          <button type="button" class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm" ref=${closeRef} onClick=${onClose}>${t('chat.close')}</button>
        </div>
      `:html`
        <form class="mcsh-cchat-dialog-form" onSubmit=${submit}>
          <${DialogQuote} message=${message} />
          <fieldset class="mcsh-cchat-dialog-reasons">
            <legend class="mcsh-cchat-dialog-label">${t('chat.whyAreYouReportingIt')}</legend>
            ${reasons.map((r)=>html`
              <label class="mcsh-cchat-dialog-reason" key=${r.value}>
                <input
                  type="radio"
                  name=${group}
                  value=${r.value}
                  checked=${reason===r.value}
                  onChange=${()=>setReason(r.value)}
                />
                <span>${reasonLabel(r)}</span>
              </label>
            `)}
          </fieldset>
          <label class="mcsh-cchat-dialog-label" for=${noteId}>${t('chat.noteForStaff')}</label>
          <textarea dir="auto"
            id=${noteId}
            class="mcsh-textarea mcsh-cchat-dialog-note"
            rows="3"
            maxlength=${NOTE_MAX}
            value=${note}
            onInput=${(e)=>setNote(e.currentTarget.value)}
          ></textarea>
          ${error?html`<p class="mcsh-warn-text mcsh-cchat-dialog-error" role="alert">${error}</p>`:null}
          <div class="mcsh-cchat-dialog-foot">
            <button type="button" class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm" disabled=${busy} onClick=${onClose}>${t('chat.cancel')}</button>
            <button
              type="submit"
              class="mcsh-btn mcsh-btn-accent mcsh-btn--sm"
              disabled=${!reason}
              aria-disabled=${busy?'true':undefined}
            >${t('chat.sendReport')}</button>
          </div>
        </form>
      `}
    <//>
  `;
}

function DeleteDialog({message,onClose,onDeleted}){
const[busy,setBusy]=useState(false);
const[error,setError]=useState('');

const confirm=async()=>{
if(busy)return;
setBusy(true);
setError('');
try{
const res=await communityChatApi.remove(message.id);
onDeleted(message,res);
}catch(err){
setError(formatApiError(err));
setBusy(false);
}
};

return html`
    <${ChatDialog} title=${t('chat.deleteThisMessage')} busy=${busy} onClose=${onClose}>
      <${DialogQuote} message=${message} />
      <p class="mcsh-cchat-dialog-text">${t('chat.deleteExplain')}</p>
      ${error?html`<p class="mcsh-warn-text mcsh-cchat-dialog-error" role="alert">${error}</p>`:null}
      <div class="mcsh-cchat-dialog-foot">
        <button type="button" class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm" data-autofocus disabled=${busy} onClick=${onClose}>${t('chat.cancel')}</button>
        <button
          type="button"
          class="mcsh-btn mcsh-btn-danger mcsh-btn--sm"
          aria-disabled=${busy?'true':undefined}
          onClick=${confirm}
        >${busy?t('chat.deleting'):t('chat.delete')}</button>
      </div>
    <//>
  `;
}

function ReplyingTo({name}){
const[before,after='']=t('chat.replyingTo',{name:'\u0001'}).split('\u0001');
return html`${before}<strong>${name}</strong>${after}`;
}






let lastConfig=null;


export function rememberedChatConfig(){
return lastConfig;
}








export function CommunityChatWait({channels=3,loggedIn=isLoggedIn()}){
return html`
    <div class="mcsh-cchat mcsh-cchat--wait" aria-hidden="true">
      ${channels>1?html`
        <div class="mcsh-cchat-channels">
          ${Array.from({length:channels},(_,i)=>html`
            <span class="mcsh-cchat-channel mcsh-skel" key=${i}>${'#xxxxxxx'.slice(0,6+(i%2))}</span>
          `)}
        </div>
      `:null}
      <p class="mcsh-cchat-topic"><span>&nbsp;</span></p>
      <div class="mcsh-cchat-stage">
        <div class="mcsh-cchat-body"><${SkeletonRows} rows=${4} height="2.2rem" panel=${false} /></div>
      </div>
      <div class="mcsh-cchat-rules"><span>&nbsp;</span></div>
      ${loggedIn?html`<p class="mcsh-muted mcsh-cchat-as">&nbsp;</p>`:null}
      ${loggedIn?html`
        <div class="mcsh-cchat-composer">
          <input class="mcsh-input" type="text" maxlength=${DEFAULT_MAX_LENGTH} tabindex="-1" disabled />
          <button class="mcsh-btn mcsh-btn-accent" type="button" tabindex="-1" disabled>${t('chat.send')}</button>
        </div>
      `:html`
        <div class="mcsh-cchat-composer mcsh-cchat-signin">
          <p class="mcsh-muted">${t('chat.signInToJoinThe')}</p>
          <span class="mcsh-btn mcsh-btn-accent">${t('chat.signIn')}</span>
        </div>
      `}
    </div>
  `;
}





export function CommunityChatDiscord({config,inviteUrl}){
const href=safeUrl(inviteUrl||config?.invite_url);
const locale=chatLocale();
const members=countOf(config?.discord?.member_count);
const online=countOf(config?.discord?.online_count);
const parts=[];
if(members!=null){
const count=members.toLocaleString(locale);
parts.push(members===1?t('chat.discordMember',{count}):t('chat.discordMembers',{count}));
}
if(online!=null)parts.push(t('chat.discordOnline',{count:online.toLocaleString(locale)}));
if(!href&&!parts.length)return null;


const waiting=!config?.answered&&href;
return html`
    <div class="mcsh-cchat-discord">
      ${parts.length?html`<span class="mcsh-cchat-discord-counts">${parts.join(' · ')}</span>`:null}
      ${waiting?html`
        <span class="mcsh-cchat-discord-counts mcsh-cchat-discord-counts--wait" aria-hidden="true">
          ${t('chat.discordMembers',{count:'00,000'})} · ${t('chat.discordOnline',{count:'0,000'})}
        </span>
      `:null}
      ${href?html`<a class="mcsh-link" href=${href} target="_blank" rel="noopener">${t('chat.joinTheDiscord')}</a>`:null}
    </div>
  `;
}

export function CommunityChat({inviteUrl,seedChannels,onConfig}){
const[loggedIn,setLoggedIn]=useState(isLoggedIn());


const seeded=Array.isArray(seedChannels)&&seedChannels.length?seedChannels:null;
const[config,setConfig]=useState(()=>(
lastConfig||(seeded?{channels:seeded,invite_url:inviteUrl||undefined}:null)
));


const[fullConfig,setFullConfig]=useState(Boolean(lastConfig));
const[channelId,setChannelId]=useState(()=>{
const starting=lastConfig?.channels?.length?lastConfig.channels:seeded;
return starting?starting[0].channel_id:'';
});
const[messages,setMessages]=useState([]);
const[draft,setDraft]=useState('');
const[error,setError]=useState('');
const[notice,setNotice]=useState(null);
const[sending,setSending]=useState(false);
const[loading,setLoading]=useState(true);
const[cooldown,setCooldown]=useState(()=>communityCooldownSecondsLeft());
const[handle,setHandle]=useState('');
const[status,setStatus]=useState(null);
const[hasOlder,setHasOlder]=useState(false);
const[loadingOlder,setLoadingOlder]=useState(false);
const[replyTo,setReplyTo]=useState(null);
const[menu,setMenu]=useState(null);
const[dialog,setDialog]=useState(null);
const[unseen,setUnseen]=useState(false);
const[highlightId,setHighlightId]=useState('');

const bodyRef=useRef(null);
const inputRef=useRef(null);
const socketRef=useRef(null);
const channelRef=useRef('');
const configRef=useRef(null);
const onConfigRef=useRef(onConfig);
const newestIdRef=useRef(0);
const fetchGenRef=useRef(0);

const openingRef=useRef(false);

const subscribedChannelRef=useRef('');
const catchUpBusyRef=useRef(false);
const catchUpAgainRef=useRef(false);
const lastFetchAtRef=useRef(0);
const lastSendAtRef=useRef(0);
const stickToBottomRef=useRef(true);
const lastChannelRefreshRef=useRef(0);
const postingRef=useRef(undefined);
const menuTriggerRef=useRef(null);
const dialogReturnRef=useRef(null);
const highlightTimerRef=useRef(0);
const act=useRef({}).current;
const countId=useId();

channelRef.current=channelId;
configRef.current=config;
onConfigRef.current=onConfig;

const channels=config?.channels||[];
const current=channels.find((c)=>c.channel_id===channelId)||null;
const invite=inviteUrl||config?.invite_url||'';
const limitSeconds=Number(current?.slowmode_seconds)
||Number(status?.rate_limit_seconds)
||Number(config?.rate_limit_seconds)
||8;
const maxLength=Number(config?.max_length)||DEFAULT_MAX_LENGTH;


const noChannels=!!config&&!channelId;
const paused=config?.posting==='paused';
const pauseText=config?.pause_notice||t('chat.chatPaused');
const blocked=loggedIn
?(status?.blocked||(paused?{code:'chat_paused',message:pauseText}:null))
:null;
const blockedText=!blocked
?''
:blocked.code==='chat_paused'
?(config?.pause_notice||blocked.message||pauseText)
:(blocked.message||t('chat.youCannotPostRightNow'));
const canPost=loggedIn&&!blocked&&!noChannels;

const absorb=(incoming)=>{
if(!incoming?.length)return;
const before=newestIdRef.current;
const top=newestId(incoming);
newestIdRef.current=Math.max(before,top);
setMessages((prev)=>mergeMessages(prev,incoming));
if(before&&top>before&&!stickToBottomRef.current)setUnseen(true);
};

const removeMessage=(id)=>{
const key=String(id??'');
if(!key)return;
setMessages((prev)=>prev.filter((m)=>String(m.id)!==key));
setReplyTo((prev)=>(prev&&String(prev.id)===key?null:prev));
setMenu((prev)=>(prev&&prev.id===key?null:prev));
};

const applyCooldown=(seconds)=>{
const wait=Math.max(0,Math.round(Number(seconds)||0));
setCommunityCooldown(wait);
setCooldown(wait);
};







const applyStatus=(next,askedAt=0)=>{
if(!next||typeof next!=='object')return;
const mutedFor=Math.max(0,Number(next.muted_seconds)||0);
const coolFor=Math.max(0,Math.round(Number(next.cooldown_seconds)||0));
setStatus(next.blocked||!mutedFor?next:{
...next,
blocked:{code:'chat_muted',message:t('chat.youCannotPostRightNow'),retry_after_seconds:mutedFor},
});
if(next.handle)setHandle(next.handle);
if(askedAt>=lastSendAtRef.current)setCooldown(coolFor);
else if(coolFor)setCooldown((n)=>Math.max(n,coolFor));
if(coolFor>communityCooldownSecondsLeft())setCommunityCooldown(coolFor);
};



const loadHandle=()=>{
api
.get('auth/me')
.then((me)=>{
if(isLoggedIn()&&me?.chat_handle)setHandle((prev)=>prev||me.chat_handle);
})
.catch(()=>{

});
};

const refreshStatus=(id=channelRef.current)=>{
if(!isLoggedIn())return Promise.resolve();
const askedAt=Date.now();
return communityChatApi
.status(id||undefined)
.then((next)=>{
if(!isLoggedIn()||(id||'')!==(channelRef.current||''))return;
applyStatus(next,askedAt);
if(!next?.handle)loadHandle();
})
.catch(()=>{
setCooldown((n)=>Math.max(n,communityCooldownSecondsLeft()));
loadHandle();
});
};










const loadChannel=(id)=>{
if(!id)return Promise.resolve();
const gen=++fetchGenRef.current;
openingRef.current=true;
lastFetchAtRef.current=Date.now();
return communityChatApi
.messages({channelId:id,limit:50})
.then((data)=>{
if(channelRef.current!==id||gen!==fetchGenRef.current)return;
const rows=data?.messages||[];
newestIdRef.current=Math.max(newestId(rows),newestIdRef.current);
setHasOlder(rows.length>=50);
setMessages((prev)=>{
const keep=prev.filter((msg)=>(
msg.pending||(Number(msg.id)||0)>newestId(rows)
));
return mergeMessages(rows,keep);
});
setLoading(false);
setError('');
})
.catch((err)=>{
if(channelRef.current!==id||gen!==fetchGenRef.current)return;
setError(formatApiError(err));
setLoading(false);
})
.finally(()=>{
if(gen===fetchGenRef.current)openingRef.current=false;
lastFetchAtRef.current=Date.now();
});
};


const catchUp=async(id)=>{
if(!id||openingRef.current)return;
if(catchUpBusyRef.current){
catchUpAgainRef.current=true;
return;
}
catchUpBusyRef.current=true;
try{
do{
catchUpAgainRef.current=false;
for(let page=0;page<MAX_CATCHUP_PAGES;page+=1){
const data=await communityChatApi.messages({
channelId:id,
afterId:newestIdRef.current,
limit:50,
});
if(channelRef.current!==id)return;
absorb(data?.messages||[]);
const latest=Number(data?.latest_id)||0;
if(latest>newestIdRef.current&&!(data?.messages||[]).length){

catchUpAgainRef.current=true;
break;
}
if(!data?.has_more)break;
}
}while(catchUpAgainRef.current&&channelRef.current===id);
}catch{



}finally{
catchUpBusyRef.current=false;
lastFetchAtRef.current=Date.now();
}
};

const loadOlder=async()=>{
const id=channelRef.current;
const before=oldestId(messages);
if(!id||!before||loadingOlder)return;
setLoadingOlder(true);
const el=bodyRef.current;
const previousHeight=el?el.scrollHeight:0;
try{
const data=await communityChatApi.messages({
channelId:id,
beforeId:before,
limit:50,
});
if(channelRef.current!==id)return;
const rows=data?.messages||[];
setHasOlder(Boolean(data?.has_more));
if(!rows.length)return;
stickToBottomRef.current=false;
setMessages((prev)=>mergeMessages(rows,prev));
requestAnimationFrame(()=>{
if(!el)return;
el.scrollTop=el.scrollHeight-previousHeight;
});
}catch{

}finally{
setLoadingOlder(false);
}
};

const refreshChannels=(preferId)=>{
lastChannelRefreshRef.current=Date.now();
return communityChatApi
.channels()
.then((answer)=>{

const data={...answer,answered:true};
lastConfig=data;
setFullConfig(true);
setConfig(data);
const ids=(data?.channels||[]).map((c)=>c.channel_id);
if(!ids.length){
setChannelId('');
setLoading(false);
return;
}
const keep=preferId&&ids.includes(preferId)?preferId:channelRef.current;
if(keep&&ids.includes(keep))return;
setChannelId(ids[0]);
})
.catch((err)=>{
setFullConfig(true);
setConfig((prev)=>(prev?{...prev,answered:true}:prev));
if(!configRef.current){
setError(formatApiError(err));
setLoading(false);
}
});
};

useEffect(()=>onAuthChange(({loggedIn:next})=>setLoggedIn(!!next)),[]);



useEffect(()=>{
if(!loggedIn){
setHandle('');
setStatus(null);
return undefined;
}
if(!channelId&&!noChannels)return undefined;
refreshStatus(channelId);
return undefined;
},[loggedIn,channelId,noChannels]);


useEffect(()=>{
const wait=Number(status?.blocked?.retry_after_seconds)||0;
if(!loggedIn||wait<=0||wait>BLOCK_RECHECK_MAX_S)return undefined;
const timer=setTimeout(()=>refreshStatus(),(wait+1)*1000);
return()=>clearTimeout(timer);
},[status,loggedIn]);


useEffect(()=>{
const posting=config?.posting;
if(postingRef.current!==undefined&&posting!==postingRef.current&&loggedIn)refreshStatus();
postingRef.current=posting;
},[config?.posting]);





useEffect(()=>{
refreshChannels();
},[]);

useEffect(()=>{
if(config)onConfigRef.current?.(config);
},[config]);



useEffect(()=>{
if(!channelId)return undefined;
setLoading(true);
newestIdRef.current=0;
stickToBottomRef.current=true;
setHasOlder(false);
setMessages([]);
setReplyTo(null);
setMenu(null);
setUnseen(false);
loadChannel(channelId);
return undefined;
},[channelId]);

useEffect(()=>{


if(socketRef.current&&socketRef.current.authMode!==(loggedIn?'auth':'public')){
socketRef.current.close();
socketRef.current=null;
}
if(!socketRef.current){
socketRef.current=createCommunitySocket({
onMessage:(msg)=>{
if(String(msg.channel_id)!==String(channelRef.current))return;
absorb([msg]);
},
onMessageDeleted:(msg)=>{
const id=String(msg?.id??'');
if(!id)return;
if(msg.channel_id&&String(msg.channel_id)!==String(channelRef.current))return;
removeMessage(id);
},








onSubscribed:()=>{
const id=channelRef.current;
if(!id)return;
const first=subscribedChannelRef.current!==id;
subscribedChannelRef.current=id;
if(openingRef.current)return;
if(first)catchUp(id);
else loadChannel(id);
},
});
socketRef.current.authMode=loggedIn?'auth':'public';
}
if(channelId)socketRef.current.subscribe(channelId);

const timer=setInterval(()=>{
if(document.visibilityState==='hidden')return;
const due=socketRef.current?.healthy?POLL_RECONCILE_MS:POLL_LIVE_MS;
if(Date.now()-lastFetchAtRef.current<due)return;
catchUp(channelRef.current);
},TICK_MS);

const onVisible=()=>{
if(document.visibilityState!=='visible')return;
catchUp(channelRef.current);
if(Date.now()-lastChannelRefreshRef.current>CHANNEL_REFRESH_MS){
refreshChannels(channelRef.current);
}
};
document.addEventListener('visibilitychange',onVisible);
const stopWake=onCommunityWake(()=>{
catchUp(channelRef.current);
if(!isLoggedIn())return;
refreshStatus();
});

return()=>{
clearInterval(timer);
document.removeEventListener('visibilitychange',onVisible);
stopWake();
};
},[channelId,loggedIn]);

useEffect(()=>()=>socketRef.current?.close(),[]);

useEffect(()=>()=>clearTimeout(highlightTimerRef.current),[]);


useEffect(()=>{
const el=bodyRef.current;
if(el&&stickToBottomRef.current)el.scrollTop=el.scrollHeight;
},[messages]);

const onScroll=(e)=>{
const el=e.currentTarget;
const distance=el.scrollHeight-el.scrollTop-el.clientHeight;
stickToBottomRef.current=distance<=STICK_TO_BOTTOM_PX;
if(stickToBottomRef.current&&unseen)setUnseen(false);
if(el.scrollTop<=24&&hasOlder&&!loadingOlder)loadOlder();
};

const scrollToBottom=()=>{
const el=bodyRef.current;
if(!el)return;
stickToBottomRef.current=true;
setUnseen(false);
el.scrollTo({top:el.scrollHeight,behavior:prefersReducedMotion()?'auto':'smooth'});
};

useEffect(()=>{
if(cooldown<=0)return undefined;
const timer=setTimeout(()=>setCooldown((n)=>Math.max(0,n-1)),1000);
return()=>clearTimeout(timer);
},[cooldown]);

useEffect(()=>{
const onStorage=(e)=>{
if(e.key&&!String(e.key).endsWith(':cchat-cooldown'))return;
setCooldown(communityCooldownSecondsLeft());
};
window.addEventListener('storage',onStorage);
return()=>window.removeEventListener('storage',onStorage);
},[]);

useEffect(()=>{
if(!notice)return undefined;
const timer=setTimeout(()=>setNotice(null),NOTICE_MS);
return()=>clearTimeout(timer);
},[notice]);

const menuItems=()=>[...(bodyRef.current?.querySelectorAll('[role="menu"] [role="menuitem"]')||[])];

useLayoutEffect(()=>{
if(!menu?.focus)return;
const items=menuItems();
(menu.focus==='last'?items[items.length-1]:items[0])?.focus();
},[menu]);

useEffect(()=>{
if(!menu)return undefined;
const onDown=(e)=>{
const open=bodyRef.current?.querySelector('[role="menu"]');
if(open?.contains(e.target)||menuTriggerRef.current?.contains(e.target))return;
setMenu(null);
};
document.addEventListener('pointerdown',onDown,true);
return()=>document.removeEventListener('pointerdown',onDown,true);
},[menu]);

const openMenu=(trigger,id,focus)=>{
const body=bodyRef.current;
let up=false;
if(trigger&&body){
const box=trigger.getBoundingClientRect();
const frame=body.getBoundingClientRect();
const below=frame.bottom-box.bottom;
up=below<MENU_ROOM_PX&&box.top-frame.top>below;
}
menuTriggerRef.current=trigger;
setMenu({id:String(id),up,focus});
};

const closeMenu=(returnFocus=true)=>{
const trigger=menuTriggerRef.current;
setMenu(null);
if(returnFocus&&trigger?.isConnected)trigger.focus();
};

const toggleMenu=(e,m)=>{
if(menu&&menu.id===String(m.id))closeMenu();
else openMenu(e.currentTarget,m.id,'first');
};

const onMoreKey=(e,m)=>{
if(e.key!=='ArrowDown'&&e.key!=='ArrowUp')return;
e.preventDefault();
openMenu(e.currentTarget,m.id,e.key==='ArrowUp'?'last':'first');
};

const onMenuKey=(e)=>{
const items=menuItems();
const at=items.indexOf(document.activeElement);
if(e.key==='Escape'){
e.preventDefault();
e.stopPropagation();
closeMenu();
}else if(e.key==='Tab'){
e.preventDefault();
closeMenu();
}else if((e.key==='ArrowDown'||e.key==='ArrowUp')&&items.length){
e.preventDefault();
const step=e.key==='ArrowDown'?1:-1;
const next=at<0?(step>0?0:items.length-1):(at+step+items.length)%items.length;
items[next].focus();
}else if((e.key==='Home'||e.key==='End')&&items.length){
e.preventDefault();
items[e.key==='Home'?0:items.length-1].focus();
}
};

const pick=(action,m)=>{
setMenu(null);
if(action==='reply'){
setReplyTo(m);
requestAnimationFrame(()=>inputRef.current?.focus());
return;
}
dialogReturnRef.current=menuTriggerRef.current;
setDialog({kind:action,message:m});
};

const closeDialog=()=>{
const back=dialogReturnRef.current;
dialogReturnRef.current=null;
setDialog(null);
requestAnimationFrame(()=>{
if(back?.isConnected)back.focus();
else bodyRef.current?.focus({preventScroll:true});
});
};

const onDeleted=(m,res)=>{
removeMessage(m.id);
closeDialog();
setNotice(res?.discord_removed===false
?{tone:'warn',text:t('chat.deletedDiscordLater')}
:{tone:'ok',text:t('chat.messageDeleted')});
};

const jumpTo=(id)=>{
const body=bodyRef.current;
const row=body?.querySelector(`[data-mid="${CSS.escape(String(id))}"]`);
if(!row)return;
const top=row.getBoundingClientRect().top-body.getBoundingClientRect().top+body.scrollTop-12;
stickToBottomRef.current=false;
body.scrollTo({top:Math.max(0,top),behavior:prefersReducedMotion()?'auto':'smooth'});
row.tabIndex=-1;
row.focus({preventScroll:true});
row.addEventListener('blur',()=>row.removeAttribute('tabindex'),{once:true});
setHighlightId(String(id));
clearTimeout(highlightTimerRef.current);
highlightTimerRef.current=setTimeout(()=>setHighlightId(''),HIGHLIGHT_MS);
};

Object.assign(act,{toggleMenu,onMoreKey,onMenuKey,pick,closeMenu,jumpTo});


const refuse=(err)=>{
const code=err?.code||'';
const sentence=formatApiError(err);
if(BLOCKED_CODES.has(code)){
setStatus((prev)=>({
...(prev||{}),
can_post:false,
blocked:{code,message:sentence,retry_after_seconds:Number(err?.retryAfter)||null},
}));
return;
}
if(err?.status===429)applyCooldown(errRetryOrLimit(err,limitSeconds));
setError(sentence);
};

const onSend=async(e)=>{
e?.preventDefault?.();
const body=draft.trim();
if(!body||sending||cooldown>0||blocked||noChannels)return;
setSending(true);
setError('');
lastSendAtRef.current=Date.now();



const nonce=newClientNonce();
const pendingId=`pending:${nonce}`;
const reply=replyTo;
stickToBottomRef.current=true;
setMessages((prev)=>[
...prev,
{
id:pendingId,
pending:true,
client_nonce:nonce,
channel_id:channelId,
author_kind:'customer',
author_name:handle||t('chat.you'),
body,
attachments:[],
reply:reply?{id:reply.id,author_name:reply.author_name,excerpt:excerptOf(reply)}:null,
created_at:new Date().toISOString(),
},
]);
setDraft('');
setReplyTo(null);

const post=()=>communityChatApi.send(channelId,body,nonce,reply?.id);
try{
let msg;
try{
msg=await post();
}catch(err){


if(!err?.status||err.status>=500)msg=await post();
else throw err;
}
applyCooldown(limitSeconds);
setMessages((prev)=>mergeMessages(prev.filter((m)=>m.id!==pendingId),msg?[msg]:[]));
newestIdRef.current=Math.max(newestIdRef.current,Number(msg?.id)||0);
}catch(err){
setMessages((prev)=>prev.filter((m)=>m.id!==pendingId));
setDraft((now)=>now||body);
if(reply&&err?.code!=='reply_gone')setReplyTo((now)=>now||reply);
refuse(err);
}finally{
setSending(false);
}
};

const onDraft=(e)=>{
setDraft(e.currentTarget.value);
if(error)setError('');
};

const onDraftKey=(e)=>{
if(e.key!=='Escape'||!replyTo)return;
e.preventDefault();
setReplyTo(null);
};

const composerPlaceholder=noChannels
?t('chat.chatIsNotOpenYet')
:blocked
?t('chat.youCannotPostRightNow')
:cooldown>0
?t('chat.sendAgainIn',{seconds:cooldown})
:t('chat.messageTheCommunity');
const showCount=canPost&&draft.length>maxLength*COUNT_FROM;

if(error&&!config){
return html`<p class="mcsh-muted">${t('chat.communityChatIsUnavailableRight')}</p>`;
}

const locale=chatLocale();
const onScreen=new Set(messages.map((m)=>String(m.id)));
const isOwn=(m)=>!m.pending
&&loggedIn
&&!!handle
&&m.author_kind==='customer'
&&String(m.author_name)===handle;
const actionsFor=(m,own)=>{
if(m.pending)return'';
const out=[];
if(canPost)out.push('reply');
if(loggedIn&&!own&&status?.can_report!==false)out.push('report');
if(own)out.push('delete');
if(safeUrl(m.jump_url))out.push('discord');
return out.join(' ');
};
const rows=[];
let lastDay='';
for(const m of messages){
const at=toDate(m.created_at);
const day=dayKey(at);
if(day&&day!==lastDay){
rows.push(html`<div class="mcsh-cchat-day" key=${`day:${day}`}><span>${dayLabel(at,locale)}</span></div>`);
lastDay=day;
}
const own=isOwn(m);
const open=menu?.id===String(m.id);
rows.push(html`
      <${MessageRow}
        key=${m.id}
        m=${m}
        locale=${locale}
        own=${own}
        actions=${actionsFor(m,own)}
        open=${open}
        up=${open&&!!menu.up}
        highlighted=${highlightId===String(m.id)}
        replyPresent=${!!m.reply&&!m.reply.missing&&onScreen.has(String(m.reply.id))}
        act=${act}
      />
    `);
}

return html`
    <div class="mcsh-cchat">
      ${channels.length>1?html`
        <div class="mcsh-cchat-channels" role="tablist" aria-label=${t('chat.communityChannels')}>
          ${channels.map((c)=>html`
            <button
              key=${c.channel_id}
              type="button"
              role="tab"
              aria-selected=${String(c.channel_id===channelId)}
              class=${`mcsh-cchat-channel ${c.channel_id===channelId?'is-active':''}`}
              title=${c.topic||''}
              onClick=${()=>setChannelId(c.channel_id)}
            >#${c.name}</button>
          `)}
        </div>
      `:null}
      ${current?.topic?html`
        <p class="mcsh-cchat-topic" title=${current.topic}>
          ${channels.length>1?null:html`<strong>#${current.name}</strong>`}
          <span>${current.topic}</span>
        </p>
      `:null}

      <div class="mcsh-cchat-stage">
        <div
          class="mcsh-cchat-body"
          ref=${bodyRef}
          onScroll=${onScroll}
          role="log"
          aria-live="polite"
          aria-label=${current?t('chat.messagesIn',{channel:current.name}):t('chat.messages')}
          tabindex="-1"
        >
          ${loading?html`<${SkeletonRows} rows=${4} height="2.2rem" panel=${false} />`:null}
          ${!loading&&hasOlder?html`
            <button
              type="button"
              class="mcsh-cchat-older"
              disabled=${loadingOlder}
              onClick=${loadOlder}
            >${loadingOlder?t('chat.loading'):t('chat.loadEarlierMessages')}</button>
          `:null}
          ${!loading&&noChannels?html`
            <p class="mcsh-muted mcsh-cchat-empty">
              ${t('chat.chatIsStillBeingSet')}
              ${invite?html`
                ${' '}<a class="mcsh-link" href=${invite} target="_blank" rel="noopener">${t('chat.joinTheDiscord')}</a>
                ${' '}${t('chat.inTheMeantime')}
              `:null}
            </p>
          `:null}
          ${!loading&&!noChannels&&!messages.length?html`
            <p class="mcsh-muted mcsh-cchat-empty">
              ${t('chat.nothingHereYetSayHello')}
            </p>
          `:null}
          ${rows}
        </div>
        ${unseen?html`
          <button type="button" class="mcsh-cchat-newpill" onClick=${scrollToBottom}>
            <${Icon} name="arrow-down" size=${14} />
            <span>${t('chat.newMessages')}</span>
          </button>
        `:null}
      </div>

      ${config?.rules?html`
        <details class="mcsh-cchat-rules">
          <summary>${t('chat.chatRules')}</summary>
          <p>${config.rules}</p>
        </details>
      `:(fullConfig?null:html`<div class="mcsh-cchat-rules" aria-hidden="true"><span>&nbsp;</span></div>`)}

      ${loggedIn?html`
        <p class="mcsh-muted mcsh-cchat-as">
          ${handle?html`
            ${t('chat.postingAs')} <strong>${handle}</strong>.
            ${' '}<a class="mcsh-link" href="/account/profile" onClick=${go('/account/profile')}>${t('chat.change')}</a>
          `:'\u00a0'}
        </p>
      `:null}

      ${loggedIn?html`
        <form class="mcsh-cchat-composer" onSubmit=${onSend}>
          ${blocked?html`
            <p class="mcsh-cchat-blocked" role="status">
              <span>${blockedText}</span>
              ${blocked.code==='verify_email'?html`
                <a class="mcsh-link" href="/account" onClick=${go('/account')}>${t('chat.openYourAccount')}</a>
              `:null}
            </p>
          `:null}
          ${canPost&&replyTo?html`
            <div class="mcsh-cchat-replying">
              <span class="mcsh-cchat-replying-text"><${ReplyingTo} name=${replyTo.author_name} /></span>
              <button
                type="button"
                class="mcsh-cchat-replying-cancel"
                aria-label=${t('chat.cancelReply')}
                title=${t('chat.cancelReply')}
                onClick=${()=>{
setReplyTo(null);
inputRef.current?.focus();
}}
              >
                <${Icon} name="x" size=${14} />
              </button>
            </div>
          `:null}
          <input
            class="mcsh-input"
            type="text"
            ref=${inputRef}
            value=${draft}
            maxLength=${maxLength}
            enterkeyhint="send"
            autocomplete="off"
            placeholder=${composerPlaceholder}
            aria-label=${t('chat.yourMessage')}
            aria-describedby=${showCount?countId:undefined}
            disabled=${noChannels||!!blocked}
            onInput=${onDraft}
            onKeyDown=${onDraftKey}
          />
          ${showCount?html`
            <span class=${`mcsh-cchat-count${draft.length>=maxLength?' is-full':''}`} id=${countId}>
              <span aria-hidden="true">${`${draft.length}/${maxLength}`}</span>
              <span class="mcsh-sr-only">${t('chat.characterCount',{count:draft.length,max:maxLength})}</span>
            </span>
          `:null}
          <button
            class="mcsh-btn mcsh-btn-accent"
            type="submit"
            disabled=${sending||noChannels||cooldown>0||!!blocked||!draft.trim()}
          >${cooldown>0&&!blocked?`${cooldown}s`:t('chat.send')}</button>
        </form>
      `:html`
        <div class="mcsh-cchat-composer mcsh-cchat-signin">
          <p class="mcsh-muted">${paused?pauseText:t('chat.signInToJoinThe')}</p>
          <a class="mcsh-btn mcsh-btn-accent" href="/login?next=/community" onClick=${go('/login?next=/community')}>${t('chat.signIn')}</a>
        </div>
      `}

      ${error?html`<p class="mcsh-warn-text mcsh-cchat-note" role="alert">${error}</p>`:null}
      ${notice?html`
        <p class=${`mcsh-cchat-note${notice.tone==='ok'?' is-ok':' mcsh-warn-text'}`} role="status">${notice.text}</p>
      `:null}

      ${dialog?.kind==='report'?html`
        <${ReportDialog}
          message=${dialog.message}
          reasons=${reportReasons(config)}
          onClose=${closeDialog}
          onReported=${(res)=>{
if(res?.hidden)removeMessage(dialog.message.id);
}}
        />
      `:null}
      ${dialog?.kind==='delete'?html`
        <${DeleteDialog} message=${dialog.message} onClose=${closeDialog} onDeleted=${onDeleted} />
      `:null}
    </div>
  `;
}

function errRetryOrLimit(err,fallback){
const fromHeader=Number(err?.retryAfter);
if(Number.isFinite(fromHeader)&&fromHeader>0)return fromHeader;
return fallback;
}
