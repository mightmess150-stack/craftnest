







import{h}from'../vendor/preact.mjs';
import{useCallback,useEffect,useMemo,useRef,useState}from'../vendor/hooks.mjs';
import htm from'../vendor/htm.mjs';
import{
CommunityPageFrame,
EditorCounter,
EditorField,
SectionHead,
}from'../components/community-ui.js';
import{
Avatar as ForumAvatar,
avatarTone,
count,
ForumEmpty,
Pager,
ReplyList,
ReportDialog,
RoleBadge,
SortTabs,
ThreadList,
useKeptResource,
}from'../components/forum-ui.js';
import{
forumApi,
forumBase,
forumConfig,
forumEnabled,
membersApi,
membersBase,
profileHref,
roleLabel,
}from'../lib/community-forum-api.js';
import{brandName,isCommunityBrandingPending}from'../lib/community-api.js';
import{KEYS as communityKeys,read as readCommunity,write as writeCommunity}from'../lib/community-store.js';
import{useBranding}from'../lib/branding.js';
import{useResource}from'../lib/panel-resource.js';
import{isLoggedIn}from'../auth.js';
import{go}from'../lib/nav.js';
import{navigate}from'../router.js';
import{useT}from'../lib/i18n.js';
import{fmtAge,fmtWhen,parseDate,shortDate}from'../lib/format.js';
import{useConfirm}from'../components/ui.js';
import{formatApiError}from'../api.js';
import{setDocumentMeta,buildTitle}from'../lib/seo.js';
import{showToast}from'../components/toast.js';
import{share as trackShare}from'../lib/tag-items.js';
import{PageSkeleton,SkeletonRows}from'../components/skeleton.js';
import{Select}from'../components/select.js';
import{ImageToolButton,useImageInsert}from'../components/image-picker.js';
import{checkImageFile,mediaApi,mediaConfig,mediaErrorMessage}from'../lib/community-media-api.js';
import{mediaImg}from'../lib/media.js';
import{Icon}from'../lib/icons.js';

const html=htm.bind(h);


const t=useT('community');

const SORTS=[
{value:'posts',labelKey:'members.sortMostReplies'},
{value:'threads',labelKey:'members.sortMostThreads'},
{value:'solutions',labelKey:'members.sortMostAnswers'},
{value:'reactions',labelKey:'members.sortMostReactions'},
{value:'newest',labelKey:'members.sortNewest'},
{value:'active',labelKey:'members.sortRecentlyActive'},
];


function Avatar({profile,size=48}){
return html`<${ForumAvatar} author=${profile} size=${size} />`;
}





export function CommunityMembersPage(){
const branding=useBranding();
const[sort,setSort]=useState('posts');
const[staffOnly,setStaffOnly]=useState(false);
const[query,setQuery]=useState('');

const[asked,setAsked]=useState('');
const[page,setPage]=useState(1);
const search=asked.trim().length>=2?asked.trim():'';
const isDefault=sort==='posts'&&!staffOnly&&!search&&page===1;
const seeded=isDefault?readCommunity(communityKeys.members):null;


const read=useKeptResource(
`members:list:${sort}:${staffOnly}:${search}:${page}`,
()=>membersApi.list({
sort,
staff_only:staffOnly||undefined,
q:search||undefined,
page,
page_size:24,
}).then((res)=>{
if(isDefault)writeCommunity(communityKeys.members,res);
return res;
}),
);
const data=read.data||(seeded&&seeded.enabled!==false?seeded:null);
const error=data?'':read.error;

useEffect(()=>{
setDocumentMeta({
title:buildTitle(t('members.members'),t('members.community')),
description:t('members.directoryDescription',{brand:brandName(branding)}),
});
},[branding]);

useEffect(()=>{
const timer=setTimeout(()=>setAsked(query),query?300:0);
return()=>clearTimeout(timer);
},[query]);

const totalPages=data?Math.max(1,Math.ceil(data.total/data.page_size)):1;
const brandingPending=isCommunityBrandingPending(branding);

if(!brandingPending&&!forumEnabled(branding)){
return html`
      <${CommunityPageFrame} branding=${branding} active="members" title=${t('members.members')}>
        <${ForumEmpty} icon="users" title=${t('members.members')}>${t('members.theMemberDirectoryIsNot')}<//>
      <//>
    `;
}

return html`
    <${CommunityPageFrame}
      branding=${branding}
      active="members"
      title=${t('members.communityMembers')}
      lede=${t('members.directoryLede',{brand:brandName(branding)})}
      pageClass="mcsh-forum-members-page"
    >
      ${error?html`<div class="mcsh-alert mcsh-alert--error" role="alert">${error}</div>`:null}
      <div class="mcsh-forum-toolbar">
        <div class="mcsh-forum-toolbar-group">
          <${SortTabs} options=${SORTS} value=${sort} onChange=${(value)=>{setSort(value);setPage(1);}} label=${t('members.sortMembers')} />
          <button type="button" class=${`mcsh-forum-order mcsh-forum-order--pill${staffOnly?' is-active':''}`}
            aria-pressed=${staffOnly}
            onClick=${()=>{setStaffOnly(!staffOnly);setPage(1);}}>
            <${Icon} name="shield" size=${13} /> ${t('members.staff')}
          </button>
        </div>
        <div class="mcsh-forum-toolbar-right">
          ${data?html`<span class="mcsh-forum-toolbar-note">${count('members.memberCount',data.total)}</span>`:null}
          <input class="mcsh-input mcsh-forum-search-input" type="search" maxlength="48" value=${query}
            aria-label=${t('members.findAMember')}
            placeholder=${t('members.findAMember')} onInput=${(e)=>{setQuery(e.currentTarget.value);setPage(1);}} />
        </div>
      </div>

      ${!data&&!error?html`<${SkeletonRows} rows=${6} height="5.6rem" panel=${false} />`:null}
      ${data&&data.items.length===0?html`
        <${ForumEmpty} icon="users" title=${t('members.nobodyMatchesThatYet')}>${t('members.nobodyMatchesBody')}<//>
      `:null}
      ${data?.items?.length?html`
        <div class=${`mcsh-forum-member-grid${read.stale?' is-loading':''}`}>
          ${data.items.map((member)=>{
const href=profileHref(branding,member.handle);
return html`
              <a key=${member.handle} class="mcsh-forum-member-card" href=${href} onClick=${go(href)}>
                <${Avatar} profile=${member} size=${52} />
                <div class="mcsh-forum-member-body">
                  <div class="mcsh-forum-member-name">
                    <strong>${member.handle}</strong>
                    <${RoleBadge} role=${member.role} />
                  </div>
                  ${member.biography?html`<p>${member.biography}</p>`:null}
                  <div class="mcsh-forum-member-stats">
                    <span><strong>${member.stats.threads}</strong> ${t('members.statThreads')}</span>
                    <span><strong>${member.stats.posts}</strong> ${t('members.statReplies')}</span>
                    <span><strong>${member.stats.solutions}</strong> ${t('members.statAnswers')}</span>
                  </div>
                  ${member.last_active_at?html`
                    <span class="mcsh-forum-member-active" title=${fmtWhen(member.last_active_at)}>
                      ${t('members.activeAgo',{when:fmtAge(member.last_active_at)})}
                    </span>
                  `:null}
                </div>
              </a>
            `;
})}
        </div>
      `:null}
      <${Pager} page=${page} totalPages=${totalPages} onPage=${setPage} />
    <//>
  `;
}






const ACTIVITY_TABS=[
{value:'threads',labelKey:'members.tabThreads',seed:'recent_threads',icon:'message-square'},
{value:'replies',labelKey:'members.tabReplies',seed:'recent_replies',icon:'corner-up-left'},
{value:'answers',labelKey:'members.tabAnswers',seed:'solutions',icon:'check-circle'},
];
const ACTIVITY_PAGE=10;
const WALL_PAGE=20;
const DAY_MS=86_400_000;

function daysSince(value){
const then=parseDate(value);
if(!then)return 0;
return Math.max(0,Math.floor((Date.now()-then.getTime())/DAY_MS));
}


function hostOf(url){
try{
return new URL(url).hostname.replace(/^www\./,'');
}catch{
return String(url||'');
}
}







export function highlightsFor(profile){
const stats=profile?.stats||{};
const out=[];
if(profile?.is_staff)out.push({key:'staff',icon:'shield-check',label:t('members.highlightStaff')});
if((stats.solutions||0)>=10)out.push({key:'top-answerer',icon:'check-circle',label:t('members.highlightTopAnswerer')});
else if((stats.solutions||0)>=1)out.push({key:'problem-solver',icon:'check-circle',label:t('members.highlightProblemSolver')});
if((stats.threads||0)>=5)out.push({key:'starter',icon:'message-square',label:t('members.highlightConversationStarter')});
if((stats.reactions_received||0)>=25)out.push({key:'well-received',icon:'heart',label:t('members.highlightWellReceived')});
const days=daysSince(profile?.joined_at);
const years=Math.floor(days/365);
if(years>=1)out.push({key:'tenure',icon:'calendar',label:count('members.highlightYears',years)});
else if(profile?.joined_at&&days<=30)out.push({key:'new',icon:'sparkles',label:t('members.highlightNewHere')});
return out;
}

function WallComposer({placeholder,onSubmit,maxChars=2000,compact=false}){
const[value,setValue]=useState('');
const[busy,setBusy]=useState(false);
const textarea=useRef(null);
const images=useImageInsert({textarea,purpose:'forum_image',update:setValue});
async function submit(e){
e?.preventDefault?.();
if(busy||images.busy||!value.trim())return;
setBusy(true);
try{await onSubmit(value);setValue('');}finally{setBusy(false);}
}
return html`
    <form class=${`mcsh-forum-composer mcsh-forum-wall-composer${compact?' is-compact':''}`} onSubmit=${submit}>
      <textarea dir="auto" ref=${textarea} class=${`mcsh-textarea${images.over?' is-drop-over':''}`}
        rows=${compact?2:3} maxLength=${maxChars} placeholder=${placeholder}
        value=${value} onInput=${(e)=>setValue(e.currentTarget.value)}
        onKeyDown=${(e)=>{if((e.ctrlKey||e.metaKey)&&e.key==='Enter')submit(e);}}
        ...${images.bind}></textarea>
      <div class="mcsh-forum-composer-foot">
        <div class="mcsh-forum-composer-hints">
          ${images.enabled?html`<span class="mcsh-image-tools"><${ImageToolButton} onOpen=${images.open} /></span>`:null}
          <span class="mcsh-forum-composer-hint">${t('members.wallComposerHint')}</span>
          <${EditorCounter} used=${value.length} max=${maxChars} />
        </div>
        <button type="submit" class="mcsh-btn mcsh-btn-accent mcsh-btn--sm" disabled=${busy||images.busy||!value.trim()}>
          ${busy?t('members.posting'):images.busy?t('images.uploadingImages'):t('members.post')}
        </button>
      </div>
      ${images.dialog}
    </form>
  `;
}





function ActivityPanel({branding,handle,kind,seed,total,isSelf}){
const[page,setPage]=useState(1);
const[pages,setPages]=useState(()=>{
const items=Array.isArray(seed)?seed:[];
return items.length>=Math.min(total,ACTIVITY_PAGE)?{1:items}:{};
});
const[error,setError]=useState('');
const items=pages[page];

useEffect(()=>{
if(items)return undefined;
let alive=true;
membersApi.activity(handle,{kind,page,page_size:ACTIVITY_PAGE})
.then((res)=>{if(alive){setPages((prev)=>({...prev,[page]:res.items||[]}));setError('');}})
.catch((err)=>{if(alive)setError(formatApiError(err));});
return()=>{alive=false;};
},[handle,kind,page,items]);

const totalPages=Math.max(1,Math.ceil((total||0)/ACTIVITY_PAGE));
if(error)return html`<div class="mcsh-alert mcsh-alert--error" role="alert">${error}</div>`;
if(!items)return html`<${SkeletonRows} rows=${3} />`;
if(items.length===0){
const forum=forumBase(branding);
const empty={
threads:isSelf?t('members.youHaveNoThreadsYet'):t('members.noThreadsYet',{handle}),
replies:isSelf?t('members.youHaveNoRepliesYet'):t('members.noRepliesYet',{handle}),
answers:isSelf?t('members.youHaveNoAnswersYet'):t('members.noAnswersYet',{handle}),
}[kind];
return html`
      <div class="mcsh-forum-activity-empty">
        <p>${empty}</p>
        ${isSelf?html`
          <a class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm" href=${kind==='threads'?`${forum}/new`:forum}
            onClick=${go(kind==='threads'?`${forum}/new`:forum)}>
            ${kind==='threads'?t('members.startAThread'):t('members.browseTheForum')}
          </a>
        `:null}
      </div>
    `;
}
return html`
    ${kind==='threads'
?html`<${ThreadList} branding=${branding} threads=${items} showBoard />`
:html`<${ReplyList} branding=${branding} replies=${items} />`}
    <${Pager} page=${page} totalPages=${totalPages} onPage=${setPage} />
  `;
}

function ProfileWall({profile,viewer,handle,settingsHref,confirmDialog}){
const[openComments,setOpenComments]=useState({});
const[more,setMore]=useState(false);

const first=useKeptResource(
profile.wall_enabled?`members:wall:${String(handle).toLowerCase()}`:'members:wall:off',
()=>(profile.wall_enabled
?membersApi.wall(handle,{page:1,page_size:WALL_PAGE})
:Promise.resolve(null)),
{scope:String(handle).toLowerCase()},
);
const[tail,setTail]=useState({items:[],page:1});
const firstWall=first.data||(first.error?{items:[],total:0,page:1,page_size:WALL_PAGE}:null);
const wall=firstWall&&tail.items.length
?{...firstWall,items:[...firstWall.items,...tail.items],page:tail.page}
:firstWall;
const reloadFirst=useRef(first.reload);
reloadFirst.current=first.reload;

const loadWall=useCallback(async(page=1,append=false)=>{
if(append){
try{
const res=await membersApi.wall(handle,{page,page_size:WALL_PAGE});
setTail((prev)=>({items:[...prev.items,...(res.items||[])],page}));
}catch{}
return;
}
setTail({items:[],page:1});
await reloadFirst.current();
},[handle]);

async function postToWall(body){
try{
await membersApi.postToWall(profile.handle,body);
await loadWall();
}catch(err){showToast(formatApiError(err),'error');}
}

async function comment(wallPostId,body){
try{
await membersApi.commentOnWallPost(wallPostId,body);
await loadWall();
}catch(err){showToast(formatApiError(err),'error');}
}

async function removeWallPost(id){
const ok=await confirmDialog({
title:t('members.delete'),
body:html`<p>${t('members.deleteThisPost')}</p>`,
confirmLabel:t('members.delete'),
danger:true,
});
if(!ok)return;
try{await membersApi.deleteWallPost(id);await loadWall();}
catch(err){showToast(formatApiError(err),'error');}
}

async function removeComment(id){
try{await membersApi.deleteWallComment(id);await loadWall();}
catch(err){showToast(formatApiError(err),'error');}
}

async function showMore(){
setMore(true);
try{await loadWall((wall?.page||1)+1,true);}finally{setMore(false);}
}

if(!profile.wall_enabled){
if(profile.is_suspended||!viewer.is_self)return null;
return html`
      <section class="mcsh-forum-wall">
        <${SectionHead} title=${t('members.profileWall')} />
        <p class="mcsh-forum-wall-note">
          <${Icon} name="info" size=${14} />
          <span>${t('members.yourWallIsOff')} <a href=${settingsHref} onClick=${go(settingsHref)}>${t('members.profileSettings')}</a></span>
        </p>
      </section>
    `;
}

const items=wall?.items||[];
const total=wall?.total??items.length;
const loginHref=`/login?next=${encodeURIComponent(profile.url||window.location.pathname)}`;
return html`
    <section class="mcsh-forum-wall">
      <div class="mcsh-pg-head mcsh-forum-wall-head">
        <h2>${t('members.profileWall')}</h2>
        ${wall?html`<span class="mcsh-forum-wall-count">${count('members.wallPostCount',total)}</span>`:null}
      </div>
      ${viewer.can_post_on_wall?html`
        <${WallComposer}
          placeholder=${viewer.is_self?t('members.postSomethingOnYourOwn'):t('members.writeTo',{handle:profile.handle})}
          onSubmit=${postToWall}
        />
      `:(!viewer.authenticated?html`
        <p class="mcsh-forum-wall-note">
          <${Icon} name="log-in" size=${14} />
          <span>${t('members.signInToWriteOnWall',{handle:profile.handle})} <a href=${loginHref} onClick=${go(loginHref)}>${t('members.signIn')}</a></span>
        </p>
      `:null)}
      ${!wall?html`<${SkeletonRows} rows=${2} />`:null}
      ${wall&&items.length===0?html`<p class="mcsh-muted mcsh-forum-wall-empty">${t('members.noWallPostsYet')}</p>`:null}
      ${items.length?html`
        <div class="mcsh-forum-wall-list">
          ${items.map((post)=>html`
            <article key=${post.id} class="mcsh-forum-wall-post">
              <header>
                <${Avatar} profile=${{handle:post.author?.handle,avatar:post.author?.avatar}} size=${32} />
                <div class="mcsh-forum-wall-byline">
                  ${post.author?.url
?html`<a href=${post.author.url} onClick=${go(post.author.url)}>${post.author.handle}</a>`
:html`<span>${post.author?.handle||t('members.member')}</span>`}
                  <${RoleBadge} role=${post.author?.role} />
                  <time class="mcsh-muted" dateTime=${post.created_at} title=${fmtWhen(post.created_at)}>${fmtAge(post.created_at)}</time>
                </div>
                ${post.can_delete?html`
                  <button type="button" class="mcsh-forum-link mcsh-forum-link--danger"
                    onClick=${()=>removeWallPost(post.id)}>${t('members.delete')}</button>
                `:null}
              </header>
              <div class="mcsh-forum-post-body" dir="auto" dangerouslySetInnerHTML=${{__html:post.body_html}}></div>
              <button type="button" class="mcsh-forum-link" aria-expanded=${Boolean(openComments[post.id])}
                onClick=${()=>setOpenComments({...openComments,[post.id]:!openComments[post.id]})}>
                <${Icon} name="message-circle" size=${13} /> ${count('members.commentCount',post.comment_count)}
              </button>
              ${openComments[post.id]?html`
                <div class="mcsh-forum-wall-comments">
                  ${(post.comments||[]).map((entry)=>html`
                    <div key=${entry.id} class="mcsh-forum-wall-comment">
                      <${Avatar} profile=${{handle:entry.author?.handle,avatar:entry.author?.avatar}} size=${24} />
                      <div class="mcsh-forum-wall-comment-body">
                        <div class="mcsh-forum-wall-byline">
                          ${entry.author?.url
?html`<a href=${entry.author.url} onClick=${go(entry.author.url)}>${entry.author.handle}</a>`
:html`<span>${entry.author?.handle||t('members.member')}</span>`}
                          <${RoleBadge} role=${entry.author?.role} />
                          <time class="mcsh-muted" dateTime=${entry.created_at} title=${fmtWhen(entry.created_at)}>${fmtAge(entry.created_at)}</time>
                          ${entry.can_delete?html`
                            <button type="button" class="mcsh-forum-link mcsh-forum-link--danger"
                              onClick=${()=>removeComment(entry.id)}>${t('members.delete')}</button>
                          `:null}
                        </div>
                        <div class="mcsh-forum-post-body" dir="auto" dangerouslySetInnerHTML=${{__html:entry.body_html}}></div>
                      </div>
                    </div>
                  `)}
                  ${isLoggedIn()&&viewer.can_post_on_wall?html`
                    <${WallComposer} compact maxChars=${1000} placeholder=${t('members.reply')}
                      onSubmit=${(body)=>comment(post.id,body)} />
                  `:null}
                </div>
              `:null}
            </article>
          `)}
        </div>
        ${items.length<total?html`
          <div class="mcsh-forum-wall-more">
            <button type="button" class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm" disabled=${more} onClick=${showMore}>
              ${more?t('members.loading'):t('members.showMore')}
            </button>
          </div>
        `:null}
      `:null}
    </section>
  `;
}






export function MemberLegacyRedirect({handle}){
const branding=useBranding();
const target=profileHref(branding,handle);
useEffect(()=>{
navigate(`${target}${window.location.search||''}`,{replace:true});
},[target]);
return html`<${PageSkeleton} shape="article" />`;
}

export function CommunityMemberProfilePage({handle}){
const branding=useBranding();
const base=membersBase(branding);

const read=useKeptResource(
`members:profile:${String(handle).toLowerCase()}`,
()=>membersApi.profile(handle),
{scope:String(handle).toLowerCase()},
);
const data=read.data;
const error=data?'':read.error;
const[reporting,setReporting]=useState(null);
const[tab,setTab]=useState(null);
const moderationRef=useRef(null);
const reloadRef=useRef(read.reload);
reloadRef.current=read.reload;
const load=useCallback(()=>reloadRef.current(),[]);
const{confirm:confirmDialog,modal:confirmModal}=useConfirm();

useEffect(()=>{
if(!data?.profile)return;
const stats=data.profile.stats||{};
setDocumentMeta({
title:buildTitle(data.profile.handle,t('members.members')),
description:data.profile.biography
||t('members.profileDescription',{
handle:data.profile.handle,
brand:brandName(branding),
threads:stats.threads,
posts:stats.posts,
solutions:stats.solutions,
}),
});
},[data,branding]);



useEffect(()=>{
const url=data?.profile?.url;
if(!url||typeof window==='undefined')return;
const here=window.location.pathname;
if(here!==url&&here.toLowerCase()===url.toLowerCase()){
window.history.replaceState(window.history.state,'',`${url}${window.location.search}${window.location.hash}`);
}
},[data]);

const totals=useMemo(()=>{
const stats=data?.profile?.stats||{};
const given=data?.activity_totals||{};
return{
threads:given.threads??stats.threads??0,
replies:given.replies??stats.posts??0,
answers:given.answers??stats.solutions??0,
};
},[data]);



const activeTab=tab||ACTIVITY_TABS.find((entry)=>totals[entry.value]>0)?.value||'threads';

if(error){
return html`
      <${CommunityPageFrame} branding=${branding} active="members" title=${t('members.member')}>
        <${ForumEmpty} icon="user" title=${t('members.memberUnavailableTitle')}
          action=${html`<a class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm" href=${base} onClick=${go(base)}>${t('members.backToMembers')}</a>`}>
          ${error}
        <//>
      <//>
    `;
}
if(!data){
return html`
      <${CommunityPageFrame} branding=${branding} active="members" title=${t('members.member')}>
        <${PageSkeleton} shape="article" />
      <//>
    `;
}

const{profile,viewer}=data;
const displayName=profile.display_name&&profile.display_name!==profile.handle?profile.display_name:profile.handle;
const hasName=displayName!==profile.handle;
const highlights=highlightsFor(profile);
const solutions=(data.solutions||[]).slice(0,5);
const tone=avatarTone(profile.handle);

async function submitReport(category,reason){
try{
await forumApi.report({handle:profile.handle,category,reason});
showToast(t('forum.thanksAModeratorWillTake'),'ok');
}catch(err){
showToast(formatApiError(err),'error');
}finally{
setReporting(null);
}
}

async function share(){
const url=`${window.location.origin}${profile.url||window.location.pathname}`;
if(typeof navigator.share==='function'){
try{
await navigator.share({title:profile.handle,url});
trackShare({method:'web_share',contentType:'profile',itemId:profile.handle});
return;
}
catch(err){if(err?.name==='AbortError')return;}
}
try{
await navigator.clipboard.writeText(url);
trackShare({method:'copy_link',contentType:'profile',itemId:profile.handle});
showToast(t('members.linkCopied'),'ok');
}catch{
showToast(t('members.copyFailed'),'error');
}
}

const stat=(kind,value,labelKey,tabValue)=>html`
    <button type="button" class=${`mcsh-forum-profile-stat${tabValue&&activeTab===tabValue?' is-active':''}`}
      disabled=${!tabValue} aria-pressed=${tabValue?activeTab===tabValue:undefined}
      onClick=${tabValue?()=>{
setTab(tabValue);
document.getElementById('member-activity')?.scrollIntoView({block:'nearest',behavior:'smooth'});
}:undefined}>
      <strong>${value}</strong>
      <span>${count(labelKey,value)}</span>
    </button>
  `;

return html`
    <${CommunityPageFrame}
      branding=${branding}
      active="members"
      trail=${[{label:t('members.members'),href:base},{label:profile.handle}]}
      title=${profile.handle}
      pageClass="mcsh-forum-profile-page"
      ownHeading
      showTrail
    >
      <header class=${`mcsh-forum-profile-head${profile.banner?' has-banner':''}`}>
        ${profile.banner
?html`<img class="mcsh-forum-profile-banner" ...${mediaImg(profile.banner,{sizes:'(max-width: 1240px) 100vw, 1200px',min:320})} alt="" />`
:html`<div class=${`mcsh-forum-profile-band mcsh-forum-profile-band--t${tone}`} aria-hidden="true"></div>`}
        <div class="mcsh-forum-profile-identity">
          <${Avatar} profile=${profile} size=${96} />
          <div class="mcsh-forum-profile-who">
            <div class="mcsh-forum-profile-name-row">
              <h1>${displayName}</h1>
              <${RoleBadge} role=${profile.role} size="lg" />
              ${profile.is_suspended?html`<${RoleBadge} role="suspended" size="lg" />`:null}
            </div>
            ${hasName?html`<p class="mcsh-forum-profile-handle">@${profile.handle}</p>`:null}
            <p class="mcsh-forum-profile-facts">
              <span title=${fmtWhen(profile.joined_at)}><${Icon} name="calendar" size=${13} /> ${t('members.joinedOn',{when:shortDate(profile.joined_at)})}</span>
              ${profile.last_active_at?html`<span title=${fmtWhen(profile.last_active_at)}><${Icon} name="activity" size=${13} /> ${t('members.activeAgo',{when:fmtAge(profile.last_active_at)})}</span>`:null}
              ${profile.location?html`<span><${Icon} name="map" size=${13} /> ${profile.location}</span>`:null}
              ${profile.website_url?html`<a href=${profile.website_url} rel="nofollow noopener ugc" target="_blank"><${Icon} name="globe" size=${13} /> ${hostOf(profile.website_url)}</a>`:null}
            </p>
          </div>
          <div class="mcsh-forum-profile-actions">
            ${viewer.is_self?html`
              <a class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm" href=${`${base}/settings`} onClick=${go(`${base}/settings`)}><${Icon} name="pencil" size=${13} /> ${t('members.editProfile')}</a>
            `:null}
            <button type="button" class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm" onClick=${share}>
              <${Icon} name="link" size=${13} /> ${t('members.share')}
            </button>
            ${viewer.authenticated&&!viewer.is_self?html`
              <button type="button" class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm" onClick=${()=>setReporting({handle:profile.handle})}>
                <${Icon} name="flag" size=${13} /> ${t('members.reportMember')}
              </button>
            `:null}
            ${viewer.is_staff&&!viewer.is_self?html`
              <button type="button" class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm"
                onClick=${()=>moderationRef.current?.scrollIntoView({block:'start',behavior:'smooth'})}>
                <${Icon} name="shield" size=${13} /> ${t('members.moderation')}
              </button>
            `:null}
          </div>
        </div>
        <div class="mcsh-forum-profile-stats" role="group" aria-label=${t('members.activity')}>
          ${stat('threads',profile.stats.threads,'members.tileThreads','threads')}
          ${stat('replies',profile.stats.posts,'members.tileReplies','replies')}
          ${stat('answers',profile.stats.solutions,'members.tileAnswers','answers')}
          ${stat('reactions',profile.stats.reactions_received,'members.tileReactions',null)}
        </div>
      </header>

      ${profile.is_suspended?html`
        <div class="mcsh-alert mcsh-alert--warn mcsh-forum-profile-notice" role="status">
          <${Icon} name="ban" size=${14} /> ${t('members.suspendedNotice')}
        </div>
      `:null}

      <div class="mcsh-forum-layout mcsh-forum-layout--profile">
        <div class="mcsh-forum-main">
          <section class="mcsh-forum-profile-about">
            <${SectionHead} title=${t('members.about')} />
            ${profile.biography_html
?html`<div class="mcsh-forum-post-body" dir="auto" dangerouslySetInnerHTML=${{__html:profile.biography_html}}></div>`
:(viewer.is_self&&!profile.is_suspended?html`
                <div class="mcsh-forum-activity-empty">
                  <p>${t('members.tellPeopleAboutYourself')}</p>
                  <a class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm" href=${`${base}/settings`} onClick=${go(`${base}/settings`)}>
                    <${Icon} name="pencil" size=${13} /> ${t('members.addABiography')}
                  </a>
                </div>
              `:html`<p class="mcsh-muted">${t('members.noBiographyFor',{handle:profile.handle})}</p>`)}
            ${profile.signature?html`<p class="mcsh-forum-profile-signature">${profile.signature}</p>`:null}
          </section>

          <section class="mcsh-forum-profile-activity" id="member-activity">
            <div class="mcsh-pg-head mcsh-forum-profile-activity-head">
              <h2>${t('members.activity')}</h2>
              <div class="mcsh-forum-orders mcsh-forum-profile-tabs" role="tablist" aria-label=${t('members.activity')}>
                ${ACTIVITY_TABS.map((entry)=>html`
                  <button key=${entry.value} type="button" role="tab" aria-selected=${activeTab===entry.value}
                    class=${`mcsh-forum-order${activeTab===entry.value?' is-active':''}`}
                    onClick=${()=>setTab(entry.value)}>
                    <${Icon} name=${entry.icon} size=${13} />
                    ${t(entry.labelKey)}
                    <span class="mcsh-forum-profile-tab-count">${totals[entry.value]}</span>
                  </button>
                `)}
              </div>
            </div>
            <${ActivityPanel}
              key=${activeTab}
              branding=${branding}
              handle=${profile.handle}
              kind=${activeTab}
              seed=${data[ACTIVITY_TABS.find((entry)=>entry.value===activeTab).seed]}
              total=${totals[activeTab]}
              isSelf=${viewer.is_self}
            />
          </section>

          <${ProfileWall} profile=${profile} viewer=${viewer} handle=${profile.handle} settingsHref=${`${base}/settings`} confirmDialog=${confirmDialog} />
        </div>

        <aside class="mcsh-forum-side">
          <section class="mcsh-forum-widget mcsh-forum-details">
            <h2 class="mcsh-forum-widget-head"><${Icon} name="user" size=${14} /> ${t('members.details')}</h2>
            <dl class="mcsh-forum-details-list">
              <div><dt>${t('members.memberSince')}</dt><dd>${shortDate(profile.joined_at)}</dd></div>
              ${profile.last_active_at?html`<div><dt>${t('members.lastActive')}</dt><dd title=${fmtWhen(profile.last_active_at)}>${fmtAge(profile.last_active_at)}</dd></div>`:null}
              ${profile.location?html`<div><dt>${t('members.location')}</dt><dd>${profile.location}</dd></div>`:null}
              ${profile.website_url?html`<div><dt>${t('members.website')}</dt><dd><a href=${profile.website_url} rel="nofollow noopener ugc" target="_blank">${hostOf(profile.website_url)}</a></dd></div>`:null}
              <div><dt>${t('members.role')}</dt><dd>${profile.role==='member'?t('members.member'):html`<${RoleBadge} role=${profile.role} />`}</dd></div>
              <div><dt>${t('members.votesReceived')}</dt><dd>${profile.stats.votes_received??0}</dd></div>
            </dl>
          </section>

          ${highlights.length?html`
            <section class="mcsh-forum-widget mcsh-forum-highlights">
              <h2 class="mcsh-forum-widget-head"><${Icon} name="sparkles" size=${14} /> ${t('members.highlights')}</h2>
              <ul class="mcsh-forum-highlight-list">
                ${highlights.map((chip)=>html`
                  <li key=${chip.key} class=${`mcsh-forum-highlight mcsh-forum-highlight--${chip.key}`}>
                    <${Icon} name=${chip.icon} size=${13} /> ${chip.label}
                  </li>
                `)}
              </ul>
            </section>
          `:null}

          ${solutions.length?html`
            <section class="mcsh-forum-widget">
              <h2 class="mcsh-forum-widget-head"><${Icon} name="check-circle" size=${14} /> ${t('members.acceptedAnswers')}</h2>
              <div class="mcsh-forum-widget-body">
                <ul class="mcsh-forum-widget-list">
                  ${solutions.map((item)=>html`
                    <li key=${item.post_id}>
                      <a href=${item.url} onClick=${go(item.url)}>
                        <span class="mcsh-forum-widget-title">${item.thread_title}</span>
                        <span class="mcsh-forum-widget-meta mcsh-forum-widget-meta--wrap">${item.excerpt}</span>
                      </a>
                    </li>
                  `)}
                </ul>
              </div>
            </section>
          `:null}

          ${profile.seo?html`
            <div class=${`mcsh-forum-index-state${profile.seo.indexable?' is-indexed':''}`}>
              <strong>${profile.seo.indexable?t('members.listedInSearchResults'):t('members.notListedInSearchResults')}</strong>
              <span>${t('members.relevanceScore',{score:profile.seo.score})}</span>
              ${profile.seo.explained?.length?html`<ul>${profile.seo.explained.map((line)=>html`<li key=${line}>${line}</li>`)}</ul>`:null}
            </div>
          `:null}

          ${viewer.is_staff&&!viewer.is_self?html`
            <div ref=${moderationRef}>
              <${MemberModeration} handle=${profile.handle} profile=${profile} viewer=${viewer} onDone=${load} confirmDialog=${confirmDialog} />
            </div>
          `:null}
        </aside>
      </div>

      <${ReportDialog} target=${reporting} onClose=${()=>setReporting(null)} onSubmit=${submitReport} />
      ${confirmModal}
    <//>
  `;
}

function MemberModeration({handle,profile,viewer,onDone,confirmDialog}){
const branding=useBranding();
const[role,setRole]=useState(profile.role);
const[reason,setReason]=useState('');

const options=(viewer.assignable_roles||[]).map((value)=>({value,label:roleLabel(branding,value)}));
if(options.length===0&&profile.is_suspended===undefined)return null;

async function toggleSuspension(){
if(!profile.is_suspended){
const ok=await confirmDialog({
title:t('members.suspendMember'),
body:html`<p>${t('members.suspendConfirmBody',{handle})}</p>`,
confirmLabel:t('members.suspendMember'),
cancelLabel:t('forum.cancel'),
danger:true,
});
if(!ok)return;
}
try{
await forumApi.suspendMember(handle,!profile.is_suspended,reason.trim()||undefined);
showToast(profile.is_suspended?t('members.memberRestored'):t('members.memberSuspended'),'ok');
setReason('');
onDone();
}catch(err){showToast(formatApiError(err),'error');}
}

return html`
    <section class="mcsh-forum-widget mcsh-forum-moderation">
      <h2 class="mcsh-forum-widget-head"><${Icon} name="shield" size=${14} /> ${t('members.moderation')}</h2>
      <div class="mcsh-forum-widget-body mcsh-forum-moderation-body">
        <p class="mcsh-forum-moderation-lede">${t('members.visibleToForumStaffOnly')}</p>
        ${options.length?html`
          <div class="mcsh-forum-moderation-row">
            <${EditorField} label=${t('members.role')}>
              <${Select} value=${role} options=${options} onChange=${setRole} />
            <//>
            <button type="button" class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm" disabled=${role===profile.role}
              onClick=${async()=>{
try{
await forumApi.setRole(handle,role);
showToast(t('members.roleUpdated'),'ok');
onDone();
}catch(err){showToast(formatApiError(err),'error');}
}}>${t('members.applyRole')}</button>
          </div>
        `:null}
        <div class="mcsh-forum-moderation-row">
          ${!profile.is_suspended?html`
            <${EditorField} label=${t('members.suspensionReason')} hint=${t('members.suspensionReasonHint')}>
              <input class="mcsh-input" maxLength="300" value=${reason} onInput=${(e)=>setReason(e.currentTarget.value)} />
            <//>
          `:null}
          <button type="button" class=${`mcsh-btn mcsh-btn--sm ${profile.is_suspended?'mcsh-btn-ghost':'mcsh-btn-danger'}`} onClick=${toggleSuspension}>
            <${Icon} name=${profile.is_suspended?'user-check':'ban'} size=${13} />
            ${profile.is_suspended?t('members.restoreMember'):t('members.suspendMember')}
          </button>
        </div>
      </div>
    </section>
  `;
}











const UPLOAD_BOXES={
avatar_data_uri:[512,512],
banner_data_uri:[1600,1600],
};

const UPLOAD_PURPOSES={
avatar_data_uri:'forum_avatar',
banner_data_uri:'forum_banner',
};






export async function shrinkImage(file,box){
if(typeof createImageBitmap!=='function')return file;
let bitmap;
try{bitmap=await createImageBitmap(file);}catch{return file;}
try{
const[maxW,maxH]=box;
const scale=Math.min(1,maxW/bitmap.width,maxH/bitmap.height);
const width=Math.max(1,Math.round(bitmap.width*scale));
const height=Math.max(1,Math.round(bitmap.height*scale));
const canvas=document.createElement('canvas');
canvas.width=width;
canvas.height=height;
const ctx=canvas.getContext('2d');
if(!ctx)return file;
ctx.drawImage(bitmap,0,0,width,height);

const blob=await new Promise((resolve)=>canvas.toBlob(resolve,'image/webp',0.86));
if(!blob)return file;
const stem=String(file.name||'picture').replace(/\.[^.]*$/,'')||'picture';
return new File([blob],`${stem}.${blob.type==='image/webp'?'webp':'png'}`,{type:blob.type});
}finally{
bitmap.close?.();
}
}


function settingsFormOf(profile){
return{
display_name:profile.display_name&&profile.display_name!==profile.handle?profile.display_name:'',
biography:profile.biography||'',
location:profile.location||'',
website_url:profile.website_url||'',
signature:profile.signature||'',
wall_enabled:profile.wall_enabled!==false,
index_opt_out:Boolean(profile.index_opt_out),
};
}

export function CommunityProfileSettingsPage(){
const branding=useBranding();
const base=membersBase(branding);
const config=forumConfig(branding);
const media=mediaConfig(branding);



const meRead=useResource('members:me',()=>membersApi.me(),{words:(err)=>formatApiError(err)});
const[profile,setProfile]=useState(()=>meRead.data?.profile||null);
const[form,setForm]=useState(()=>(meRead.data?settingsFormOf(meRead.data.profile):null));
const[busy,setBusy]=useState(false);
const[imageBusy,setImageBusy]=useState('');
const[saveError,setError]=useState('');
const error=saveError||(profile?'':meRead.error);

useEffect(()=>{
setDocumentMeta({title:buildTitle(t('members.profileSettings'),t('members.community')),robots:'noindex, nofollow'});
},[]);

useEffect(()=>{
if(form||!meRead.data)return;
setProfile(meRead.data.profile);
setForm(settingsFormOf(meRead.data.profile));
},[meRead.data]);

async function saveImage(field,value){
setImageBusy(field);
try{
const res=await membersApi.updateMe({[field]:value});
setProfile(res.profile);
meRead.setData((now)=>({...now,profile:res.profile}));
showToast(t('members.saved'),'ok');
}catch(err){
showToast(formatApiError(err),'error');
}finally{
setImageBusy('');
}
}


function pickImage(field){
const input=document.createElement('input');
input.type='file';
input.accept=media.accept;
input.onchange=async()=>{
const chosen=input.files?.[0];
if(!chosen)return;
setImageBusy(field);
let image;
try{
const file=await shrinkImage(chosen,UPLOAD_BOXES[field]);
const problem=checkImageFile(file,media);
if(problem){
showToast(problem,'error');
setImageBusy('');
return;
}
image=await mediaApi.upload(file,UPLOAD_PURPOSES[field]);
}catch(err){
showToast(mediaErrorMessage(err,media),'error');
setImageBusy('');
return;
}
await saveImage(field,image.url);
};
input.click();
}

async function save(event){
event.preventDefault();
setBusy(true);
try{
const res=await membersApi.updateMe(form);
setProfile(res.profile);
meRead.setData((now)=>({...now,profile:res.profile}));
showToast(t('members.profileSaved'),'ok');
}catch(err){
showToast(formatApiError(err),'error');
}finally{
setBusy(false);
}
}

if(error){
return html`
      <${CommunityPageFrame} branding=${branding} active="members" title=${t('members.profileSettings')}>
        <div class="mcsh-alert mcsh-alert--error">${error}</div>
      <//>
    `;
}
if(!profile||!form){
return html`
      <${CommunityPageFrame} branding=${branding} active="members" title=${t('members.profileSettings')}>
        <${PageSkeleton} shape="form" />
      <//>
    `;
}

const bioMax=config.max_bio_chars||500;
const imagesOn=config.profile_images_enabled!==false;



const avatarSource=profile.avatar_source||(profile.avatar?'upload':null);
return html`
    <${CommunityPageFrame}
      branding=${branding}
      active="members"
      trail=${[{label:t('members.members'),href:base},{label:t('members.yourProfile')}]}
      title=${t('members.yourCommunityProfile')}
      lede=${t('members.profileLede',{handle:profile.handle})}
      pageClass="mcsh-forum-profile-settings"
    >
      <form class="mcsh-forum-form" onSubmit=${save}>
        ${imagesOn?html`
          <div class="mcsh-forum-image-grid">
            <div class="mcsh-forum-image-card">
              <${Avatar} profile=${profile} size=${72} />
              <div class="mcsh-forum-image-card-body">
                <strong>${t('members.avatar')}</strong>
                <span class="mcsh-field-hint">${avatarSource!=='discord'
?t('members.avatarHint')
:media.uploadsEnabled?t('members.avatarFromDiscord'):t('members.avatarFromDiscordOnly')}</span>
                <div class="mcsh-forum-image-actions">
                  ${media.uploadsEnabled?html`
                    <button type="button" class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm" disabled=${imageBusy==='avatar_data_uri'} onClick=${()=>pickImage('avatar_data_uri')}>
                      <${Icon} name="upload" size=${13} /> ${imageBusy==='avatar_data_uri'?t('images.uploadingBusy'):profile.avatar?t('members.replaceAvatar'):t('members.uploadAvatar')}
                    </button>
                  `:null}
                  ${avatarSource==='upload'?html`
                    <button type="button" class="mcsh-forum-link mcsh-forum-link--danger" disabled=${imageBusy==='avatar_data_uri'} onClick=${()=>saveImage('avatar_data_uri','')}>${t('members.removeAvatar')}</button>
                  `:null}
                </div>
              </div>
            </div>
            <div class="mcsh-forum-image-card">
              ${profile.banner
?html`<img class="mcsh-forum-image-banner-preview" ...${mediaImg(profile.banner,{sizes:'120px',width:120,height:40})} alt="" />`
:html`<div class=${`mcsh-forum-image-banner-preview mcsh-forum-profile-band mcsh-forum-profile-band--t${avatarTone(profile.handle)}`} aria-hidden="true"></div>`}
              <div class="mcsh-forum-image-card-body">
                <strong>${t('members.banner')}</strong>
                <span class="mcsh-field-hint">${t('members.bannerHint')}</span>
                <div class="mcsh-forum-image-actions">
                  ${media.uploadsEnabled?html`
                    <button type="button" class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm" disabled=${imageBusy==='banner_data_uri'} onClick=${()=>pickImage('banner_data_uri')}>
                      <${Icon} name="upload" size=${13} /> ${imageBusy==='banner_data_uri'?t('images.uploadingBusy'):profile.banner?t('members.replaceBanner'):t('members.uploadBanner')}
                    </button>
                  `:null}
                  ${profile.banner?html`
                    <button type="button" class="mcsh-forum-link mcsh-forum-link--danger" disabled=${imageBusy==='banner_data_uri'} onClick=${()=>saveImage('banner_data_uri','')}>${t('members.removeBanner')}</button>
                  `:null}
                </div>
              </div>
            </div>
            <p class="mcsh-field-hint mcsh-forum-image-note">
              ${media.uploadsEnabled?t('members.profileImagesNote',{mb:media.maxUploadMb}):t('images.errorUploadsOff')}
            </p>
          </div>
        `:null}

        <${EditorField} label=${t('members.displayName')} hint=${t('members.displayNameHint')}>
          <input class="mcsh-input" maxLength="64" value=${form.display_name}
            onInput=${(e)=>setForm({...form,display_name:e.currentTarget.value})} />
        <//>
        <${EditorField} label=${t('members.biography')} hint=${t('members.markdownIsSupported')}>
          <textarea dir="auto" class="mcsh-textarea" rows="6" maxLength=${bioMax} value=${form.biography}
            onInput=${(e)=>setForm({...form,biography:e.currentTarget.value})}></textarea>
          <${EditorCounter} used=${form.biography.length} max=${bioMax} />
        <//>
        <${EditorField} label=${t('members.location')}>
          <input class="mcsh-input" maxLength="64" value=${form.location}
            onInput=${(e)=>setForm({...form,location:e.currentTarget.value})} />
        <//>
        <${EditorField} label=${t('members.website')} hint=${t('members.websiteHint')}>
          <input class="mcsh-input" type="url" maxLength="300" value=${form.website_url} placeholder="https://"
            onInput=${(e)=>setForm({...form,website_url:e.currentTarget.value})} />
        <//>
        <${EditorField} label=${t('members.signature')} hint=${t('members.signatureHint')}>
          <input class="mcsh-input" maxLength="300" value=${form.signature}
            onInput=${(e)=>setForm({...form,signature:e.currentTarget.value})} />
        <//>

        <label class="mcsh-check">
          <input type="checkbox" checked=${form.wall_enabled}
            onChange=${(e)=>setForm({...form,wall_enabled:e.currentTarget.checked})} />
          <span>${t('members.letOtherMembersPostOn')}</span>
        </label>

        <label class="mcsh-check">
          <input type="checkbox" checked=${form.index_opt_out}
            onChange=${(e)=>setForm({...form,index_opt_out:e.currentTarget.checked})} />
          <span>${t('members.keepMyProfileOutOf')}</span>
        </label>
        <p class="mcsh-field-hint">${t('members.indexOptOutHint')}</p>

        ${profile.seo?html`
          <div class=${`mcsh-forum-index-state${profile.seo.indexable?' is-indexed':''}`}>
            <strong>${profile.seo.indexable?t('members.yourProfileIsListedIn'):t('members.yourProfileIsNotListed')}</strong>
            <span>${t('members.relevanceScore',{score:profile.seo.score})}</span>
            ${profile.seo.explained?.length?html`
              <ul>${profile.seo.explained.map((line)=>html`<li key=${line}>${line}</li>`)}</ul>
            `:null}
          </div>
        `:null}

        <div class="mcsh-forum-form-actions">
          <a class="mcsh-btn mcsh-btn-ghost" href=${profileHref(branding,profile.handle)}
            onClick=${go(profileHref(branding,profile.handle))}>${t('members.viewPublicPage')}</a>
          <button type="submit" class="mcsh-btn mcsh-btn-accent" disabled=${busy}>
            ${busy?t('members.saving'):t('members.saveProfile')}
          </button>
        </div>
      </form>
    <//>
  `;
}
