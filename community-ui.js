







import{h,Fragment}from'../vendor/preact.mjs';
import{useEffect,useState}from'../vendor/hooks.mjs';
import htm from'../vendor/htm.mjs';
import{go}from'../lib/nav.js';
import{navigate,prefetchRoute}from'../router.js';
import{fmtAge,fmtWhen,formatNumber,toDate}from'../lib/format.js';
import{isLoggedIn}from'../auth.js';
import{showToast}from'./toast.js';
import{
brandName,
communityPathPrefix,
communityServersEnabled,
isCommunityBrandingPending,
}from'../lib/community-api.js';
import{useBranding}from'../lib/branding.js';
import{
warm as warmCommunityStore,
warmPages as warmCommunityPages,
}from'../lib/community-store.js';
import{
forumEnabled,
forumIndexHref,
memberDirectoryEnabled,
membersBase,
}from'../lib/community-forum-api.js';
import{guidesBase,guidesEnabled}from'../lib/community-guides-api.js';
import{Icon,hasIcon}from'../lib/icons.js';
import{mediaImg,sizedLinkedFace}from'../lib/media.js';
import{useT}from'../lib/i18n.js';
import{Motd,hasMotdText}from'../lib/motd.js';
import{SkeletonRows}from'./skeleton.js';

const html=htm.bind(h);


const t=useT('community');


const IDLE_WARM_TIMEOUT_MS=2500;

const IDLE_WARM_FALLBACK_MS=300;


export function Breadcrumb({trail=[]}){
if(trail.length<2)return null;
const last=trail.length-1;
return html`
    <nav class="mcsh-crumbs" aria-label=${t('ui.breadcrumb')}>
      <ol>
        ${trail.map((item,i)=>html`
          <li key=${item.label}>
            ${i===last||!item.href
?html`<span aria-current="page">${item.label}</span>`
:html`<a href=${item.href} onClick=${go(item.href)}>${item.label}</a>`}
          </li>
        `)}
      </ol>
    </nav>
  `;
}





export function ProductHead({trail=[],title,lede,quiet=false,ownHeading=false}){


const inner=html`
    <${Fragment}>
      <${Breadcrumb} trail=${trail} />
      ${ownHeading?null:html`<h1 class="mcsh-product-title">${title}</h1>`}
      ${lede&&html`<p class="mcsh-product-lede">${lede}</p>`}
    <//>
  `;
if(quiet)return html`<div class="mcsh-sr-only">${inner}</div>`;
return html`
    <section class="mcsh-product-head">
      <div class="mcsh-product-head-inner">${inner}</div>
    </section>
  `;
}

export function SectionHead({title,lede}){
return html`
    <div class="mcsh-pg-head">
      <h2>${title}</h2>
      ${lede&&html`<p>${lede}</p>`}
    </div>
  `;
}

export function SectionTitle({children,actions}){
return html`
    <div class="mcsh-section-title">
      <h2>${children}</h2>
      ${actions&&html`<div class="mcsh-section-actions">${actions}</div>`}
    </div>
  `;
}

export function CopyRow({label,value,mono=true}){
const[copied,setCopied]=useState(false);
if(value==null||value===''){
return html`
      <div class="mcsh-copy-row">
        ${label&&html`<span class="mcsh-copy-label">${label}</span>`}
        <span class="mcsh-muted">—</span>
      </div>
    `;
}
async function copy(){
try{
await navigator.clipboard.writeText(String(value));
setCopied(true);
setTimeout(()=>setCopied(false),1200);
}catch{}
}
return html`
    <div class="mcsh-copy-row">
      ${label&&html`<span class="mcsh-copy-label">${label}</span>`}
      <code class=${mono?'mcsh-copy-value':'mcsh-copy-value mcsh-copy-value--plain'}>${value}</code>
      <button type="button" class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm" onClick=${copy}>
        ${copied?t('ui.copied'):t('ui.copy')}
      </button>
    </div>
  `;
}






export const SERVER_CATEGORY_ICONS={
pvp:'zap',
smp:'users',
skyblock:'cloud',
creative:'palette',
factions:'shield',
prison:'lock',
gens:'settings',
farming:'leaf',
lifesteal:'heart',
roleplay:'users',
rpg:'book-open',
modded:'layers',
parkour:'activity',
box:'package',
oneblock:'square',
bedrock:'grid',
mining:'pickaxe',
tycoon:'wallet',
hardcore:'alert-triangle',
escape:'door-open',
bedwars:'bed',
java:'coffee',
india:'flag',
anarchy:'ban',
skymining:'cloud',
'box pvp':'package',
'kit pvp':'archive',
'tower defense':'shield',
'random kits':'grid',
earth:'globe',
survival:'leaf',
economy:'coins',
vanilla:'check-circle',
'mini games':'gamepad-2',
op:'sparkles',
simulator:'gamepad-2',
clicker:'plus',
towny:'home',
mcmmo:'gauge',
pve:'shield',
dungeon:'map',
factory:'cpu',
hub:'compass',
hangout:'coffee',
minigames:'gamepad-2',
other:'globe',
};


export const GUIDE_CATEGORY_ICONS={
'getting started':'rocket',
gameplay:'gamepad-2',
mods:'layers',
performance:'gauge',
networking:'network',
billing:'credit-card',
other:'book-open',
};








export const FORUM_BOARD_ICONS={
announcements:'megaphone',
questions:'help-circle',
help:'life-buoy',
tutorials:'book-open',
guides:'book-open',
showcase:'image',
'server-showcase':'image',
suggestions:'lightbulb',
development:'code',
advertising:'rocket',
marketplace:'shopping-bag',
modded:'layers',
'off-topic':'message-circle',

'graphics-media':'palette',
building:'building',
'staff-management':'users',
'other-services':'wrench',
'established-servers':'server',
'server-setups':'sliders',
'discord-bots':'cpu',
domains:'globe',
};


export const FALLBACK_CATEGORY_ICON={servers:'globe',guides:'book-open',forum:'message-circle'};


const CATEGORY_ICON_SIZE=20;








export function categoryIconName(kind,name){
const map=kind==='guides'?GUIDE_CATEGORY_ICONS:SERVER_CATEGORY_ICONS;
const key=String(name||'').trim().toLowerCase();
return map[key]||FALLBACK_CATEGORY_ICON[kind==='guides'?'guides':'servers'];
}


export function categoryIcon(kind,name,size=CATEGORY_ICON_SIZE){
return html`<${Icon} name=${categoryIconName(kind,name)} size=${size} />`;
}









export function boardIconName(board){
const configured=String(board?.icon||'').trim();
if(hasIcon(configured))return configured;
const slug=String(board?.slug||'').trim().toLowerCase();
return FORUM_BOARD_ICONS[slug]||FALLBACK_CATEGORY_ICON.forum;
}


export function boardIcon(board,size=CATEGORY_ICON_SIZE){
return html`<${Icon} name=${boardIconName(board)} size=${size} />`;
}











export function CommunitySubnav({branding,active,isMod=false,children}){
const prefix=communityPathPrefix(branding);
const base=guidesBase(branding);
const forum=forumIndexHref(branding);
const members=membersBase(branding);




const brandingPending=isCommunityBrandingPending(branding);
const serversOn=brandingPending||communityServersEnabled(branding);
const guidesOn=brandingPending||guidesEnabled(branding);
const forumOn=brandingPending||forumEnabled(branding);
const membersOn=brandingPending||(forumEnabled(branding)&&memberDirectoryEnabled(branding));
const authed=isLoggedIn();
const canWrite=!brandingPending&&branding?.community_knowledgebase?.allow_customer_contrib!==false;
const activeTab=({mine:'guides',new:'guides'})[active]||active;








useEffect(()=>{
let cancelled=false;
let idle=null;
let timer=null;
const later=()=>{
if(cancelled)return;
warmCommunityPages();
prefetchRoute(prefix);
if(serversOn)prefetchRoute(`${prefix}/servers`);
if(forumOn)prefetchRoute(forum);
if(membersOn)prefetchRoute(members);
if(guidesOn){
prefetchRoute(base);
if(authed){
prefetchRoute(`${base}/mine`);
if(canWrite)prefetchRoute(`${base}/new`);
if(isMod)prefetchRoute(`${base}/moderation`);
}
}
};
warmCommunityStore()
.catch(()=>{})
.then(()=>{
if(cancelled)return;
if(typeof requestIdleCallback==='function'){
idle=requestIdleCallback(later,{timeout:IDLE_WARM_TIMEOUT_MS});
}else{
timer=setTimeout(later,IDLE_WARM_FALLBACK_MS);
}
});
return()=>{
cancelled=true;
if(idle!=null&&typeof cancelIdleCallback==='function')cancelIdleCallback(idle);
if(timer!=null)clearTimeout(timer);
};
},[prefix,base,forum,members,serversOn,guidesOn,forumOn,membersOn,authed,canWrite,isMod]);

const tab=(href,label,key)=>{
const isActive=key===activeTab;
return html`
      <a
        class=${`mcsh-forum-tab${isActive?' is-active':''}`}
        href=${href}
        aria-current=${isActive?'page':undefined}
        key=${key}
        onPointerEnter=${()=>prefetchRoute(href)}
        onFocus=${()=>prefetchRoute(href)}
        onClick=${(e)=>{
if(isActive){
e.preventDefault();
e.stopPropagation();
return;
}
go(href)(e);
}}
      >${label}</a>
    `;
};

return html`
    <nav class="mcsh-forum-subnav" aria-label=${t('ui.communitySections')}>
      <div class="mcsh-forum-tabs">
        ${tab(prefix,t('ui.home'),'index')}
        ${guidesOn?tab(base,t('ui.guides'),'guides'):null}
        ${serversOn?tab(`${prefix}/servers`,t('ui.servers'),'servers'):null}
        ${forumOn?tab(forum,t('ui.forum'),'forum'):null}
        ${membersOn?tab(members,t('ui.members'),'members'):null}
        ${guidesOn&&isMod?tab(`${base}/moderation`,t('ui.moderation'),'moderation'):null}
      </div>
      ${children||null}
    </nav>
  `;
}







export function CommunityPageFrame({
branding,
active,
isMod=false,
trail,
title,
lede,
pageClass='',
subnavAside=null,
ownHeading=false,
showTrail=false,
children,
}){
const classes=['mcsh-page','mcsh-community-page',pageClass].filter(Boolean).join(' ');



const visibleTrail=showTrail&&Array.isArray(trail)&&trail.length>=2
?html`<div class="mcsh-forum-trail" aria-hidden="true"><${Breadcrumb} trail=${trail} /></div>`
:null;
return html`
    <div class=${classes}>
      <${ProductHead} quiet trail=${trail} title=${title} lede=${lede} ownHeading=${ownHeading} />
      <section class="mcsh-section mcsh-community-top">
        <div class="mcsh-community-shell">
          <${CommunitySubnav} branding=${branding} active=${active} isMod=${isMod}>
            ${subnavAside}
          <//>
          ${visibleTrail}
          ${children}
        </div>
      </section>
    </div>
  `;
}












export function readUrlFilters(defaults,allowed={},search=null){
const params=new URLSearchParams(
search==null?window.location.search:search,
);
const out={};
for(const[key,fallback]of Object.entries(defaults)){
const raw=(params.get(key)||'').trim();
const valid=!allowed[key]||allowed[key].includes(raw);
out[key]=raw&&valid?raw:fallback;
}
return out;
}

export function urlFiltersToSearch(defaults,values){
const params=new URLSearchParams();
for(const[key,fallback]of Object.entries(defaults)){
const value=values[key];
if(value&&value!==fallback)params.set(key,value);
}
const qs=params.toString();
return qs?`?${qs}`:'';
}


export function useUrlFilters(defaults,allowed={}){
const[values,setValues]=useState(()=>readUrlFilters(defaults,allowed));



useEffect(()=>{
const onPop=()=>setValues(readUrlFilters(defaults,allowed));
window.addEventListener('popstate',onPop);
return()=>window.removeEventListener('popstate',onPop);
},[]);

function apply(patch,{replace=false,scrollTo}={}){
const next={...values,...patch};
setValues(next);
navigate(
`${window.location.pathname}${urlFiltersToSearch(defaults,next)}`,
replace,
);



if(scrollTo){
requestAnimationFrame(()=>{
document.getElementById(scrollTo)?.scrollIntoView({
behavior:'smooth',
block:'start',
});
});
}
}

return[values,apply];
}

const NEW_FOR_DAYS=7;



export function isRecent(iso){
const d=toDate(iso);
if(!d)return false;
return Date.now()-d.getTime()<NEW_FOR_DAYS*24*60*60*1000;
}

export function ratingLabel(server){
if(server.average_rating==null)return'—';
const average=Number(server.average_rating);
return Number.isFinite(average)?average.toFixed(1):'—';
}

const CARD_TAGS=3;










export const SERVER_ICON_FALLBACK='/assets/images/icon.png';


export function serverIconSrc(server){
return server?.icon||SERVER_ICON_FALLBACK;
}





export function serverIconClass(server,base=''){
return[base,server?.icon?'':'is-brand'].filter(Boolean).join(' ');
}





export function onServerIconError(e){
const img=e?.target;
if(!img||img.dataset.fallback)return;
img.dataset.fallback='1';
img.classList.add('is-brand');
img.src=SERVER_ICON_FALLBACK;
}


export function isBedrockListing(server){
return/^bedrock$/i.test(String(server?.category||'').trim());
}















export function displayMotd(server,branding){
if(hasMotdText(server?.online_motd))return server.online_motd;
if(hasMotdText(server?.live_motd))return server.live_motd;
if(isBedrockListing(server))return t('ui.defaultMotd',{brand:brandName(branding)});
return'';
}


















export function ServerCard({server,prefix,rank,onTagClick}){
const branding=useBranding();
const href=`${prefix}/servers/${server.slug}`;
const online=server.show_player_count&&server.players_online!=null;
const tags=server.tags||[];
const edition=/^(java|bedrock)$/i.test(String(server.category||'').trim())
?server.category
:'';
const motd=displayMotd(server,branding);
const blurb=server.tagline||server.description;

function tagHref(name){
return`${prefix}/servers?tag=${encodeURIComponent(name)}`;
}

function handleTag(e,name){
if(!onTagClick)return;
e.preventDefault();
onTagClick(name);
}

async function copyAddress(){
try{
await navigator.clipboard.writeText(server.join_address);
showToast(t('hub.joinAddressCopied'));
}catch{
showToast(t('ui.couldNotCopy'),'error');
}
}

return html`
    <article class="mcsh-slist-card">
      <div class="mcsh-slist-head">
        <span class="mcsh-slist-icon" aria-hidden="true">
          <img
            class=${serverIconClass(server)}
            src=${serverIconSrc(server)}
            alt=""
            aria-hidden="true"
            loading="lazy"
            width="40"
            height="40"
            onError=${onServerIconError}
          />
        </span>
        <span class="mcsh-slist-ident">
          ${rank?html`<span class="mcsh-slist-rank">#${rank}</span>`:null}
          <span class="mcsh-slist-title">
            <a class="mcsh-slist-name" href=${href} onClick=${go(href)}>${server.display_name}</a>
            ${isRecent(server.created_at)&&html`<span class="mcsh-forum-new">${t('ui.new')}</span>`}
          </span>
        </span>
        ${online&&html`
          <span class="mcsh-slist-players" title=${t('ui.playersOnlineNow')}>
            <b>${formatNumber(server.players_online)}</b> ${t('ui.online')}
          </span>
        `}
      </div>

      <p class=${`mcsh-slist-motd ${motd?'is-live':''}`}>
        ${motd
?html`<${Motd} text=${motd} />`
:(blurb||t('ui.noDescriptionYet'))}
      </p>

      <div class="mcsh-slist-chips">
        ${edition&&html`
          <span class=${`mcsh-slist-chip is-edition is-${String(edition).toLowerCase()}`}>${edition}</span>
        `}
        ${server.boosted===true&&html`
          <span class="mcsh-slist-chip is-category">${t('ui.boosted',{defaultValue:'Boosted'})}</span>
        `}
        ${server.average_rating!=null&&html`
          <span class="mcsh-slist-chip" title=${t('ui.ratingsCount',{count:server.total_ratings||0})}>
            ★ ${ratingLabel(server)}
          </span>
        `}
        ${tags.slice(0,CARD_TAGS).map((tag)=>html`
          <a
            class="mcsh-slist-chip is-tag"
            key=${tag}
            href=${tagHref(tag)}
            onClick=${(e)=>handleTag(e,tag)}
          >${tag}</a>
        `)}
        ${tags.length>CARD_TAGS&&html`
          <span class="mcsh-slist-more">+${tags.length-CARD_TAGS}</span>
        `}
      </div>

      ${server.join_address
?html`
          <button type="button" class="mcsh-slist-copy" onClick=${copyAddress}>
            <code translate="no">${server.join_address}</code>
            <span class="mcsh-slist-copy-label">${t('ui.copy')}</span>
          </button>
        `
:null}
    </article>
  `;
}


export function EditorField({label,hint,error,children}){
return html`
    <label class=${`mcsh-editor-field ${error?'is-invalid':''}`}>
      <span class="mcsh-label">${label}</span>
      ${children}
      ${error
?html`<span class="mcsh-editor-error" role="alert">${error}</span>`
:hint&&html`<span class="mcsh-field-hint">${hint}</span>`}
    </label>
  `;
}

export function EditorCounter({used,max}){
const over=used>max;
return html`
    <span class=${`mcsh-editor-count ${over?'is-over':''}`}>
      ${formatNumber(used)} / ${formatNumber(max)}
    </span>
  `;
}

function initials(name){
return String(name||'?').trim().slice(0,1).toUpperCase()||'?';
}


export function ForumRow({href,icon,iconImg,title,description,stats,last,isNew}){
return html`
    <a class="mcsh-forum-row" href=${href} onClick=${go(href)}>
      <span class="mcsh-forum-icon" aria-hidden="true">
        ${iconImg
?html`<img src=${iconImg} alt="" aria-hidden="true" loading="lazy" width="40" height="40" />`
:icon}
      </span>
      <span class="mcsh-forum-main-cell">
        <span class="mcsh-forum-title">
          ${title}
          ${isNew&&html`<span class="mcsh-forum-new">${t('ui.new')}</span>`}
        </span>
        ${description&&html`<p class="mcsh-forum-desc">${description}</p>`}
      </span>
      <span class="mcsh-forum-stats">
        ${(stats||[]).map((s)=>html`
          <span class="mcsh-forum-stat" key=${s.label}>
            <strong>${s.value}</strong> ${s.label}
          </span>
        `)}
      </span>
      ${last?html`
        <span class="mcsh-forum-last">
          ${(last.avatar||last.author)&&html`
            <span class="mcsh-forum-last-avatar" aria-hidden="true">
              ${last.avatar
?html`<img ...${mediaImg(sizedLinkedFace(last.avatar,128),{sizes:'40px',width:40,height:40})} alt="" aria-hidden="true" loading="lazy" />`
:html`<span>${initials(last.author)}</span>`}
            </span>
          `}
          <span class="mcsh-forum-last-body">
            <span class="mcsh-forum-last-title">${last.title}</span>
            <span class="mcsh-forum-last-meta" title=${fmtWhen(last.at)}>
              ${last.author?`${last.author} · `:''}${fmtAge(last.at)}
            </span>
          </span>
        </span>
      `:html`<span class="mcsh-forum-last-empty">${t('ui.noActivityYet')}</span>`}
    </a>
  `;
}






export function ForumBlock({title,lede,action,children,empty,pending=false}){



const filled=Array.isArray(children)?children.length>0:Boolean(children);
return html`
    <section class="mcsh-forum-block">
      <div class="mcsh-forum-block-head">
        <div>
          <h2>${title}</h2>
          ${lede&&html`<p>${lede}</p>`}
        </div>
        ${action}
      </div>
      ${filled?children:(pending
?html`<${SkeletonRows} rows=${3} height="3.2rem" panel=${false} />`
:html`<p class="mcsh-forum-empty">${empty}</p>`)}
    </section>
  `;
}


export function Widget({title,children}){
return html`
    <section class="mcsh-forum-widget">
      <h2 class="mcsh-forum-widget-head">${title}</h2>
      <div class="mcsh-forum-widget-body">${children}</div>
    </section>
  `;
}
