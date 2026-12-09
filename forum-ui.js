








import{h,Fragment}from'../vendor/preact.mjs';
import{useCallback,useEffect,useRef,useState}from'../vendor/hooks.mjs';
import htm from'../vendor/htm.mjs';
import{boardIconName,EditorCounter,EditorField}from'./community-ui.js';
import{Select}from'./select.js';
import{showToast}from'./toast.js';
import{Modal}from'./ui.js';
import{Icon}from'../lib/icons.js';
import{go}from'../lib/nav.js';
import{fmtAge,fmtWhen}from'../lib/format.js';
import{useT}from'../lib/i18n.js';
import{useResource}from'../lib/panel-resource.js';
import{isLoggedIn,onAuthChange}from'../auth.js';
import{formatApiError}from'../api.js';
import{useBranding}from'../lib/branding.js';
import{mediaImg}from'../lib/media.js';
import{guidesBase}from'../lib/community-guides-api.js';
import{ImageToolButton,useImageInsert,withoutUploadMarks}from'./image-picker.js';
import{
forumApi,
forumBase,
KIND_LABEL_KEYS,
profileHref,
REACTION_LABELS,
reactionIconUrl,
reactionName,
REPORT_CATEGORIES,
roleLabel,
tagHref,
}from'../lib/community-forum-api.js';

const html=htm.bind(h);


const t=useT('community');




















export function useKeptResource(key,load,{scope='',...options}={}){
const read=useResource(key,load,{words:(err)=>formatApiError(err),...options});
const kept=useRef({scope,data:null});
if(kept.current.scope!==scope)kept.current={scope,data:null};
if(read.data!==null)kept.current.data=read.data;
const data=read.data!==null?read.data:kept.current.data;
return{
...read,
data,
stale:read.data===null&&data!==null&&!read.error,
loading:data===null&&!read.error,
};
}





export function initial(name){
const text=String(name||'').trim();
return text?text.charAt(0).toUpperCase():'?';
}


export function avatarTone(handle){
const text=String(handle||'');
return text?[...text].reduce((sum,ch)=>sum+ch.charCodeAt(0),0)%6:0;
}






export function Avatar({author,size=40}){
const handle=author?.handle||'';
const style=`width:${size}px;height:${size}px`;
if(author?.avatar){
return html`<img class="mcsh-forum-avatar" style=${style} ...${mediaImg(author.avatar,{sizes:`${size}px`,width:size,height:size})} alt="" loading="lazy" />`;
}
const tone=avatarTone(handle);
return html`
    <span class=${`mcsh-forum-avatar mcsh-forum-avatar--initial mcsh-forum-avatar--t${tone}`}
      style=${style} aria-hidden="true">${initial(handle)}</span>
  `;
}

export function RoleBadge({role,size='sm'}){
const branding=useBranding();
const value=String(role||'member').toLowerCase();
if(value==='member')return null;


return html`<span class=${`mcsh-forum-role mcsh-forum-role--${value} mcsh-forum-role--${size}`}>${roleLabel(branding,value)}</span>`;
}






export function ReactionGlyph({kind,size='sm'}){
const branding=useBranding();
const[broken,setBroken]=useState(false);
const src=broken?'':reactionIconUrl(branding,kind);
const name=reactionName(kind);
if(src){
return html`<img class=${`mcsh-forum-reaction-icon mcsh-forum-reaction-icon--${size}`}
      src=${src} alt=${name} title=${name} loading="lazy" decoding="async"
      onError=${()=>setBroken(true)} />`;
}
return html`<span class="mcsh-forum-reaction-glyph" role="img" aria-label=${name} title=${name}>${REACTION_LABELS[kind]||'⭐'}</span>`;
}

export function AuthorLink({branding,author}){
if(!author?.handle)return html`<span class="mcsh-muted">${t('forum.deletedMember')}</span>`;
const href=profileHref(branding,author.handle);
return html`<a class="mcsh-forum-author" href=${href} onClick=${go(href)}>${author.handle}</a>`;
}


export function KindBadge({kind}){
const value=String(kind||'discussion').toLowerCase();
const key=KIND_LABEL_KEYS[value];
if(!key)return null;
return html`<span class=${`mcsh-forum-kind mcsh-forum-kind--${value}`}>${t(key)}</span>`;
}


function Glyph({name,label}){
return html`
    <span class="mcsh-forum-badge-glyph" title=${label} aria-label=${label}>
      <${Icon} name=${name} size=${14} />
    </span>
  `;
}

export function TagChip({branding,tag,active=false,onClick}){
const href=tagHref(branding,tag);
return html`
    <a
      class=${`mcsh-forum-tag${active?' is-active':''}`}
      href=${href}
      onClick=${onClick?(e)=>{e.preventDefault();onClick(tag);}:go(href)}
    >${tag}</a>
  `;
}


export function count(key,value){
const n=Number(value)||0;
return t(key,{count:n});
}












export function ThreadRow({branding,thread,showBoard=false,unread=0,actions=null}){
const href=thread.url;
const boardHref=thread.category?.url||`${forumBase(branding)}/${thread.category?.slug||''}`;
const classes=[
'mcsh-forum-thread-row',
thread.is_sticky?'is-sticky':'',
thread.is_locked?'is-locked':'',
unread>0?'is-unread':'',
].filter(Boolean).join(' ');
return html`
    <article class=${classes}>
      <${Avatar} author=${thread.author} size=${40} />
      <div class="mcsh-forum-thread-main">
        <div class="mcsh-forum-thread-title-row">
          <a class="mcsh-forum-thread-title" href=${href} onClick=${go(href)} dir="auto">
            ${thread.is_sticky?html`<${Glyph} name="pin" label=${t('forum.pinned')} />`:null}
            ${thread.is_locked?html`<${Glyph} name="lock" label=${t('forum.locked')} />`:null}
            ${thread.title}
          </a>
          ${unread>0?html`<span class="mcsh-forum-unread" title=${count('forum.unreadPosts',unread)}>${unread}</span>`:null}
        </div>
        ${thread.excerpt?html`<p class="mcsh-forum-thread-excerpt">${thread.excerpt}</p>`:null}
        <div class="mcsh-forum-thread-meta">
          <${KindBadge} kind=${thread.kind} />
          ${thread.has_solution?html`
            <span class="mcsh-forum-answered"><${Icon} name="check-circle" size=${13} /> ${t('forum.answered')}</span>
          `:null}
          ${showBoard&&thread.category?.name?html`
            <a class="mcsh-forum-board-chip" href=${boardHref} onClick=${go(boardHref)}>
              <${Icon} name=${boardIconName(thread.category)} size=${12} />
              ${thread.category.name}
            </a>
          `:null}
          <${AuthorLink} branding=${branding} author=${thread.author} />
          <${RoleBadge} role=${thread.author?.role} />
          <time dateTime=${thread.created_at} title=${fmtWhen(thread.created_at)}>${fmtAge(thread.created_at)}</time>
          ${thread.tags?.length?html`
            <span class="mcsh-forum-thread-tags">
              ${thread.tags.slice(0,4).map((tag)=>html`<${TagChip} key=${tag} branding=${branding} tag=${tag} />`)}
            </span>
          `:null}
        </div>
      </div>
      <div class="mcsh-forum-thread-stats">
        <span class="mcsh-forum-thread-stat" title=${count('forum.repliesCount',thread.reply_count)}>
          <${Icon} name="message-circle" size=${14} />
          <strong>${thread.reply_count}</strong>
        </span>
        <span class="mcsh-forum-thread-stat" title=${count('forum.votesCount',thread.vote_score)}>
          <${Icon} name="arrow-up-down" size=${14} />
          <strong>${thread.vote_score}</strong>
        </span>
        <span class="mcsh-forum-thread-stat" title=${count('forum.viewsCount',thread.view_count)}>
          <${Icon} name="eye" size=${14} />
          <strong>${thread.view_count}</strong>
        </span>
        <span class="mcsh-forum-thread-last" title=${fmtWhen(thread.last_post_at||thread.created_at)}>
          ${t('forum.lastActivity',{when:fmtAge(thread.last_post_at||thread.created_at)})}
        </span>
        ${actions}
      </div>
    </article>
  `;
}

export function ThreadList({branding,threads,showBoard=false}){
return html`
    <div class="mcsh-forum-thread-list">
      ${threads.map((thread)=>html`<${ThreadRow} key=${thread.id} branding=${branding} thread=${thread} showBoard=${showBoard} />`)}
    </div>
  `;
}











export function ReplyRow({branding,reply}){
const thread=reply.thread||{};
const boardHref=thread.category?.url||`${forumBase(branding)}/${thread.category?.slug||''}`;
return html`
    <article class=${`mcsh-forum-reply-row${reply.is_solution?' is-solution':''}`}>
      <div class="mcsh-forum-reply-head">
        <${KindBadge} kind=${thread.kind} />
        <a class="mcsh-forum-reply-thread" href=${reply.url} onClick=${go(reply.url)}>${thread.title||reply.thread_title}</a>
        ${thread.category?.name?html`
          <a class="mcsh-forum-board-chip" href=${boardHref} onClick=${go(boardHref)}>
            <${Icon} name=${boardIconName(thread.category)} size=${12} />
            ${thread.category.name}
          </a>
        `:null}
      </div>
      ${reply.excerpt?html`<p class="mcsh-forum-reply-excerpt">${reply.excerpt}</p>`:null}
      <div class="mcsh-forum-reply-meta">
        ${reply.is_solution?html`
          <span class="mcsh-forum-answered"><${Icon} name="check-circle" size=${13} /> ${t('forum.acceptedAnswer')}</span>
        `:null}
        <span class="mcsh-forum-reply-stat" title=${count('forum.votesCount',reply.vote_score)}>
          <${Icon} name="arrow-up-down" size=${13} /> ${reply.vote_score}
        </span>
        <time dateTime=${reply.created_at} title=${fmtWhen(reply.created_at)}>${fmtAge(reply.created_at)}</time>
        <a class="mcsh-forum-reply-jump" href=${reply.url} onClick=${go(reply.url)}>${t('forum.viewReply')}</a>
      </div>
    </article>
  `;
}

export function ReplyList({branding,replies}){
return html`
    <div class="mcsh-forum-reply-list">
      ${replies.map((reply)=>html`<${ReplyRow} key=${reply.post_id} branding=${branding} reply=${reply} />`)}
    </div>
  `;
}






export function SortTabs({options,value,onChange,label}){
return html`
    <div class="mcsh-forum-orders" role="tablist" aria-label=${label}>
      ${options.map((option)=>html`
        <button
          key=${option.value}
          type="button"
          role="tab"
          aria-selected=${value===option.value}
          class=${`mcsh-forum-order${value===option.value?' is-active':''}`}
          onClick=${()=>onChange(option.value)}
        >${t(option.labelKey)}</button>
      `)}
    </div>
  `;
}


export function Pager({page,totalPages,onPage}){
if(totalPages<=1)return null;
const pages=[];
const first=Math.max(1,Math.min(page-2,totalPages-4));
const last=Math.min(totalPages,first+4);
for(let n=first;n<=last;n+=1)pages.push(n);
return html`
    <nav class="mcsh-forum-pager" aria-label=${t('forum.pagination')}>
      <button type="button" class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm" disabled=${page<=1}
        onClick=${()=>onPage(page-1)} aria-label=${t('forum.previous')}>
        <${Icon} name="chevron-left" size=${14} />
      </button>
      ${first>1?html`
        <button type="button" class="mcsh-forum-page" onClick=${()=>onPage(1)}>1</button>
        ${first>2?html`<span class="mcsh-forum-page-gap">…</span>`:null}
      `:null}
      ${pages.map((n)=>html`
        <button key=${n} type="button" class=${`mcsh-forum-page${n===page?' is-active':''}`}
          aria-current=${n===page?'page':undefined} onClick=${()=>onPage(n)}>${n}</button>
      `)}
      ${last<totalPages?html`
        ${last<totalPages-1?html`<span class="mcsh-forum-page-gap">…</span>`:null}
        <button type="button" class="mcsh-forum-page" onClick=${()=>onPage(totalPages)}>${totalPages}</button>
      `:null}
      <button type="button" class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm" disabled=${page>=totalPages}
        onClick=${()=>onPage(page+1)} aria-label=${t('forum.next')}>
        <${Icon} name="chevron-right" size=${14} />
      </button>
      <span class="mcsh-forum-pager-note">${t('forum.pageOf',{page,total:totalPages})}</span>
    </nav>
  `;
}






export function FieldGroup({label,hint,children}){
return html`
    <div class="mcsh-editor-field" role="group" aria-label=${label}>
      <span class="mcsh-label">${label}</span>
      ${children}
      ${hint?html`<span class="mcsh-field-hint">${hint}</span>`:null}
    </div>
  `;
}

function replacementLink(branding,replacedBy){
if(replacedBy?.section==='guides')return{href:guidesBase(branding),name:t('hub.guides')};
if(replacedBy?.board&&replacedBy.url)return{href:replacedBy.url,name:replacedBy.name||replacedBy.board};
return null;
}






export function RetiredBoardNotice({branding,board}){
if(!board?.retired)return null;
const next=replacementLink(branding,board.replaced_by);
return html`
    <div class="mcsh-alert mcsh-alert--warn mcsh-forum-retired" role="note">
      <${Icon} name="alert-triangle" size=${16} />
      <p>
        <strong>${t('forum.retiredTitle')}</strong> ${t('forum.retiredBody')}
        ${next?html` <a class="mcsh-forum-retired-link" href=${next.href} onClick=${go(next.href)}>${t('forum.retiredUse',{name:next.name})}<${Icon} name="arrow-right" size=${14} /></a>`:null}
      </p>
    </div>
  `;
}


export function ForumEmpty({icon='message-circle',title,children,action}){
return html`
    <div class="mcsh-empty mcsh-forum-empty-state">
      <span class="mcsh-empty__icon"><${Icon} name=${icon} size=${22} /></span>
      <h3>${title}</h3>
      ${children?html`<p>${children}</p>`:null}
      ${action||null}
    </div>
  `;
}





let _viewer=null;
let _viewerAt=0;
let _viewerPromise=null;
const _viewerListeners=new Set();









const VIEWER_MAX_AGE_MS=5*60_000;

function broadcastViewer(){
for(const fn of _viewerListeners)fn(_viewer);
}







export function invalidateForumViewer({keep=false}={}){
_viewerAt=0;
_viewerPromise=null;
if(keep){
loadViewer().catch(()=>{});
return;
}
_viewer=null;
broadcastViewer();
}

onAuthChange(()=>invalidateForumViewer());

async function loadViewer(){
if(!isLoggedIn())return null;
if(_viewer&&Date.now()-_viewerAt<VIEWER_MAX_AGE_MS)return _viewer;
if(!_viewerPromise){
_viewerPromise=forumApi.me()
.then((res)=>{_viewer=res;_viewerAt=Date.now();broadcastViewer();return res;})


.catch(()=>_viewer)
.finally(()=>{_viewerPromise=null;});
}
return _viewerPromise;
}







export function warmForumViewer(){
loadViewer().catch(()=>{});
}








export function useForumViewer(){
const[viewer,setViewer]=useState(()=>(isLoggedIn()?_viewer:null));
useEffect(()=>{
let alive=true;
_viewerListeners.add(setViewer);
loadViewer().then((res)=>{if(alive)setViewer(res);});
return()=>{alive=false;_viewerListeners.delete(setViewer);};
},[]);
const refresh=useCallback(()=>{
invalidateForumViewer({keep:true});
return loadViewer();
},[]);
return{viewer,refresh};
}





export function ForumActions({branding,viewer,boardSlug=null,compact=false}){
const base=forumBase(branding);
const[query,setQuery]=useState('');
const authed=isLoggedIn();
const newHref=boardSlug?`${base}/new?board=${encodeURIComponent(boardSlug)}`:`${base}/new`;
const canStart=authed&&(viewer?viewer.can_start_threads!==false:true);

function submit(e){
e.preventDefault();
const q=query.trim();
if(q.length<2)return;
go(`${base}/search?q=${encodeURIComponent(q)}`)(e);
}

return html`
    <div class=${`mcsh-forum-actions${compact?' is-compact':''}`}>
      <form class="mcsh-forum-actions-search" role="search" onSubmit=${submit}>
        <${Icon} name="search" size=${14} />
        <input
          maxlength="120"
          class="mcsh-input"
          type="search"
          value=${query}
          placeholder=${t('forum.searchTheForum')}
          aria-label=${t('forum.searchTheForum')}
          onInput=${(e)=>setQuery(e.currentTarget.value)}
        />
      </form>
      ${authed?html`
        <a class="mcsh-forum-actions-link" href=${`${base}/subscriptions`} onClick=${go(`${base}/subscriptions`)}>
          <${Icon} name="bell" size=${15} />
          <span>${t('forum.following')}</span>
          ${viewer?.unread_following?html`<span class="mcsh-forum-count-badge">${viewer.unread_following}</span>`:null}
        </a>
      `:null}
      ${viewer?.is_staff?html`
        <a class="mcsh-forum-actions-link" href=${`${base}/moderation`} onClick=${go(`${base}/moderation`)}>
          <${Icon} name="shield" size=${15} />
          <span>${t('forum.moderation')}</span>
          ${viewer.open_reports?html`<span class="mcsh-forum-count-badge is-alert">${viewer.open_reports}</span>`:null}
        </a>
      `:null}
      ${canStart?html`
        <a class="mcsh-btn mcsh-btn-accent mcsh-btn--sm" href=${newHref} onClick=${go(newHref)}>
          <${Icon} name="plus" size=${14} /> ${t('forum.newThread')}
        </a>
      `:(!authed?html`
        <a class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm" href="/login" onClick=${go('/login')}>${t('forum.signInToPost')}</a>
      `:null)}
    </div>
  `;
}





const DRAFT_PREFIX='mcsh-forum-draft:';

export function readDraft(key){
if(!key)return'';
try{
return localStorage.getItem(DRAFT_PREFIX+key)||'';
}catch{
return'';
}
}

export function writeDraft(key,value){
if(!key)return;
try{
if(value&&value.trim())localStorage.setItem(DRAFT_PREFIX+key,value);
else localStorage.removeItem(DRAFT_PREFIX+key);
}catch{

}
}

export function clearDraft(key){
writeDraft(key,'');
}


function wrapSelection(textarea,before,after,placeholder){
const start=textarea.selectionStart;
const end=textarea.selectionEnd;
const value=textarea.value;
const selected=value.slice(start,end)||placeholder;
const next=value.slice(0,start)+before+selected+after+value.slice(end);
const cursor=start+before.length;
return{next,selectionStart:cursor,selectionEnd:cursor+selected.length};
}


function prefixLines(textarea,prefix,placeholder){
const value=textarea.value;
let start=textarea.selectionStart;
let end=textarea.selectionEnd;
start=value.lastIndexOf('\n',start-1)+1;
const lineEnd=value.indexOf('\n',end);
end=lineEnd===-1?value.length:lineEnd;
const block=value.slice(start,end)||placeholder;
const prefixed=block.split('\n').map((line)=>prefix+line).join('\n');
const lead=start>0&&value[start-1]!=='\n'?'\n':'';
const next=value.slice(0,start)+lead+prefixed+value.slice(end);
return{next,selectionStart:start+lead.length,selectionEnd:start+lead.length+prefixed.length};
}

const TOOLS=[
{id:'bold',icon:'bold',labelKey:'forum.toolBold',apply:(ta)=>wrapSelection(ta,'**','**',t('forum.toolBoldSample'))},
{id:'italic',icon:'italic',labelKey:'forum.toolItalic',apply:(ta)=>wrapSelection(ta,'_','_',t('forum.toolItalicSample'))},
{id:'code',icon:'code',labelKey:'forum.toolCode',apply:(ta)=>wrapSelection(ta,'`','`','code')},
{id:'block',icon:'terminal',labelKey:'forum.toolCodeBlock',apply:(ta)=>wrapSelection(ta,'\n```\n','\n```\n',t('forum.toolCodeBlockSample'))},
{id:'quote',icon:'quote',labelKey:'forum.toolQuote',apply:(ta)=>prefixLines(ta,'> ',t('forum.toolQuoteSample'))},
{id:'list',icon:'list',labelKey:'forum.toolList',apply:(ta)=>prefixLines(ta,'- ',t('forum.toolListSample'))},
{id:'link',icon:'link',labelKey:'forum.toolLink',apply:(ta)=>wrapSelection(ta,'[','](https://)',t('forum.toolLinkSample'))},
];










export function Composer({
label,
placeholder,
maxChars,
busy=false,
disabled=false,
onSubmit,
onCancel,
initialValue='',
draftKey=null,
insert=null,
rows=6,
autoFocus=false,
submitIcon='send',
}){
const[value,setValue]=useState(()=>initialValue||withoutUploadMarks(readDraft(draftKey)));
const[restored,setRestored]=useState(()=>!initialValue&&Boolean(withoutUploadMarks(readDraft(draftKey)).trim()));
const[tab,setTab]=useState('write');
const[preview,setPreview]=useState('');
const[previewBusy,setPreviewBusy]=useState(false);
const textarea=useRef(null);
const consumedInsert=useRef(null);
const images=useImageInsert({
textarea,
purpose:'forum_image',
update:(fn)=>{
setValue(fn);
setRestored(false);
},
});


useEffect(()=>{
if(!insert||insert===consumedInsert.current)return;
consumedInsert.current=insert;
setValue((current)=>(current.trim()?`${current.replace(/\s+$/,'')}\n\n${insert.text}`:insert.text));
setTab('write');
setRestored(false);
requestAnimationFrame(()=>{
const ta=textarea.current;
if(!ta)return;
ta.focus();
ta.selectionStart=ta.selectionEnd=ta.value.length;
ta.scrollIntoView({block:'center',behavior:'smooth'});
});
},[insert]);

useEffect(()=>{
if(autoFocus)requestAnimationFrame(()=>textarea.current?.focus());
},[autoFocus]);

useEffect(()=>{
if(!draftKey)return undefined;
const timer=setTimeout(()=>writeDraft(draftKey,value),400);
return()=>clearTimeout(timer);
},[draftKey,value]);

function change(next,selection){
setValue(next);
setRestored(false);
if(selection){
requestAnimationFrame(()=>{
const ta=textarea.current;
if(!ta)return;
ta.focus();
ta.setSelectionRange(selection.selectionStart,selection.selectionEnd);
});
}
}

function tool(entry){
const ta=textarea.current;
if(!ta)return;
const{next,selectionStart,selectionEnd}=entry.apply(ta);
change(next,{selectionStart,selectionEnd});
}

async function showPreview(){
if(tab==='preview')return;
setTab('preview');
if(!value.trim()){setPreview('');return;}
setPreviewBusy(true);
try{
const res=await forumApi.preview(value);
setPreview(res.body_html||'');
}catch(err){
showToast(formatApiError(err),'error');
setTab('write');
}finally{
setPreviewBusy(false);
}
}

function submit(e){
e?.preventDefault?.();
if(busy||disabled||images.busy||!value.trim())return;
onSubmit(value,()=>{setValue('');setTab('write');clearDraft(draftKey);});
}

function keydown(e){
if((e.ctrlKey||e.metaKey)&&e.key==='Enter')submit(e);
}

const over=maxChars&&value.length>maxChars;
return html`
    <form class="mcsh-forum-composer" onSubmit=${submit}>
      <div class="mcsh-forum-composer-bar">
        <div class="mcsh-forum-composer-tabs" role="tablist">
          <button type="button" role="tab" aria-selected=${tab==='write'}
            class=${`mcsh-forum-composer-tab${tab==='write'?' is-active':''}`}
            onClick=${()=>setTab('write')}>${t('forum.write')}</button>
          <button type="button" role="tab" aria-selected=${tab==='preview'}
            class=${`mcsh-forum-composer-tab${tab==='preview'?' is-active':''}`}
            onClick=${showPreview}>${t('forum.preview')}</button>
        </div>
        ${tab==='write'?html`
          <div class="mcsh-forum-tools" role="toolbar" aria-label=${t('forum.formatting')}>
            ${TOOLS.map((entry)=>html`
              <button key=${entry.id} type="button" class="mcsh-forum-tool" title=${t(entry.labelKey)}
                aria-label=${t(entry.labelKey)} onClick=${()=>tool(entry)}>
                <${Icon} name=${entry.icon} size=${15} />
              </button>
            `)}
            ${images.enabled?html`<${ImageToolButton} onOpen=${images.open} />`:null}
          </div>
        `:null}
      </div>
      ${tab==='preview'
?html`
          <div class="mcsh-forum-post-body mcsh-forum-preview" aria-live="polite">
            ${previewBusy
?html`<p class="mcsh-muted">${t('forum.renderingPreview')}</p>`
:(preview
?html`<div dangerouslySetInnerHTML=${{__html:preview}}></div>`
:html`<p class="mcsh-muted">${t('forum.nothingToPreviewYet')}</p>`)}
          </div>
        `
:html`
          <textarea dir="auto"
            ref=${textarea}
            class=${`mcsh-textarea mcsh-forum-textarea${images.over?' is-drop-over':''}`}
            rows=${rows}
            maxLength=${maxChars||undefined}
            placeholder=${placeholder}
            value=${value}
            onInput=${(e)=>change(e.currentTarget.value)}
            onKeyDown=${keydown}
            ...${images.bind}
          ></textarea>
        `}
      ${images.dialog}
      <div class="mcsh-forum-composer-foot">
        <div class="mcsh-forum-composer-hints">
          ${restored?html`
            <span class="mcsh-forum-draft-note">
              ${t('forum.draftRestored')}
              <button type="button" class="mcsh-forum-link" onClick=${()=>{change('');clearDraft(draftKey);}}>${t('forum.discardDraft')}</button>
            </span>
          `:html`<span class="mcsh-forum-composer-hint">${t('forum.markdownAndShortcutHint')}</span>`}
          ${maxChars?html`<${EditorCounter} used=${value.length} max=${maxChars} />`:null}
        </div>
        <div class="mcsh-forum-composer-actions">
          ${onCancel?html`<button type="button" class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm" onClick=${()=>{clearDraft(draftKey);onCancel();}}>${t('forum.cancel')}</button>`:null}
          <button type="submit" class="mcsh-btn mcsh-btn-accent mcsh-btn--sm" disabled=${busy||disabled||images.busy||!value.trim()||over}>
            ${busy
?t('forum.posting')
:images.busy
?t('images.uploadingImages')
:html`<${Fragment}><${Icon} name=${submitIcon} size=${14} /> ${label}<//>`}
          </button>
        </div>
      </div>
    </form>
  `;
}










export function ReportDialog({target,onClose,onSubmit}){
const[category,setCategory]=useState('spam');
const[reason,setReason]=useState('');
const[busy,setBusy]=useState(false);
if(!target)return null;
const title=target.handle
?t('forum.reportMember')
:(target.threadId&&!target.postId?t('forum.reportThread'):t('forum.reportPost'));
async function submit(){
setBusy(true);
try{await onSubmit(category,reason);}finally{setBusy(false);}
}
return html`
    <${Modal}
      title=${title}
      onClose=${onClose}
      footer=${html`
        <button type="button" class="mcsh-btn mcsh-btn-ghost" onClick=${onClose}>${t('forum.cancel')}</button>
        <button type="button" class="mcsh-btn mcsh-btn-accent" disabled=${busy} onClick=${submit}>${busy?t('forum.sending'):t('forum.sendReport')}</button>
      `}
    >
      <p class="mcsh-forum-dialog-lede">${t('forum.reportLede')}</p>
      <${EditorField} label=${t('forum.whyAreYouReportingIt')}>
        <${Select} value=${category} options=${REPORT_CATEGORIES.map((c)=>({value:c.value,label:t(c.labelKey)}))} onChange=${setCategory} />
      <//>
      <${EditorField} label=${t('forum.anythingElseWeShouldKnow')}>
        <textarea class="mcsh-textarea" rows="3" maxLength="500" value=${reason}
          placeholder=${t('forum.reportReasonPlaceholder')}
          onInput=${(e)=>setReason(e.currentTarget.value)}></textarea>
        <${EditorCounter} used=${reason.length} max=${500} />
      <//>
    <//>
  `;
}


export function quoteMarkdown(post){
const body=String(post?.body_markdown||'').trim();
const who=post?.author?.handle||'';
const attr=who?`="${who}"`:'';
return`[quote${attr} post_id="${post.id}"]\n${body}\n[/quote]\n\n`;
}
