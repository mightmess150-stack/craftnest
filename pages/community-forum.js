










import{h}from'../vendor/preact.mjs';
import{useCallback,useEffect,useMemo,useRef,useState}from'../vendor/hooks.mjs';
import htm from'../vendor/htm.mjs';
import{
boardIcon,
CommunityPageFrame,
EditorCounter,
EditorField,
ForumBlock,
ForumRow,
readUrlFilters,
SectionHead,
urlFiltersToSearch,
Widget,
}from'../components/community-ui.js';
import{
AuthorLink,
Avatar,
Composer,
count,
FieldGroup,
ForumActions,
ForumEmpty,
invalidateForumViewer,
KindBadge,
Pager,
quoteMarkdown,
ReactionGlyph,
ReportDialog,
RetiredBoardNotice,
RoleBadge,
SortTabs,
TagChip,
ThreadList,
ThreadRow,
useForumViewer,
useKeptResource,
}from'../components/forum-ui.js';
import{
forumApi,
forumBase,
forumConfig,
forumEnabled,
forumIndexHref,
POST_SORTS,
reactionName,
REPORT_CATEGORIES,
RESOLVE_ACTIONS,
THREAD_KINDS,
THREAD_SORTS,
}from'../lib/community-forum-api.js';
import{brandName,isCommunityBrandingPending}from'../lib/community-api.js';
import{KEYS as communityKeys,read as readCommunity,write as writeCommunity}from'../lib/community-store.js';
import{useBranding}from'../lib/branding.js';
import{useResource}from'../lib/panel-resource.js';
import{isLoggedIn}from'../auth.js';
import{go}from'../lib/nav.js';
import{useT}from'../lib/i18n.js';
import{navigate}from'../router.js';
import{fmtAge,fmtWhen}from'../lib/format.js';
import{formatApiError}from'../api.js';
import{setDocumentMeta,buildTitle}from'../lib/seo.js';
import{showToast}from'../components/toast.js';
import{share}from'../lib/tag-items.js';
import{PageSkeleton,SkeletonRows}from'../components/skeleton.js';
import{Select}from'../components/select.js';
import{Icon}from'../lib/icons.js';
import{Modal,useConfirm}from'../components/ui.js';
import{ImageToolButton,useImageInsert}from'../components/image-picker.js';

const html=htm.bind(h);


const t=useT('community');

const PAGE_SIZE=20;


const FORUM_INDEX={
key:'forum:index',
load:()=>forumApi.index().then((res)=>{
writeCommunity(communityKeys.forum,res);
return res;
}),
};

function totalPagesOf(data){
return data?Math.max(1,Math.ceil((data.total||0)/(data.page_size||PAGE_SIZE))):1;
}

function ForumDisabled({branding}){
return html`
    <${CommunityPageFrame} branding=${branding} active="forum" title=${t('forum.communityForum')}>
      <${ForumEmpty} icon="message-circle" title=${t('forum.forumUnavailableTitle')}>
        ${t('forum.forumUnavailableBody',{brand:brandName(branding)})}
      <//>
    <//>
  `;
}

function ErrorBox({error}){
return error?html`<div class="mcsh-alert mcsh-alert--error" role="alert">${error}</div>`:null;
}


function ForumFigures({stats}){
const entries=[
{key:'threads',label:t('forum.statThreads'),value:stats?.threads},
{key:'posts',label:t('forum.statPosts'),value:stats?.posts},
{key:'members',label:t('forum.statMembers'),value:stats?.members},
{key:'unanswered',label:t('forum.statUnanswered'),value:stats?.unanswered},
].filter((entry)=>entry.value!=null);
return html`
    <div class="mcsh-forum-figures">
      ${entries.map((entry)=>html`
        <div key=${entry.key} class="mcsh-forum-figure">
          <strong>${Number(entry.value).toLocaleString()}</strong>
          <span>${entry.label}</span>
        </div>
      `)}
    </div>
  `;
}

function TagCloud({branding,tags}){
if(!tags?.length)return html`<p class="mcsh-forum-side-empty">${t('forum.noTagsYet')}</p>`;
return html`
    <div class="mcsh-forum-tag-cloud">
      ${tags.map((entry)=>html`
        <span key=${entry.tag} class="mcsh-forum-tag-cloud-item">
          <${TagChip} branding=${branding} tag=${entry.tag} />
          <span class="mcsh-forum-tag-count">${entry.count}</span>
        </span>
      `)}
    </div>
  `;
}











export function ForumLegacyRedirect({rest}){
const branding=useBranding();
const base=forumBase(branding);
useEffect(()=>{
const tail=String(rest||'').replace(/^\/+/,'');
navigate(`${base}${tail?`/${tail}`:''}${window.location.search||''}`,{replace:true});
},[base,rest]);
return html`<${PageSkeleton} shape="cards" />`;
}


export function forumTrailRoot(branding){
return{label:t('forum.forum'),href:forumIndexHref(branding)};
}

export function ForumIndexPage(){
const branding=useBranding();
const{viewer}=useForumViewer();

const read=useResource(FORUM_INDEX.key,FORUM_INDEX.load,{words:(err)=>formatApiError(err)});
const seeded=readCommunity(communityKeys.forum);
const data=read.data||(seeded&&seeded.enabled!==false?seeded:null);
const error=data?'':read.error;
const base=forumBase(branding);
const brandingPending=isCommunityBrandingPending(branding);

useEffect(()=>{
setDocumentMeta({
title:buildTitle(t('forum.communityForum2')),
description:t('forum.indexDescription',{brand:brandName(branding)}),
});
},[branding]);

if(!brandingPending&&!forumEnabled(branding))return html`<${ForumDisabled} branding=${branding} />`;

const unansweredHref=`${base}/latest?filter=unanswered`;
const latestHref=`${base}/latest`;
return html`
    <${CommunityPageFrame}
      branding=${branding}
      active="forum"
      title=${t('forum.communityForum')}
      lede=${t('forum.indexLede',{brand:brandName(branding)})}
      pageClass="mcsh-forum-index-page"
      subnavAside=${html`<${ForumActions} branding=${branding} viewer=${viewer} />`}
    >
      <${ErrorBox} error=${error} />
      ${!data&&!error?html`<${SkeletonRows} rows=${6} />`:null}
      ${data?html`
        <div class="mcsh-forum-layout">
          <div class="mcsh-forum-main">
            <${ForumBlock} title=${t('forum.boards')} empty=${t('forum.noBoardsYet')}>
              ${data.boards.map((board)=>html`
                <${ForumRow}
                  key=${board.slug}
                  href=${board.url}
                  icon=${boardIcon(board)}
                  title=${board.name}
                  description=${board.description}
                  stats=${[
{label:t('forum.statThreads'),value:board.thread_count},
{label:t('forum.statPosts'),value:board.post_count},
]}
                  last=${board.last_post_at?{title:t('forum.lastPost'),at:board.last_post_at}:null}
                />
              `)}
            <//>
            <${ForumBlock}
              title=${t('forum.latestActivity')}
              lede=${t('forum.latestActivityLede')}
              empty=${t('forum.noThreadsYet')}
              action=${data.latest?.length?html`
                <a class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm" href=${latestHref} onClick=${go(latestHref)}>
                  ${t('forum.viewAll')} <${Icon} name="arrow-right" size=${14} />
                </a>
              `:null}
            >
              ${data.latest?.length?html`<${ThreadList} branding=${branding} threads=${data.latest} showBoard />`:null}
            <//>
          </div>
          <aside class="mcsh-forum-side">
            <${Widget} title=${t('forum.atAGlance')}>
              <${ForumFigures} stats=${data.stats} />
            <//>
            ${data.tags?html`
              <${Widget} title=${t('forum.popularTags')}>
                <${TagCloud} branding=${branding} tags=${data.tags} />
              <//>
            `:null}
            <${Widget} title=${t('forum.howItWorks')}>
              <ul class="mcsh-forum-tips">
                <li><${Icon} name="help-circle" size=${15} /><span>${t('forum.tipAskAsQuestion')}</span></li>
                <li><${Icon} name="check-circle" size=${15} /><span>${t('forum.tipAcceptAnswer')}</span></li>
                <li><${Icon} name="bell" size=${15} /><span>${t('forum.tipFollow')}</span></li>
                <li><${Icon} name="search" size=${15} /><span>${t('forum.tipSearchFirst')}</span></li>
              </ul>
              ${data.stats?.unanswered?html`
                <a class="mcsh-forum-side-link" href=${unansweredHref} onClick=${go(unansweredHref)}>
                  ${t('forum.helpAnswerOpenQuestions',{count:data.stats.unanswered})}
                  <${Icon} name="arrow-right" size=${14} />
                </a>
              `:null}
            <//>
          </aside>
        </div>
      `:null}
    <//>
  `;
}





const BOARD_FILTER_DEFAULTS={sort:'hot',q:'',tag:'',kind:'',page:'1'};
const BOARD_FILTER_ALLOWED={
sort:THREAD_SORTS.map((s)=>s.value),
kind:['discussion','question','showcase','announcement'],
};

function kindOptions(withAll=true){
const all=withAll?[{value:'',label:t('forum.allKinds')}]:[];
return all.concat(
THREAD_KINDS.map((kind)=>({value:kind.value,label:t(kind.labelKey)})),
[{value:'announcement',label:t('forum.kindAnnouncement')}],
);
}

export function ForumBoardPage({boardSlug}){
const branding=useBranding();
const{viewer}=useForumViewer();
const base=forumBase(branding);
const[filters,setFilters]=useState(()=>readUrlFilters(BOARD_FILTER_DEFAULTS,BOARD_FILTER_ALLOWED));
const[query,setQuery]=useState(filters.q);

const page=Math.max(1,Number(filters.page)||1);


const read=useKeptResource(
`forum:board:${boardSlug}:${filters.sort}:${filters.q}:${filters.tag}:${filters.kind}:${page}`,
()=>forumApi.board(boardSlug,{
sort:filters.sort,q:filters.q,tag:filters.tag,kind:filters.kind,page,page_size:PAGE_SIZE,
}),
{scope:boardSlug},
);
const data=read.data;
const loading=read.stale;
const error=read.error;

useEffect(()=>{
const onPop=()=>{
const next=readUrlFilters(BOARD_FILTER_DEFAULTS,BOARD_FILTER_ALLOWED);
setFilters(next);
setQuery(next.q);
};
window.addEventListener('popstate',onPop);
return()=>window.removeEventListener('popstate',onPop);
},[]);

useEffect(()=>{
if(!data?.board)return;
setDocumentMeta({
title:buildTitle(data.board.name,t('forum.forum')),
description:data.board.description
||t('forum.boardDescription',{board:data.board.name,brand:brandName(branding)}),
});
},[data,branding]);

function apply(next,{scroll=false}={}){
const merged={...filters,...next};
if(!('page'in next))merged.page='1';
setFilters(merged);
navigate(`${base}/${boardSlug}${urlFiltersToSearch(BOARD_FILTER_DEFAULTS,merged)}`);
if(scroll)requestAnimationFrame(()=>document.getElementById('threads')?.scrollIntoView({block:'start'}));
}

const totalPages=totalPagesOf(data);
const board=data?.board;
const filtered=Boolean(filters.q||filters.tag||filters.kind);
const canPost=board&&!board.is_locked
&&(!board.post_min_role||board.post_min_role==='member'||viewer?.is_staff);

return html`
    <${CommunityPageFrame}
      branding=${branding}
      active="forum"
      trail=${[forumTrailRoot(branding),{label:board?.name||boardSlug}]}
      title=${board?.name||t('forum.board')}
      lede=${board?.description||''}
      pageClass="mcsh-forum-board-page"
      ownHeading
      showTrail
      subnavAside=${html`<${ForumActions} branding=${branding} viewer=${viewer} boardSlug=${canPost?boardSlug:null} />`}
    >
      <${ErrorBox} error=${error} />
      ${board?html`
        <header class="mcsh-forum-board-head">
          <span class="mcsh-forum-board-icon" aria-hidden="true">${boardIcon(board,28)}</span>
          <div class="mcsh-forum-board-head-text">
            <h1>${board.name}</h1>
            ${board.description?html`<p>${board.description}</p>`:null}
          </div>
          <div class="mcsh-forum-board-head-stats">
            <span><strong>${board.thread_count.toLocaleString()}</strong> ${t('forum.statThreads')}</span>
            <span><strong>${board.post_count.toLocaleString()}</strong> ${t('forum.statPosts')}</span>
            ${board.is_locked?html`<span class="mcsh-forum-lock-badge"><${Icon} name="lock" size=${13} /> ${t('forum.locked')}</span>`:null}
          </div>
        </header>
        <${RetiredBoardNotice} branding=${branding} board=${board} />
      `:html`<div class="mcsh-skel mcsh-forum-board-head-skel" aria-hidden="true"></div>`}

      <div class="mcsh-forum-toolbar" id="threads">
        <${SortTabs} options=${THREAD_SORTS} value=${filters.sort} onChange=${(sort)=>apply({sort})} label=${t('forum.sortThreads')} />
        <div class="mcsh-forum-toolbar-right">
          <${Select}
            class="mcsh-forum-kind-select"
            value=${filters.kind}
            options=${kindOptions()}
            aria-label=${t('forum.filterByType')}
            onChange=${(kind)=>apply({kind})}
          />
          <form class="mcsh-forum-search-form" role="search" onSubmit=${(e)=>{e.preventDefault();apply({q:query.trim()});}}>
            <input
              maxlength="120"
              class="mcsh-input mcsh-forum-search-input"
              type="search"
              placeholder=${t('forum.searchThisBoard')}
              aria-label=${t('forum.searchThisBoard')}
              value=${query}
              onInput=${(e)=>setQuery(e.currentTarget.value)}
            />
          </form>
        </div>
      </div>
      ${filters.tag?html`
        <div class="mcsh-forum-active-filters">
          <span>${t('forum.taggedWith')}</span>
          <${TagChip} branding=${branding} tag=${filters.tag} active onClick=${()=>apply({tag:''})} />
          <button type="button" class="mcsh-forum-link" onClick=${()=>apply({tag:''})}>${t('forum.clearFilter')}</button>
        </div>
      `:null}

      ${read.loading?html`<${SkeletonRows} rows=${6} height="6.2rem" panel=${false} />`:null}
      ${data&&data.items.length===0?html`
        <${ForumEmpty}
          icon=${filtered?'search':'message-circle'}
          title=${filtered?t('forum.nothingMatchesTitle'):t('forum.noThreadsHereYetTitle')}
          action=${filtered
?html`<button type="button" class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm" onClick=${()=>{setQuery('');apply({q:'',tag:'',kind:''});}}>${t('forum.clearFilters')}</button>`
:(canPost&&isLoggedIn()?html`
              <a class="mcsh-btn mcsh-btn-accent mcsh-btn--sm" href=${`${base}/new?board=${encodeURIComponent(boardSlug)}`} onClick=${go(`${base}/new?board=${encodeURIComponent(boardSlug)}`)}>${t('forum.startTheFirstThread')}</a>
            `:null)}
        >
          ${filtered?t('forum.nothingMatchesBody'):t('forum.noThreadsHereYetBody')}
        <//>
      `:null}
      ${data?.items?.length?html`
        <div class=${`mcsh-forum-results${loading?' is-loading':''}`}>
          <${ThreadList} branding=${branding} threads=${data.items} />
        </div>
      `:null}
      <${Pager} page=${page} totalPages=${totalPages} onPage=${(n)=>apply({page:String(n)},{scroll:true})} />
    <//>
  `;
}





const TAG_FILTER_DEFAULTS={sort:'active',page:'1'};
const TAG_FILTER_ALLOWED={sort:THREAD_SORTS.map((s)=>s.value)};

export function ForumTagPage({tag}){
const branding=useBranding();
const{viewer}=useForumViewer();
const base=forumBase(branding);

const name=String(tag||'');
const[filters,setFilters]=useState(()=>readUrlFilters(TAG_FILTER_DEFAULTS,TAG_FILTER_ALLOWED));
const page=Math.max(1,Number(filters.page)||1);
const read=useKeptResource(
`forum:tag:${name}:${filters.sort}:${page}`,
()=>forumApi.tagThreads(name,{sort:filters.sort,page,page_size:PAGE_SIZE}),
{scope:name},
);
const data=read.data;
const error=read.error;

useEffect(()=>{
const onPop=()=>setFilters(readUrlFilters(TAG_FILTER_DEFAULTS,TAG_FILTER_ALLOWED));
window.addEventListener('popstate',onPop);
return()=>window.removeEventListener('popstate',onPop);
},[]);

useEffect(()=>{
setDocumentMeta({
title:buildTitle(t('forum.taggedTitle',{tag:data?.tag||name}),t('forum.forum')),
description:t('forum.taggedDescription',{tag:data?.tag||name,brand:brandName(branding)}),
robots:'noindex, follow',
});
},[data,name,branding]);

function apply(next){
const merged={...filters,...next};
if(!('page'in next))merged.page='1';
setFilters(merged);
navigate(`${base}/tags/${encodeURIComponent(name)}${urlFiltersToSearch(TAG_FILTER_DEFAULTS,merged)}`);
}

const shown=data?.tag||name;
return html`
    <${CommunityPageFrame}
      branding=${branding}
      active="forum"
      trail=${[forumTrailRoot(branding),{label:t('forum.tags')},{label:shown}]}
      title=${t('forum.taggedTitle',{tag:shown})}
      pageClass="mcsh-forum-tag-page"
      ownHeading
      showTrail
      subnavAside=${html`<${ForumActions} branding=${branding} viewer=${viewer} />`}
    >
      <${ErrorBox} error=${error} />
      <header class="mcsh-forum-board-head">
        <span class="mcsh-forum-board-icon" aria-hidden="true"><${Icon} name="tag" size=${26} /></span>
        <div class="mcsh-forum-board-head-text">
          <h1>${t('forum.taggedTitle',{tag:shown})}</h1>
          <p>${t('forum.taggedLede')}</p>
        </div>
        <div class="mcsh-forum-board-head-stats">
          ${data
?html`<span><strong>${data.total.toLocaleString()}</strong> ${t('forum.statThreads')}</span>`
:html`<span aria-hidden="true">&nbsp;</span>`}
        </div>
      </header>
      <div class="mcsh-forum-toolbar">
        <${SortTabs} options=${THREAD_SORTS} value=${filters.sort} onChange=${(sort)=>apply({sort})} label=${t('forum.sortThreads')} />
      </div>
      ${read.loading?html`<${SkeletonRows} rows=${6} height="6.2rem" panel=${false} />`:null}
      ${data&&data.items.length===0?html`
        <${ForumEmpty} icon="tag" title=${t('forum.noThreadsWithTagTitle')}>${t('forum.noThreadsWithTagBody')}<//>
      `:null}
      ${data?.items?.length?html`
        <div class=${`mcsh-forum-results${read.stale?' is-loading':''}`}>
          <${ThreadList} branding=${branding} threads=${data.items} showBoard />
        </div>
      `:null}
      <${Pager} page=${page} totalPages=${totalPagesOf(data)} onPage=${(n)=>apply({page:String(n)})} />
    <//>
  `;
}





const LATEST_FILTERS=[
{value:'latest',labelKey:'forum.latestAll'},
{value:'unanswered',labelKey:'forum.latestUnanswered'},
];
const LATEST_SORTS=THREAD_SORTS.filter((s)=>s.value!=='unanswered');
const LATEST_DEFAULTS={filter:'latest',sort:'active',kind:'',page:'1'};
const LATEST_ALLOWED={
filter:LATEST_FILTERS.map((f)=>f.value),
sort:LATEST_SORTS.map((s)=>s.value),
kind:BOARD_FILTER_ALLOWED.kind,
};

export function ForumLatestPage(){
const branding=useBranding();
const{viewer}=useForumViewer();
const base=forumBase(branding);
const[filters,setFilters]=useState(()=>readUrlFilters(LATEST_DEFAULTS,LATEST_ALLOWED));
const page=Math.max(1,Number(filters.page)||1);
const unanswered=filters.filter==='unanswered';
const read=useKeptResource(
`forum:latest:${filters.filter}:${filters.sort}:${filters.kind}:${page}`,
()=>forumApi.threads({filter:filters.filter,sort:filters.sort,kind:filters.kind,page,page_size:PAGE_SIZE}),
);
const data=read.data;
const error=read.error;

useEffect(()=>{
const onPop=()=>setFilters(readUrlFilters(LATEST_DEFAULTS,LATEST_ALLOWED));
window.addEventListener('popstate',onPop);
return()=>window.removeEventListener('popstate',onPop);
},[]);

useEffect(()=>{
setDocumentMeta({
title:buildTitle(unanswered?t('forum.openQuestions'):t('forum.recentThreads'),t('forum.forum')),
robots:'noindex, follow',
});
},[unanswered]);

function apply(next){
const merged={...filters,...next};
if(!('page'in next))merged.page='1';
setFilters(merged);
navigate(`${base}/latest${urlFiltersToSearch(LATEST_DEFAULTS,merged)}`);
}

const title=unanswered?t('forum.openQuestions'):t('forum.recentThreads');
return html`
    <${CommunityPageFrame}
      branding=${branding}
      active="forum"
      trail=${[forumTrailRoot(branding),{label:title}]}
      title=${title}
      pageClass="mcsh-forum-latest-page"
      ownHeading
      showTrail
      subnavAside=${html`<${ForumActions} branding=${branding} viewer=${viewer} />`}
    >
      <header class="mcsh-forum-board-head">
        <span class="mcsh-forum-board-icon" aria-hidden="true"><${Icon} name=${unanswered?'help-circle':'activity'} size=${26} /></span>
        <div class="mcsh-forum-board-head-text">
          <h1>${title}</h1>
          <p>${unanswered?t('forum.openQuestionsLede'):t('forum.recentThreadsLede')}</p>
        </div>
        <div class="mcsh-forum-board-head-stats">
          ${data
?html`<span><strong>${data.total.toLocaleString()}</strong> ${t('forum.statThreads')}</span>`
:html`<span aria-hidden="true">&nbsp;</span>`}
        </div>
      </header>
      <div class="mcsh-forum-toolbar">
        <${SortTabs} options=${LATEST_FILTERS} value=${filters.filter} onChange=${(filter)=>apply({filter})} label=${t('forum.filterThreads')} />
        <div class="mcsh-forum-toolbar-right">
          <span class=${`mcsh-forum-kind-slot${unanswered?' is-off':''}`} inert=${unanswered}>
            <${Select}
              class="mcsh-forum-kind-select"
              value=${filters.kind}
              options=${kindOptions()}
              aria-label=${t('forum.filterByType')}
              onChange=${(kind)=>apply({kind})}
            />
          </span>
          <${SortTabs} options=${LATEST_SORTS} value=${filters.sort} onChange=${(sort)=>apply({sort})} label=${t('forum.sortThreads')} />
        </div>
      </div>
      <${ErrorBox} error=${error} />
      ${read.loading?html`<${SkeletonRows} rows=${6} height="6.2rem" panel=${false} />`:null}
      ${data&&data.items.length===0?html`
        <${ForumEmpty} icon=${unanswered?'check-circle':'message-circle'}
          title=${unanswered?t('forum.everythingAnsweredTitle'):t('forum.noThreadsYet')}>
          ${unanswered?t('forum.everythingAnsweredBody'):t('forum.noThreadsHereYetBody')}
        <//>
      `:null}
      ${data?.items?.length?html`
        <div class=${`mcsh-forum-results${read.stale?' is-loading':''}`}>
          <${ThreadList} branding=${branding} threads=${data.items} showBoard />
        </div>
      `:null}
      <${Pager} page=${page} totalPages=${totalPagesOf(data)} onPage=${(n)=>apply({page:String(n)})} />
    <//>
  `;
}





function VoteColumn({post,canVote,downvotes,onVote}){
const mine=post.your_vote||0;
return html`
    <div class="mcsh-forum-votes">
      <button
        type="button"
        class=${`mcsh-forum-vote${mine>0?' is-on':''}`}
        aria-label=${t('forum.upvote')}
        title=${t('forum.upvote')}
        aria-pressed=${mine>0}
        disabled=${!canVote}
        onClick=${()=>onVote(mine>0?0:1)}
      ><${Icon} name="arrow-big-up" size=${18} /></button>
      <span class=${`mcsh-forum-score${post.vote_score>0?' is-positive':''}${post.vote_score<0?' is-negative':''}`}
        title=${count('forum.votesCount',post.vote_score)}>${post.vote_score}</span>
      ${downvotes!==false?html`
        <button
          type="button"
          class=${`mcsh-forum-vote mcsh-forum-vote--down${mine<0?' is-on':''}`}
          aria-label=${t('forum.downvote')}
          title=${t('forum.downvote')}
          aria-pressed=${mine<0}
          disabled=${!canVote}
          onClick=${()=>onVote(mine<0?0:-1)}
        ><${Icon} name="arrow-big-down" size=${18} /></button>
      `:null}
    </div>
  `;
}

function ReactionBar({post,reactions,canReact,onReact}){
const[open,setOpen]=useState(false);
const wrap=useRef(null);
const entries=Object.entries(post.reactions||{});

useEffect(()=>{
if(!open)return undefined;
const onDown=(e)=>{if(!wrap.current?.contains(e.target))setOpen(false);};
const onKey=(e)=>{if(e.key==='Escape')setOpen(false);};
document.addEventListener('pointerdown',onDown);
document.addEventListener('keydown',onKey);
return()=>{
document.removeEventListener('pointerdown',onDown);
document.removeEventListener('keydown',onKey);
};
},[open]);

if(!entries.length&&!canReact)return null;
return html`
    <div class="mcsh-forum-reactions">
      ${entries.map(([kind,info])=>html`
        <button
          key=${kind}
          type="button"
          class=${`mcsh-forum-reaction${info.reacted?' is-on':''}`}
          disabled=${!canReact}
          title=${reactionName(kind)}
          aria-label=${`${reactionName(kind)} · ${info.count}`}
          aria-pressed=${info.reacted}
          onClick=${()=>onReact(kind)}
        ><${ReactionGlyph} kind=${kind} /> ${info.count}</button>
      `)}
      ${canReact?html`
        <div class="mcsh-forum-reaction-picker" ref=${wrap}>
          <button type="button" class="mcsh-forum-reaction mcsh-forum-reaction--add"
            aria-label=${t('forum.addReaction')} title=${t('forum.addReaction')}
            aria-expanded=${open} aria-haspopup="menu" onClick=${()=>setOpen(!open)}>
            <${Icon} name="plus" size=${13} />
          </button>
          ${open?html`
            <div class="mcsh-forum-reaction-menu" role="menu">
              ${reactions.map((kind)=>html`
                <button key=${kind} type="button" role="menuitem" title=${reactionName(kind)} aria-label=${reactionName(kind)}
                  class=${post.reactions?.[kind]?.reacted?'is-on':''}
                  onClick=${()=>{setOpen(false);onReact(kind);}}><${ReactionGlyph} kind=${kind} size="lg" /></button>
              `)}
            </div>
          `:null}
        </div>
      `:null}
    </div>
  `;
}

function descendants(post){
return(post.replies||[]).reduce((sum,child)=>sum+1+descendants(child),0);
}

function PostNode({branding,thread,post,viewer,config,depth,actions}){
const[replying,setReplying]=useState(false);
const[editing,setEditing]=useState(false);
const[collapsed,setCollapsed]=useState(false);
const canVote=viewer.authenticated&&config.voting_enabled!==false&&!post.deleted
&&!(viewer.handle&&post.author?.handle===viewer.handle);
const canReact=viewer.authenticated&&config.reactions_enabled!==false&&!post.deleted;
const isMine=Boolean(viewer.handle&&post.author?.handle===viewer.handle);
const canEdit=isMine&&!post.deleted&&!viewer.is_suspended;
const canDelete=!post.is_op&&!post.deleted&&(isMine||viewer.is_staff);
const canAcceptAnswer=viewer.can_mark_solution&&!post.is_op&&!post.deleted;
const canReply=viewer.can_reply&&config.nested_replies!==false&&!post.deleted;
const canQuote=viewer.can_reply&&!post.deleted;
const replies=post.replies||[];
const hidden=collapsed?descendants(post):0;

return html`
    <article
      id=${post.anchor}
      class=${[
'mcsh-forum-post',
post.is_solution?'is-solution':'',
post.is_op?'is-op':'',
post.deleted?'is-deleted':'',
post.is_staff_post?'is-staff':'',
].filter(Boolean).join(' ')}
      style=${depth>0?`--mcsh-forum-depth:${Math.min(depth,6)}`:undefined}
    >
      <${VoteColumn} post=${post} canVote=${canVote} downvotes=${config.downvotes_enabled!==false} onVote=${(value)=>actions.vote(post,value)} />
      <div class="mcsh-forum-post-main">
        <header class="mcsh-forum-post-head">
          <${Avatar} author=${post.author} size=${28} />
          <${AuthorLink} branding=${branding} author=${post.author} />
          <${RoleBadge} role=${post.author?.role} />
          ${post.is_op?html`<span class="mcsh-forum-op-badge">${t('forum.originalPoster')}</span>`:null}
          ${post.is_staff_post&&!post.is_op?html`<span class="mcsh-forum-op-badge mcsh-forum-op-badge--staff">${t('forum.staff')}</span>`:null}
          ${post.is_solution?html`<span class="mcsh-forum-answered"><${Icon} name="check-circle" size=${13} /> ${t('forum.acceptedAnswer')}</span>`:null}
          ${post.is_pinned?html`<span class="mcsh-forum-pin-badge"><${Icon} name="pin" size=${12} /> ${t('forum.pinned')}</span>`:null}
          <a class="mcsh-forum-post-time" href=${`#${post.anchor}`} title=${fmtWhen(post.created_at)}>
            <time dateTime=${post.created_at}>${fmtAge(post.created_at)}</time>
          </a>
        </header>
        ${editing?html`
          <${Composer}
            label=${t('forum.save')}
            submitIcon="check"
            placeholder=${t('forum.editYourPost')}
            maxChars=${config.max_body_chars||40000}
            initialValue=${post.body_markdown}
            autoFocus
            busy=${false}
            onCancel=${()=>setEditing(false)}
            onSubmit=${(value)=>{setEditing(false);actions.edit(post,value);}}
          />
        `:html`
          <div class="mcsh-forum-post-body" dir="auto" dangerouslySetInnerHTML=${{__html:post.body_html}}></div>
        `}
        ${post.edit_count>0&&!post.deleted?html`
          <p class="mcsh-forum-post-edited" title=${fmtWhen(post.last_edited_at)}>
            <${Icon} name="pencil" size=${11} />
            ${count('forum.editedTimes',post.edit_count)}
            ${post.edit_reason?html`: ${post.edit_reason}`:null}
          </p>
        `:null}
        <${ReactionBar}
          post=${post}
          reactions=${config.reactions||[]}
          canReact=${canReact}
          onReact=${(kind)=>actions.react(post,kind)}
        />
        <footer class="mcsh-forum-post-actions">
          ${canReply?html`
            <button type="button" class="mcsh-forum-link" onClick=${()=>setReplying(!replying)}>
              <${Icon} name="corner-up-left" size=${13} /> ${t('forum.reply')}
            </button>
          `:null}
          ${canQuote?html`
            <button type="button" class="mcsh-forum-link" onClick=${()=>actions.quote(post)}>
              <${Icon} name="quote" size=${13} /> ${t('forum.quote')}
            </button>
          `:null}
          ${canEdit?html`<button type="button" class="mcsh-forum-link" onClick=${()=>setEditing(!editing)}><${Icon} name="pencil" size=${13} /> ${t('forum.edit')}</button>`:null}
          ${canAcceptAnswer?html`
            <button type="button" class=${`mcsh-forum-link${post.is_solution?'':' mcsh-forum-link--accent'}`} onClick=${()=>actions.solution(post)}>
              <${Icon} name="check-circle" size=${13} /> ${post.is_solution?t('forum.unacceptAnswer'):t('forum.acceptAnswer')}
            </button>
          `:null}
          ${canDelete?html`<button type="button" class="mcsh-forum-link mcsh-forum-link--danger" onClick=${()=>actions.remove(post)}><${Icon} name="trash" size=${13} /> ${t('forum.delete')}</button>`:null}
          ${viewer.authenticated&&!post.deleted&&!isMine?html`
            <button type="button" class="mcsh-forum-link" onClick=${()=>actions.report(post)}><${Icon} name="flag" size=${13} /> ${t('forum.report')}</button>
          `:null}
          <button type="button" class="mcsh-forum-link" onClick=${()=>actions.copyLink(post)}>
            <${Icon} name="link" size=${13} /> ${t('forum.copyLink')}
          </button>
          ${replies.length?html`
            <button type="button" class="mcsh-forum-link mcsh-forum-link--collapse" aria-expanded=${!collapsed} onClick=${()=>setCollapsed(!collapsed)}>
              <${Icon} name=${collapsed?'chevron-down':'chevron-up'} size=${13} />
              ${collapsed?count('forum.showReplies',hidden):t('forum.hideReplies')}
            </button>
          `:null}
        </footer>
        ${replying?html`
          <${Composer}
            label=${t('forum.reply')}
            placeholder=${t('forum.replyTo',{who:post.author?.handle||t('forum.thisPost')})}
            maxChars=${config.max_body_chars||40000}
            draftKey=${`reply:${thread.id}:${post.id}`}
            autoFocus
            rows=${4}
            busy=${false}
            onCancel=${()=>setReplying(false)}
            onSubmit=${(value,reset)=>{actions.reply(post,value,()=>{reset();setReplying(false);});}}
          />
        `:null}
        ${replies.length&&!collapsed?html`
          <div class="mcsh-forum-replies">
            ${replies.map((child)=>html`
              <${PostNode}
                key=${child.id}
                branding=${branding}
                thread=${thread}
                post=${child}
                viewer=${viewer}
                config=${config}
                depth=${depth+1}
                actions=${actions}
              />
            `)}
          </div>
        `:null}
      </div>
    </article>
  `;
}


function TagsInput({value,onChange,max=6,suggestions=[]}){
const[draft,setDraft]=useState('');
const tags=value||[];
function add(raw){

const parts=String(raw||'').split(',').map((part)=>part.trim()).filter(Boolean);
if(!parts.length){setDraft('');return;}
const next=[...tags];
for(const part of parts){
if(next.length>=max)break;
if(next.some((tag)=>tag.toLowerCase()===part.toLowerCase()))continue;
next.push(part.slice(0,32));
}
if(next.length!==tags.length)onChange(next);
setDraft('');
}
function input(e){
const value=e.currentTarget.value;

if(value.includes(',')){
const pieces=value.split(',');
const rest=pieces.pop();
add(pieces.join(','));
setDraft(rest.trimStart());
return;
}
setDraft(value.trimStart());
}
function remove(tag){
onChange(tags.filter((entry)=>entry!==tag));
}
function keydown(e){
if(e.key==='Enter'){e.preventDefault();add(draft);}
if(e.key==='Backspace'&&!draft&&tags.length){e.preventDefault();remove(tags[tags.length-1]);}
}
const remaining=suggestions.filter((entry)=>!tags.some((tag)=>tag.toLowerCase()===entry.toLowerCase())).slice(0,8);
return html`
    <div class="mcsh-forum-tags-input">
      <div class=${`mcsh-input mcsh-forum-tags-field${tags.length>=max?' is-full':''}`} onClick=${(e)=>e.currentTarget.querySelector('input')?.focus()}>
        ${tags.map((tag)=>html`
          <span key=${tag} class="mcsh-forum-tag is-editable">
            ${tag}
            <button type="button" aria-label=${t('forum.removeTag',{tag})} onClick=${()=>remove(tag)}><${Icon} name="x" size=${11} /></button>
          </span>
        `)}
        ${tags.length<max?html`
          <input
            type="text"
            value=${draft}
            maxLength="32"
            placeholder=${tags.length?'':t('forum.tagsPlaceholder')}
            aria-label=${t('forum.tags')}
            onInput=${input}
            onKeyDown=${keydown}
            onBlur=${()=>add(draft)}
          />
        `:null}
      </div>
      <div class="mcsh-forum-tags-foot">
        <span class="mcsh-field-hint">${t('forum.tagsHint',{max})}</span>
        ${remaining.length?html`
          <span class="mcsh-forum-tag-suggestions">
            ${remaining.map((entry)=>html`
              <button key=${entry} type="button" class="mcsh-forum-tag" onClick=${()=>add(entry)}>+ ${entry}</button>
            `)}
          </span>
        `:null}
      </div>
    </div>
  `;
}

function ThreadEditDialog({thread,op,config,onClose,onSaved}){
const[title,setTitle]=useState(thread.title||'');
const[tags,setTags]=useState(thread.tags||[]);
const[body,setBody]=useState(op?.body_markdown||'');
const[reason,setReason]=useState('');
const[busy,setBusy]=useState(false);
const bodyRef=useRef(null);
const images=useImageInsert({textarea:bodyRef,purpose:'forum_image',update:setBody});
const maxBody=config.max_body_chars||40000;
const changed=title.trim()!==thread.title||body!==(op?.body_markdown||'')
||JSON.stringify(tags)!==JSON.stringify(thread.tags||[]);

async function save(){
if(images.busy)return;
setBusy(true);
try{
const patch={tags};
if(title.trim()!==thread.title)patch.title=title.trim();
if(body!==(op?.body_markdown||''))patch.body_markdown=body;
if(reason.trim())patch.edit_reason=reason.trim();
await forumApi.updateThread(thread.id,patch);
showToast(t('forum.threadUpdated'),'ok');
onSaved();
}catch(err){
showToast(formatApiError(err),'error');
}finally{
setBusy(false);
}
}

return html`
    <${Modal}
      title=${t('forum.editThread')}
      onClose=${onClose}
      footer=${html`
        <button type="button" class="mcsh-btn mcsh-btn-ghost" onClick=${onClose}>${t('forum.cancel')}</button>
        <button type="button" class="mcsh-btn mcsh-btn-accent" disabled=${busy||images.busy||!changed||title.trim().length<3||!body.trim()} onClick=${save}>
          ${busy?t('forum.saving'):images.busy?t('images.uploadingImages'):t('forum.saveChanges')}
        </button>
      `}
    >
      <div class="mcsh-forum-dialog-form">
        <${EditorField} label=${t('forum.title')}>
          <input class="mcsh-input" maxLength="200" value=${title} onInput=${(e)=>setTitle(e.currentTarget.value)} />
          <${EditorCounter} used=${title.length} max=${200} />
        <//>
        <${EditorField} label=${t('forum.post')}>
          <textarea dir="auto" ref=${bodyRef} class=${`mcsh-textarea${images.over?' is-drop-over':''}`} rows="10" maxLength=${maxBody}
            value=${body} onInput=${(e)=>setBody(e.currentTarget.value)} ...${images.bind}></textarea>
          ${images.enabled?html`
            <span class="mcsh-image-field-foot">
              <span class="mcsh-image-tools"><${ImageToolButton} onOpen=${images.open} /></span>
              <${EditorCounter} used=${body.length} max=${maxBody} />
            </span>
          `:html`<${EditorCounter} used=${body.length} max=${maxBody} />`}
        <//>
        <${FieldGroup} label=${t('forum.tags')}>
          <${TagsInput} value=${tags} onChange=${setTags} max=${config.max_tags||6} />
        <//>
        <${EditorField} label=${t('forum.editReason')} hint=${t('forum.editReasonHint')}>
          <input class="mcsh-input" maxLength="300" value=${reason} onInput=${(e)=>setReason(e.currentTarget.value)} />
        <//>
      </div>
      ${images.dialog}
    <//>
  `;
}


function ModerateThreadDialog({thread,onClose,onSaved}){
const[boards,setBoards]=useState([]);
const[board,setBoard]=useState(thread.category?.slug||'');
const[duplicate,setDuplicate]=useState('');
const[busy,setBusy]=useState(false);

useEffect(()=>{
let alive=true;
forumApi.index().then((res)=>{if(alive)setBoards(res.boards||[]);}).catch(()=>{});
return()=>{alive=false;};
},[]);

function parseDuplicate(raw){
const text=String(raw||'').trim();
if(!text)return null;
if(/^\d+$/.test(text))return Number(text);
return Number.NaN;
}

async function save(){
const patch={};
if(board&&board!==thread.category?.slug)patch.category_slug=board;
const dup=parseDuplicate(duplicate);
if(dup!==null){
if(Number.isNaN(dup)){showToast(t('forum.duplicateIdInvalid'),'error');return;}
patch.duplicate_of_thread_id=dup;
}
if(!Object.keys(patch).length){onClose();return;}
setBusy(true);
try{
await forumApi.setFlags(thread.id,patch);
showToast(t('forum.threadUpdated'),'ok');
onSaved();
}catch(err){
showToast(formatApiError(err),'error');
}finally{
setBusy(false);
}
}

return html`
    <${Modal}
      title=${t('forum.moderateThread')}
      onClose=${onClose}
      footer=${html`
        <button type="button" class="mcsh-btn mcsh-btn-ghost" onClick=${onClose}>${t('forum.cancel')}</button>
        <button type="button" class="mcsh-btn mcsh-btn-accent" disabled=${busy} onClick=${save}>${busy?t('forum.saving'):t('forum.apply')}</button>
      `}
    >
      <div class="mcsh-forum-dialog-form">
        <${EditorField} label=${t('forum.moveToBoard')}>
          <${Select} value=${board} options=${boards.map((b)=>({value:b.slug,label:b.name}))} onChange=${setBoard} />
        <//>
        <${EditorField} label=${t('forum.duplicateOf')} hint=${t('forum.duplicateOfHint')}>
          <input class="mcsh-input" inputmode="numeric" maxlength="20" value=${duplicate} placeholder=${t('forum.duplicateOfPlaceholder')} onInput=${(e)=>setDuplicate(e.currentTarget.value)} />
        <//>
      </div>
    <//>
  `;
}


function ThreadMenu({items}){
const[open,setOpen]=useState(false);
const wrap=useRef(null);
useEffect(()=>{
if(!open)return undefined;
const onDown=(e)=>{if(!wrap.current?.contains(e.target))setOpen(false);};
const onKey=(e)=>{if(e.key==='Escape')setOpen(false);};
document.addEventListener('pointerdown',onDown);
document.addEventListener('keydown',onKey);
return()=>{
document.removeEventListener('pointerdown',onDown);
document.removeEventListener('keydown',onKey);
};
},[open]);
const visible=items.filter(Boolean);
if(!visible.length)return null;
return html`
    <div class="mcsh-forum-menu" ref=${wrap}>
      <button type="button" class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm mcsh-forum-menu-btn" aria-haspopup="menu" aria-expanded=${open}
        aria-label=${t('forum.moreActions')} title=${t('forum.moreActions')} onClick=${()=>setOpen(!open)}>
        <${Icon} name="more-horizontal" size=${16} />
      </button>
      ${open?html`
        <div class="mcsh-forum-menu-list" role="menu">
          ${visible.map((item)=>html`
            <button key=${item.label} type="button" role="menuitem" class=${`mcsh-forum-menu-item${item.danger?' is-danger':''}`}
              onClick=${()=>{setOpen(false);item.onClick();}}>
              <${Icon} name=${item.icon} size=${14} /> ${item.label}
            </button>
          `)}
        </div>
      `:null}
    </div>
  `;
}

function ThreadFacts({thread}){
return html`
    <dl class="mcsh-forum-facts">
      <div><dt>${t('forum.type')}</dt><dd><${KindBadge} kind=${thread.kind} /></dd></div>
      <div><dt>${t('forum.started')}</dt><dd title=${fmtWhen(thread.created_at)}>${fmtAge(thread.created_at)}</dd></div>
      <div><dt>${t('forum.lastReply')}</dt><dd title=${fmtWhen(thread.last_post_at)}>${fmtAge(thread.last_post_at||thread.created_at)}</dd></div>
      <div><dt>${t('forum.replies')}</dt><dd>${thread.reply_count}</dd></div>
      <div><dt>${t('forum.participants')}</dt><dd>${thread.participant_count}</dd></div>
      <div><dt>${t('forum.views')}</dt><dd>${thread.view_count}</dd></div>
    </dl>
  `;
}


function ThreadWait(){
return html`
    <div class="mcsh-forum-layout mcsh-forum-layout--thread" aria-hidden="true">
      <div class="mcsh-forum-main">
        <div class="mcsh-skel mcsh-forum-wait mcsh-forum-wait--head"></div>
        <div class="mcsh-skel mcsh-forum-wait mcsh-forum-wait--post"></div>
        <div class="mcsh-skel mcsh-forum-wait mcsh-forum-wait--posts"></div>
        <div class=${`mcsh-skel mcsh-forum-wait mcsh-forum-wait--${isLoggedIn()?'reply':'gate'}`}></div>
      </div>
      <aside class="mcsh-forum-side">
        <div class="mcsh-skel mcsh-forum-wait mcsh-forum-wait--widget"></div>
        <div class="mcsh-skel mcsh-forum-wait mcsh-forum-wait--side"></div>
      </aside>
    </div>
  `;
}

export function ForumThreadPage({boardSlug,threadSlug}){
const branding=useBranding();
const{viewer:chromeViewer}=useForumViewer();
const base=forumBase(branding);
const config=forumConfig(branding);
const[sort,setSort]=useState('best');


const read=useKeptResource(
`forum:thread:${boardSlug}:${threadSlug}:${sort}`,
()=>forumApi.thread(boardSlug,threadSlug,{sort}),
{scope:`${boardSlug}/${threadSlug}`},
);
const data=read.data;
const error=data?'':read.error;
const setData=read.setData;
const reloadRef=useRef(read.reload);
reloadRef.current=read.reload;
const[busy,setBusy]=useState(false);
const[reportTarget,setReportTarget]=useState(null);
const[editing,setEditing]=useState(false);
const[moderating,setModerating]=useState(false);
const[insert,setInsert]=useState(null);
const{confirm:confirmDialog,modal:confirmModal}=useConfirm();

const load=useCallback(()=>reloadRef.current(),[]);


useEffect(()=>{
if(!data||!window.location.hash)return;
const node=document.getElementById(window.location.hash.slice(1));
if(node)requestAnimationFrame(()=>node.scrollIntoView({block:'start'}));
},[data?.thread?.id]);

useEffect(()=>{
if(!data?.thread)return;
setDocumentMeta({
title:buildTitle(data.thread.title,data.thread.category?.name||t('forum.forum')),
description:data.thread.excerpt
||t('forum.threadDescription',{board:data.thread.category?.name||t('forum.forum'),brand:brandName(branding)}),
});
},[data,branding]);

const patchPost=useCallback((postId,updater)=>{
setData((current)=>{
if(!current)return current;
const walk=(list)=>list.map((entry)=>{
const next=entry.id===postId?updater(entry):entry;
return next.replies?.length?{...next,replies:walk(next.replies)}:next;
});
return{...current,posts:walk(current.posts||[])};
});
},[]);

const actions=useMemo(()=>({
async vote(post,value){
const before={vote_score:post.vote_score,your_vote:post.your_vote||0,upvotes:post.upvotes,downvotes:post.downvotes};
const delta=value-before.your_vote;
patchPost(post.id,(p)=>({...p,your_vote:value,vote_score:p.vote_score+delta}));
try{
const res=await forumApi.vote(post.id,value);
patchPost(post.id,(p)=>({...p,vote_score:res.vote_score,upvotes:res.upvotes,downvotes:res.downvotes,your_vote:res.your_vote}));
}catch(err){
patchPost(post.id,(p)=>({...p,...before}));
showToast(formatApiError(err),'error');
}
},
async react(post,kind){
const before=post.reactions||{};
const entry=before[kind]||{count:0,reacted:false};
const next={...before};
const toggled={count:entry.count+(entry.reacted?-1:1),reacted:!entry.reacted};
if(toggled.count<=0)delete next[kind];else next[kind]=toggled;
patchPost(post.id,(p)=>({...p,reactions:next}));
try{
const res=await forumApi.react(post.id,kind);
patchPost(post.id,(p)=>({...p,reactions:res.reactions||{}}));
}catch(err){
patchPost(post.id,(p)=>({...p,reactions:before}));
showToast(formatApiError(err),'error');
}
},
async reply(post,body,done){
setBusy(true);
try{
await forumApi.reply(data.thread.id,{body_markdown:body,parent_post_id:post.id});
done?.();
await load();
showToast(t('forum.replyPosted'),'ok');
}catch(err){showToast(formatApiError(err),'error');}finally{setBusy(false);}
},
async edit(post,body){
try{
await forumApi.updatePost(post.id,{body_markdown:body});
await load();
}catch(err){showToast(formatApiError(err),'error');}
},
async remove(post){
const ok=await confirmDialog({
title:t('forum.deletePost'),
body:html`<p>${t('forum.deleteThisPost')}</p>`,
confirmLabel:t('forum.delete'),
cancelLabel:t('forum.cancel'),
danger:true,
});
if(!ok)return;
try{
await forumApi.deletePost(post.id);
await load();
}catch(err){showToast(formatApiError(err),'error');}
},
async solution(post){
try{
if(post.is_solution)await forumApi.clearSolution(data.thread.id);
else await forumApi.markSolution(data.thread.id,post.id);
await load();
showToast(post.is_solution?t('forum.answerCleared'):t('forum.answerAccepted'),'ok');
}catch(err){showToast(formatApiError(err),'error');}
},
quote(post){
setInsert({text:quoteMarkdown(post),at:Date.now()});
},
async copyLink(post){
const url=`${window.location.origin}${data.thread.url}#${post.anchor}`;
try{
await navigator.clipboard.writeText(url);
share({method:'copy_link',contentType:'forum_post',itemId:post.id});
showToast(t('forum.linkCopied'),'ok');
}catch{
showToast(t('forum.couldNotCopyLink'),'error');
}
},
report(post){setReportTarget({postId:post.id,label:post.author?.handle});},
}),[data,load,patchPost,confirmDialog]);

async function submitReport(category,reason){
try{
await forumApi.report({postId:reportTarget.postId,threadId:reportTarget.threadId,category,reason});
showToast(t('forum.thanksAModeratorWillTake'),'ok');
}catch(err){
showToast(formatApiError(err),'error');
}finally{
setReportTarget(null);
}
}

async function submitTopLevel(body,reset){
setBusy(true);
try{
const res=await forumApi.reply(data.thread.id,{body_markdown:body});
reset();
await load();
showToast(t('forum.replyPosted'),'ok');
if(res?.anchor)requestAnimationFrame(()=>document.getElementById(res.anchor)?.scrollIntoView({block:'center'}));
}catch(err){
showToast(formatApiError(err),'error');
}finally{
setBusy(false);
}
}

async function toggleFollow(){
const was=Boolean(data.viewer.subscribed);
setData((current)=>({...current,viewer:{...current.viewer,subscribed:!was}}));
try{
const res=await forumApi.toggleSubscription(data.thread.id);
setData((current)=>({...current,viewer:{...current.viewer,subscribed:Boolean(res.subscribed)}}));
showToast(res.subscribed?t('forum.followingThisThread'):t('forum.unfollowed'),'ok');
invalidateForumViewer({keep:true});
}catch(err){
setData((current)=>({...current,viewer:{...current.viewer,subscribed:was}}));
showToast(formatApiError(err),'error');
}
}

async function bump(){
try{
await forumApi.bump(data.thread.id);
showToast(t('forum.threadBumped'),'ok');
await load();
}catch(err){showToast(formatApiError(err),'error');}
}

async function setFlag(patch){
try{
await forumApi.setFlags(data.thread.id,patch);
await load();
}catch(err){showToast(formatApiError(err),'error');}
}

async function deleteThread(){
const ok=await confirmDialog({
title:t('forum.deleteThread'),
body:html`<p>${t('forum.deleteThreadBody')}</p>`,
confirmLabel:t('forum.delete'),
cancelLabel:t('forum.cancel'),
danger:true,
});
if(!ok)return;
try{
await forumApi.deleteThread(data.thread.id);
showToast(t('forum.threadDeleted'),'ok');
navigate(data.thread.category?.url||base);
}catch(err){showToast(formatApiError(err),'error');}
}

if(error){
return html`
      <${CommunityPageFrame} branding=${branding} active="forum" title=${t('forum.thread')}
        subnavAside=${html`<${ForumActions} branding=${branding} viewer=${chromeViewer} />`}>
        <${ForumEmpty} icon="alert-triangle" title=${t('forum.threadUnavailableTitle')}
          action=${html`<a class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm" href=${base} onClick=${go(base)}>${t('forum.backToForum')}</a>`}>
          ${error}
        <//>
      <//>
    `;
}
if(!data){
return html`
      <${CommunityPageFrame} branding=${branding} active="forum" title=${t('forum.thread')}
        subnavAside=${html`<${ForumActions} branding=${branding} viewer=${chromeViewer} />`}>
        <${ThreadWait} />
      <//>
    `;
}

const{thread,viewer}=data;
const replyLocked=Boolean(thread.is_locked||thread.category?.is_locked);
const op=(data.posts||[]).find((post)=>post.is_op)||null;
const solutionAnchor=thread.solution_post_id?`#post-${thread.solution_post_id}`:null;
const menuItems=[
viewer.can_edit_thread&&{icon:'pencil',label:t('forum.editThread'),onClick:()=>setEditing(true)},
viewer.can_moderate&&{icon:'pin',label:thread.is_sticky?t('forum.unpin'):t('forum.pin'),onClick:()=>setFlag({is_sticky:!thread.is_sticky})},
viewer.can_moderate&&{icon:'lock',label:thread.is_locked?t('forum.unlock'):t('forum.lock'),onClick:()=>setFlag({is_locked:!thread.is_locked})},
viewer.can_moderate&&{icon:'folder-input',label:t('forum.moveOrMarkDuplicate'),onClick:()=>setModerating(true)},
viewer.authenticated&&!viewer.is_author&&{icon:'flag',label:t('forum.reportThread'),onClick:()=>setReportTarget({threadId:thread.id})},
viewer.can_delete_thread&&{icon:'trash',label:t('forum.deleteThread'),danger:true,onClick:deleteThread},
];

return html`
    <${CommunityPageFrame}
      branding=${branding}
      active="forum"
      trail=${[
forumTrailRoot(branding),
{label:thread.category?.name||t('forum.board'),href:thread.category?.url},
{label:thread.title},
]}
      title=${thread.title}
      pageClass="mcsh-forum-thread-page"
      ownHeading
      showTrail
      subnavAside=${html`<${ForumActions} branding=${branding} viewer=${chromeViewer} boardSlug=${thread.category?.is_locked?null:thread.category?.slug} />`}
    >
      <div class="mcsh-forum-layout mcsh-forum-layout--thread">
        <div class="mcsh-forum-main">
          <${RetiredBoardNotice} branding=${branding} board=${thread.category} />
          <header class="mcsh-forum-thread-head">
            <div class="mcsh-forum-thread-badges">
              <${KindBadge} kind=${thread.kind} />
              ${thread.is_sticky?html`<span class="mcsh-forum-status-badge"><${Icon} name="pin" size=${12} /> ${t('forum.pinned')}</span>`:null}
              ${thread.is_locked?html`<span class="mcsh-forum-status-badge"><${Icon} name="lock" size=${12} /> ${t('forum.locked')}</span>`:null}
              ${thread.has_solution?html`<span class="mcsh-forum-status-badge is-answered"><${Icon} name="check-circle" size=${12} /> ${t('forum.answered')}</span>`:null}
              ${viewer.subscribed?html`<span class="mcsh-forum-status-badge is-following"><${Icon} name="bell" size=${12} /> ${t('forum.following')}</span>`:null}
            </div>
            <h1 dir="auto">${thread.title}</h1>
            <div class="mcsh-forum-thread-head-meta">
              <${Avatar} author=${thread.author} size=${24} />
              <${AuthorLink} branding=${branding} author=${thread.author} />
              <${RoleBadge} role=${thread.author?.role} />
              <span class="mcsh-forum-meta-sep" aria-hidden="true">·</span>
              <time dateTime=${thread.created_at} title=${fmtWhen(thread.created_at)}>${fmtAge(thread.created_at)}</time>
              <span class="mcsh-forum-meta-sep" aria-hidden="true">·</span>
              <span>${count('forum.repliesCount',thread.reply_count)}</span>
              <span class="mcsh-forum-meta-sep" aria-hidden="true">·</span>
              <span>${count('forum.viewsCount',thread.view_count)}</span>
              ${thread.tags?.length?html`
                <span class="mcsh-forum-thread-tags">
                  ${thread.tags.map((tag)=>html`<${TagChip} key=${tag} branding=${branding} tag=${tag} />`)}
                </span>
              `:null}
            </div>
            <div class="mcsh-forum-thread-head-actions">
              <${SortTabs} options=${POST_SORTS} value=${sort} onChange=${setSort} label=${t('forum.sortReplies')} />
              <div class="mcsh-forum-thread-head-buttons">
                ${solutionAnchor?html`
                  <a class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm mcsh-forum-jump" href=${solutionAnchor}
                    onClick=${(e)=>{e.preventDefault();document.getElementById(solutionAnchor.slice(1))?.scrollIntoView({block:'start',behavior:'smooth'});}}>
                    <${Icon} name="check-circle" size=${14} /> ${t('forum.jumpToAnswer')}
                  </a>
                `:null}
                ${viewer.authenticated?html`
                  <button type="button" class=${`mcsh-btn mcsh-btn--sm ${viewer.subscribed?'mcsh-btn-outline':'mcsh-btn-ghost'}`} aria-pressed=${viewer.subscribed} onClick=${toggleFollow}>
                    <${Icon} name=${viewer.subscribed?'bell-off':'bell'} size=${14} /> ${viewer.subscribed?t('forum.unfollow'):t('forum.follow')}
                  </button>
                `:null}
                ${viewer.can_bump?html`
                  <button type="button" class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm" title=${t('forum.bumpHint')} onClick=${bump}>
                    <${Icon} name="arrow-up-right" size=${14} /> ${t('forum.bump')}
                  </button>
                `:null}
                <${ThreadMenu} items=${menuItems} />
              </div>
            </div>
          </header>

          <div class=${`mcsh-forum-posts${read.stale?' is-loading':''}`}>
            ${(data.posts||[]).map((post)=>html`
              <${PostNode}
                key=${post.id}
                branding=${branding}
                thread=${thread}
                post=${post}
                viewer=${viewer}
                config=${config}
                depth=${0}
                actions=${actions}
              />
            `)}
          </div>

          ${viewer.can_reply?html`
            <section class="mcsh-forum-reply-box" id="reply">
              <${SectionHead} title=${t('forum.addAReply')} />
              <${Composer}
                label=${t('forum.postReply')}
                placeholder=${thread.kind==='question'?t('forum.shareWhatYouKnow'):t('forum.joinTheConversation')}
                maxChars=${config.max_body_chars||40000}
                draftKey=${`thread:${thread.id}`}
                insert=${insert}
                busy=${busy}
                onSubmit=${submitTopLevel}
              />
            </section>
          `:html`
            <div class="mcsh-forum-reply-gate">
              <${Icon} name=${replyLocked?'lock':(viewer.is_suspended?'ban':'user')} size=${18} />
              <p>
                ${replyLocked
?t('forum.thisThreadIsLocked')
:(viewer.is_suspended?t('forum.yourAccessIsSuspended'):t('forum.signInToJoinThe'))}
              </p>
              ${!viewer.authenticated?html`<a class="mcsh-btn mcsh-btn-accent mcsh-btn--sm" href="/login" onClick=${go('/login')}>${t('forum.signIn')}</a>`:null}
            </div>
          `}
        </div>

        <aside class="mcsh-forum-side">
          <${Widget} title=${t('forum.aboutThisThread')}>
            <${ThreadFacts} thread=${thread} />
          <//>
          ${data.related?.length?html`
            <${Widget} title=${t('forum.relatedThreads')}>
              <ul class="mcsh-forum-widget-list">
                ${data.related.map((item)=>html`
                  <li key=${item.id}>
                    <a href=${item.url} onClick=${go(item.url)}>
                      <span class="mcsh-forum-widget-title" dir="auto">
                        ${item.has_solution?html`<${Icon} name="check-circle" size=${12} /> `:null}${item.title}
                      </span>
                      <span class="mcsh-forum-widget-meta">${count('forum.repliesCount',item.reply_count)} · ${fmtAge(item.last_post_at||item.created_at)}</span>
                    </a>
                  </li>
                `)}
              </ul>
            <//>
          `:null}
        </aside>
      </div>

      <${ReportDialog} target=${reportTarget} onClose=${()=>setReportTarget(null)} onSubmit=${submitReport} />
      ${editing?html`<${ThreadEditDialog} thread=${thread} op=${op} config=${config} onClose=${()=>setEditing(false)} onSaved=${()=>{setEditing(false);load();}} />`:null}
      ${moderating?html`<${ModerateThreadDialog} thread=${thread} onClose=${()=>setModerating(false)} onSaved=${async()=>{
setModerating(false);

try{
const fresh=await forumApi.thread(boardSlug,threadSlug,{sort});
setData(fresh);
}catch{
navigate(base);
}
}} />`:null}
      ${confirmModal}
    <//>
  `;
}





const SIMILAR_MIN_CHARS=8;
const NEW_THREAD_DRAFT='new-thread';

function useSimilarThreads(title){
const[items,setItems]=useState([]);
const[searching,setSearching]=useState(false);
useEffect(()=>{
const q=title.trim();
if(q.length<SIMILAR_MIN_CHARS){setItems([]);return undefined;}
let alive=true;
setSearching(true);
const timer=setTimeout(()=>{
forumApi.search({q:q.slice(0,120),scope:'threads',page_size:5})
.then((res)=>{if(alive)setItems(res.items||[]);})
.catch(()=>{if(alive)setItems([]);})
.finally(()=>{if(alive)setSearching(false);});
},450);
return()=>{alive=false;clearTimeout(timer);};
},[title]);
return{items,searching};
}

export function ForumNewThreadPage(){
const branding=useBranding();
const{viewer}=useForumViewer();
const base=forumBase(branding);
const config=forumConfig(branding);


const indexRead=useResource(FORUM_INDEX.key,FORUM_INDEX.load,{words:(err)=>formatApiError(err)});
const forumIndex=indexRead.data||readCommunity(communityKeys.forum);
const boards=useMemo(
()=>(forumIndex?.boards||[]).filter((b)=>!b.is_locked&&(!b.post_min_role||b.post_min_role==='member'||viewer?.is_staff)),
[forumIndex,viewer?.is_staff],
);
const suggestedTags=useMemo(()=>(forumIndex?.tags||[]).map((entry)=>entry.tag),[forumIndex]);
const[pickedBoard,setPickedBoard]=useState('');
const setBoard=setPickedBoard;
const wantedBoard=new URLSearchParams(window.location.search).get('board');
const board=boards.some((b)=>b.slug===pickedBoard)
?pickedBoard
:((boards.find((b)=>b.slug===wantedBoard)||boards[0])?.slug||'');
const[kind,setKind]=useState('question');
const[title,setTitle]=useState('');
const[tags,setTags]=useState([]);
const[busy,setBusy]=useState(false);
const[submitError,setError]=useState('');
const error=submitError||(forumIndex?'':indexRead.error);
const{items:similar,searching}=useSimilarThreads(title);

useEffect(()=>{
setDocumentMeta({title:buildTitle(t('forum.newThread'),t('forum.forum')),robots:'noindex, nofollow'});
},[]);

async function submit(body,reset){
setBusy(true);
setError('');
try{
const res=await forumApi.createThread({
category_slug:board,
title:title.trim(),
body_markdown:body,
kind,
tags,
});
reset();
showToast(t('forum.threadPosted'),'ok');
navigate(res.url);
}catch(err){
setError(formatApiError(err));
}finally{
setBusy(false);
}
}

const selectedBoard=boards.find((b)=>b.slug===board);
return html`
    <${CommunityPageFrame}
      branding=${branding}
      active="forum"
      trail=${[forumTrailRoot(branding),{label:t('forum.newThread')}]}
      title=${t('forum.startAThread')}
      lede=${t('forum.sayWhatYouTriedAnd')}
      pageClass="mcsh-forum-new-page"
      showTrail
    >
      <div class="mcsh-forum-layout mcsh-forum-layout--compose">
        <div class="mcsh-forum-main">
          <${ErrorBox} error=${error} />
          <div class="mcsh-forum-form">
            <${FieldGroup} label=${t('forum.type')}>
              <div class="mcsh-forum-kind-picker" role="radiogroup" aria-label=${t('forum.type')}>
                ${THREAD_KINDS.map((entry)=>html`
                  <button
                    key=${entry.value}
                    type="button"
                    role="radio"
                    aria-checked=${kind===entry.value}
                    class=${`mcsh-forum-kind-option${kind===entry.value?' is-active':''}`}
                    onClick=${()=>setKind(entry.value)}
                  >
                    <${Icon} name=${entry.icon} size=${18} />
                    <span class="mcsh-forum-kind-option-text">
                      <strong>${t(entry.labelKey)}</strong>
                      <span>${t(entry.blurbKey)}</span>
                    </span>
                  </button>
                `)}
              </div>
            <//>
            <${EditorField} label=${t('forum.board')} hint=${selectedBoard?.description||'\u00a0'}>
              <${Select}
                value=${board}
                options=${boards.map((b)=>({value:b.slug,label:b.name}))}
                onChange=${setBoard}
                placeholder=${t('forum.chooseABoard')}
              />
            <//>
            <${EditorField} label=${t('forum.title')} hint=${t('forum.titleHint')}>
              <input class="mcsh-input mcsh-forum-title-input" maxLength="200" required value=${title}
                onInput=${(e)=>setTitle(e.currentTarget.value)}
                placeholder=${t('forum.paper121RunsOut')} />
              <${EditorCounter} used=${title.length} max=${200} />
            <//>
            <${FieldGroup} label=${t('forum.post')}>
              <${Composer}
                label=${t('forum.postThread')}
                placeholder=${t('forum.markdownIsSupportedPasteLogs')}
                maxChars=${config.max_body_chars||40000}
                draftKey=${NEW_THREAD_DRAFT}
                rows=${12}
                busy=${busy}
                disabled=${!board||title.trim().length<3}
                onSubmit=${submit}
                onCancel=${()=>navigate(base)}
              />
            <//>
            <${FieldGroup} label=${t('forum.tags')}>
              <${TagsInput} value=${tags} onChange=${setTags} max=${config.max_tags||6} suggestions=${suggestedTags} />
            <//>
          </div>
        </div>
        <aside class="mcsh-forum-side">
          <${Widget} title=${t('forum.beforeYouPost')}>
            <ul class="mcsh-forum-tips">
              <li><${Icon} name="search" size=${15} /><span>${t('forum.tipSearchFirst')}</span></li>
              <li><${Icon} name="terminal" size=${15} /><span>${t('forum.tipPasteLogs')}</span></li>
              <li><${Icon} name="file-text" size=${15} /><span>${t('forum.tipOneQuestion')}</span></li>
              <li><${Icon} name="eye-off" size=${15} /><span>${t('forum.tipNoSecrets')}</span></li>
            </ul>
          <//>
          ${title.trim().length>=SIMILAR_MIN_CHARS?html`
            <${Widget} title=${t('forum.similarThreads')}>
              ${searching&&!similar.length?html`<p class="mcsh-forum-side-empty">${t('forum.lookingForSimilar')}</p>`:null}
              ${!searching&&!similar.length?html`<p class="mcsh-forum-side-empty">${t('forum.nothingSimilarYet')}</p>`:null}
              ${similar.length?html`
                <ul class="mcsh-forum-widget-list">
                  ${similar.map((item)=>html`
                    <li key=${item.id}>
                      <a href=${item.url} onClick=${go(item.url)} target="_blank" rel="noopener">
                        <span class="mcsh-forum-widget-title" dir="auto">
                          ${item.has_solution?html`<${Icon} name="check-circle" size=${12} /> `:null}${item.title}
                        </span>
                        <span class="mcsh-forum-widget-meta">${item.category?.name} · ${count('forum.repliesCount',item.reply_count)}</span>
                      </a>
                    </li>
                  `)}
                </ul>
              `:null}
            <//>
          `:null}
        </aside>
      </div>
    <//>
  `;
}





const SEARCH_SCOPES=[
{value:'all',labelKey:'forum.scopeAll'},
{value:'threads',labelKey:'forum.scopeTitles'},
{value:'posts',labelKey:'forum.scopeReplies'},
];
const SEARCH_DEFAULTS={q:'',scope:'all',board:'',kind:'',page:'1'};
const SEARCH_ALLOWED={scope:SEARCH_SCOPES.map((s)=>s.value),kind:BOARD_FILTER_ALLOWED.kind};

export function ForumSearchPage(){
const branding=useBranding();
const{viewer}=useForumViewer();
const base=forumBase(branding);
const[filters,setFilters]=useState(()=>readUrlFilters(SEARCH_DEFAULTS,SEARCH_ALLOWED));
const[query,setQuery]=useState(filters.q);
const indexRead=useResource(FORUM_INDEX.key,FORUM_INDEX.load,{words:()=>'failed'});
const boards=(indexRead.data||readCommunity(communityKeys.forum))?.boards||[];
const page=Math.max(1,Number(filters.page)||1);
const active=filters.q.trim().length>=2;


const read=useKeptResource(
active?`forum:search:${filters.q.trim()}:${filters.scope}:${filters.board}:${filters.kind}:${page}`:'forum:search:idle',
()=>(active
?forumApi.search({q:filters.q.trim(),scope:filters.scope,board:filters.board,kind:filters.kind,page,page_size:PAGE_SIZE})
:Promise.resolve(null)),
);
const data=active?read.data:null;
const loading=active&&read.stale;
const error=active&&!data?read.error:'';

useEffect(()=>{
const onPop=()=>{
const next=readUrlFilters(SEARCH_DEFAULTS,SEARCH_ALLOWED);
setFilters(next);
setQuery(next.q);
};
window.addEventListener('popstate',onPop);
return()=>window.removeEventListener('popstate',onPop);
},[]);

useEffect(()=>{
setDocumentMeta({
title:buildTitle(active?t('forum.searchResultsFor',{query:filters.q}):t('forum.search'),t('forum.forum')),
robots:'noindex, follow',
});
},[filters.q,active]);

function apply(next){
const merged={...filters,...next};
if(!('page'in next))merged.page='1';
setFilters(merged);
navigate(`${base}/search${urlFiltersToSearch(SEARCH_DEFAULTS,merged)}`);
}

return html`
    <${CommunityPageFrame}
      branding=${branding}
      active="forum"
      trail=${[forumTrailRoot(branding),{label:t('forum.search')}]}
      title=${t('forum.searchTheForum')}
      pageClass="mcsh-forum-search-page"
      showTrail
      subnavAside=${html`<${ForumActions} branding=${branding} viewer=${viewer} compact />`}
    >
      <form class="mcsh-forum-search-hero" role="search" onSubmit=${(e)=>{e.preventDefault();apply({q:query.trim()});}}>
        <div class="mcsh-forum-search-box">
          <${Icon} name="search" size=${18} />
          <input class="mcsh-input" type="search" maxlength="120" value=${query} autoFocus
            placeholder=${t('forum.searchThreadsAndReplies')}
            aria-label=${t('forum.searchThreadsAndReplies')}
            onInput=${(e)=>setQuery(e.currentTarget.value)} />
          <button type="submit" class="mcsh-btn mcsh-btn-accent">${t('forum.search')}</button>
        </div>
        <div class="mcsh-forum-toolbar mcsh-forum-toolbar--search">
          <${SortTabs} options=${SEARCH_SCOPES} value=${filters.scope} onChange=${(scope)=>apply({scope})} label=${t('forum.searchIn')} />
          <div class="mcsh-forum-toolbar-right">
            <${Select}
              class="mcsh-forum-kind-select"
              value=${filters.board}
              options=${[{value:'',label:t('forum.allBoards')}].concat(boards.map((b)=>({value:b.slug,label:b.name})))}
              aria-label=${t('forum.filterByBoard')}
              onChange=${(board)=>apply({board})}
            />
            <${Select}
              class="mcsh-forum-kind-select"
              value=${filters.kind}
              options=${kindOptions()}
              aria-label=${t('forum.filterByType')}
              onChange=${(kind)=>apply({kind})}
            />
          </div>
        </div>
      </form>
      <${ErrorBox} error=${error} />
      ${!active?html`
        <${ForumEmpty} icon="search" title=${t('forum.searchPromptTitle')}>${t('forum.searchPromptBody')}<//>
      `:null}
      ${active&&read.loading?html`
        <p class="mcsh-forum-result-count" aria-hidden="true">&nbsp;</p>
        <${SkeletonRows} rows=${6} height="6.2rem" panel=${false} />
      `:null}
      ${active&&data?html`
        <p class="mcsh-forum-result-count" aria-live="polite">
          ${count('forum.resultsFor',data.total)} <strong>“${data.query}”</strong>
        </p>
        ${data.items.length===0?html`
          <${ForumEmpty} icon="search" title=${t('forum.noResultsTitle')}
            action=${isLoggedIn()?html`<a class="mcsh-btn mcsh-btn-accent mcsh-btn--sm" href=${`${base}/new`} onClick=${go(`${base}/new`)}>${t('forum.askItAsAQuestion')}</a>`:null}>
            ${t('forum.noResultsBody')}
          <//>
        `:html`
          <div class=${`mcsh-forum-results${loading?' is-loading':''}`}>
            <${ThreadList} branding=${branding} threads=${data.items} showBoard />
          </div>
        `}
        <${Pager} page=${page} totalPages=${totalPagesOf(data)} onPage=${(n)=>apply({page:String(n)})} />
      `:null}
    <//>
  `;
}





const FOLLOW_FILTERS=[
{value:'all',labelKey:'forum.followAll'},
{value:'unread',labelKey:'forum.followUnread'},
];

export function ForumSubscriptionsPage(){
const branding=useBranding();
const{viewer,refresh}=useForumViewer();
const base=forumBase(branding);
const[filter,setFilter]=useState('all');
const[page,setPage]=useState(1);
const[busy,setBusy]=useState(false);
const read=useKeptResource(
`forum:following:${filter}:${page}`,
()=>forumApi.subscriptions({unread:filter==='unread'||undefined,page,page_size:PAGE_SIZE}),
);
const data=read.data;
const error=data?'':read.error;
const setData=read.setData;
const reloadRef=useRef(read.reload);
reloadRef.current=read.reload;
const load=useCallback(()=>reloadRef.current(),[]);

useEffect(()=>{
setDocumentMeta({title:buildTitle(t('forum.following'),t('forum.forum')),robots:'noindex, nofollow'});
},[]);

async function unfollow(thread){
setData((current)=>current&&{...current,items:current.items.filter((item)=>item.id!==thread.id),total:Math.max(0,current.total-1)});
try{
await forumApi.unsubscribe(thread.id);
showToast(t('forum.unfollowed'),'ok');
refresh();
}catch(err){
showToast(formatApiError(err),'error');
load();
}
}

async function markAllRead(){
setBusy(true);
try{
await forumApi.markSubscriptionsRead();
showToast(t('forum.allCaughtUp'),'ok');
refresh();
await load();
}catch(err){
showToast(formatApiError(err),'error');
}finally{
setBusy(false);
}
}

return html`
    <${CommunityPageFrame}
      branding=${branding}
      active="forum"
      trail=${[forumTrailRoot(branding),{label:t('forum.following')}]}
      title=${t('forum.threadsYouFollow')}
      lede=${t('forum.followingLede')}
      pageClass="mcsh-forum-subscriptions-page"
      showTrail
      subnavAside=${html`<${ForumActions} branding=${branding} viewer=${viewer} compact />`}
    >
      <header class="mcsh-forum-page-head">
        <div>
          <h2>${t('forum.threadsYouFollow')}</h2>
          <p>${t('forum.followingLede')}</p>
        </div>
        ${data?.unread_total?html`
          <button type="button" class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm" disabled=${busy} onClick=${markAllRead}>
            <${Icon} name="check-check" size=${14} /> ${t('forum.markAllRead')}
          </button>
        `:null}
      </header>
      <div class="mcsh-forum-toolbar">
        <${SortTabs} options=${FOLLOW_FILTERS} value=${filter} onChange=${(value)=>{setFilter(value);setPage(1);}} label=${t('forum.filterFollowed')} />
        ${data?html`<span class="mcsh-forum-toolbar-note">${count('forum.unreadThreads',data.unread_total)}</span>`:null}
      </div>
      <${ErrorBox} error=${error} />
      ${read.loading?html`<${SkeletonRows} rows=${5} height="6.2rem" panel=${false} />`:null}
      ${data&&data.items.length===0?html`
        <${ForumEmpty} icon="bell"
          title=${filter==='unread'?t('forum.nothingUnreadTitle'):t('forum.notFollowingTitle')}
          action=${html`<a class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm" href=${base} onClick=${go(base)}>${t('forum.browseTheForum')}</a>`}>
          ${filter==='unread'?t('forum.nothingUnreadBody'):t('forum.notFollowingBody')}
        <//>
      `:null}
      ${data?.items?.length?html`
        <div class=${`mcsh-forum-thread-list${read.stale?' is-loading':''}`}>
          ${data.items.map((thread)=>html`
            <${ThreadRow}
              key=${thread.id}
              branding=${branding}
              thread=${thread}
              showBoard
              unread=${thread.unread_count}
              actions=${html`
                <button type="button" class="mcsh-forum-link mcsh-forum-row-action" onClick=${()=>unfollow(thread)} title=${t('forum.unfollow')}>
                  <${Icon} name="bell-off" size=${13} /> ${t('forum.unfollow')}
                </button>
              `}
            />
          `)}
        </div>
      `:null}
      <${Pager} page=${page} totalPages=${totalPagesOf(data)} onPage=${setPage} />
    <//>
  `;
}





const REPORT_STATUSES=[
{value:'open',labelKey:'forum.reportsOpen'},
{value:'resolved',labelKey:'forum.reportsResolved'},
{value:'all',labelKey:'forum.reportsAll'},
];

function categoryLabel(value){
const entry=REPORT_CATEGORIES.find((c)=>c.value===value);
return entry?t(entry.labelKey):value;
}

function ResolveDialog({report,onClose,onDone}){
const[action,setAction]=useState('none');
const[note,setNote]=useState('');
const[busy,setBusy]=useState(false);
if(!report)return null;
const options=RESOLVE_ACTIONS.filter((entry)=>!(entry.value==='remove'&&report.target_kind==='member'));
async function submit(){
setBusy(true);
try{
await forumApi.resolveReport(report.id,{action,note:note.trim()||undefined});
showToast(t('forum.reportResolved'),'ok');
onDone();
}catch(err){
showToast(formatApiError(err),'error');
}finally{
setBusy(false);
}
}
const chosen=options.find((entry)=>entry.value===action)||options[0];
return html`
    <${Modal}
      title=${t('forum.resolveReport')}
      onClose=${onClose}
      footer=${html`
        <button type="button" class="mcsh-btn mcsh-btn-ghost" onClick=${onClose}>${t('forum.cancel')}</button>
        <button type="button" class=${`mcsh-btn ${chosen?.danger?'mcsh-btn-danger':'mcsh-btn-accent'}`} disabled=${busy} onClick=${submit}>
          ${busy?t('forum.saving'):t(chosen.labelKey)}
        </button>
      `}
    >
      <div class="mcsh-forum-dialog-form">
        <div class="mcsh-forum-resolve-options" role="radiogroup" aria-label=${t('forum.resolveReport')}>
          ${options.map((entry)=>html`
            <button key=${entry.value} type="button" role="radio" aria-checked=${action===entry.value}
              class=${`mcsh-forum-kind-option${action===entry.value?' is-active':''}${entry.danger?' is-danger':''}`}
              onClick=${()=>setAction(entry.value)}>
              <${Icon} name=${entry.value==='remove'?'trash':(entry.value==='suspend'?'ban':'check')} size=${16} />
              <span class="mcsh-forum-kind-option-text">
                <strong>${t(entry.labelKey)}</strong>
                <span>${t(entry.blurbKey)}</span>
              </span>
            </button>
          `)}
        </div>
        <${EditorField} label=${t('forum.moderatorNote')} hint=${t('forum.moderatorNoteHint')}>
          <textarea class="mcsh-textarea" rows="3" maxLength="300" value=${note} onInput=${(e)=>setNote(e.currentTarget.value)}></textarea>
        <//>
      </div>
    <//>
  `;
}

function ReportCard({report,onResolve}){
const isOpen=report.status==='open';
const targetLabel=report.target_kind==='member'
?t('forum.reportedMember')
:(report.target_kind==='post'?t('forum.reportedReply'):t('forum.reportedThread'));
const link=report.post_url||report.thread_url||report.target_url;
return html`
    <article class=${`mcsh-forum-report${isOpen?' is-open':''}`}>
      <header class="mcsh-forum-report-head">
        <span class=${`mcsh-forum-report-category is-${report.category}`}>${categoryLabel(report.category)}</span>
        <span class="mcsh-forum-report-kind">${targetLabel}</span>
        <span class="mcsh-forum-report-when" title=${fmtWhen(report.created_at)}>
          ${t('forum.reportedBy',{who:report.reporter_handle||t('forum.deletedMember'),when:fmtAge(report.created_at)})}
        </span>
        ${!isOpen?html`
          <span class="mcsh-forum-report-resolution">
            <${Icon} name="check-circle" size=${12} />
            ${t('forum.resolvedAs',{resolution:report.resolution||'—',who:report.resolver_handle||t('forum.staff')})}
          </span>
        `:null}
      </header>
      <div class="mcsh-forum-report-body">
        ${report.thread_title?html`
          <a class="mcsh-forum-report-title" href=${link||report.thread_url} onClick=${link?go(link):undefined}>
            ${report.thread_title}
          </a>
          ${report.board_name?html`<span class="mcsh-forum-report-board">${report.board_name}</span>`:null}
        `:null}
        ${report.target_handle?html`
          <span class="mcsh-forum-report-author">
            ${t('forum.byMember')} <a href=${report.target_url} onClick=${go(report.target_url)}>${report.target_handle}</a>
            ${report.target_suspended?html`<${RoleBadge} role="suspended" />`:null}
          </span>
        `:null}
        ${report.excerpt?html`<blockquote class="mcsh-forum-report-excerpt">${report.excerpt}</blockquote>`:null}
        ${report.reason?html`<p class="mcsh-forum-report-reason"><strong>${t('forum.reporterSaid')}</strong> ${report.reason}</p>`:null}
        ${report.content_removed?html`<p class="mcsh-forum-report-note"><${Icon} name="trash" size=${12} /> ${t('forum.contentAlreadyRemoved')}</p>`:null}
      </div>
      <footer class="mcsh-forum-report-actions">
        ${link?html`<a class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm" href=${link} onClick=${go(link)}><${Icon} name="arrow-up-right" size=${13} /> ${t('forum.openTarget')}</a>`:null}
        ${isOpen?html`<button type="button" class="mcsh-btn mcsh-btn-accent mcsh-btn--sm" onClick=${()=>onResolve(report)}><${Icon} name="shield" size=${13} /> ${t('forum.review')}</button>`:null}
      </footer>
    </article>
  `;
}

export function ForumModerationPage(){
const branding=useBranding();
const{viewer,refresh}=useForumViewer();
const base=forumBase(branding);
const[status,setStatus]=useState('open');
const[page,setPage]=useState(1);
const[resolving,setResolving]=useState(null);
const read=useKeptResource(
`forum:reports:${status}:${page}`,
()=>forumApi.reports({status,page,page_size:PAGE_SIZE}),
{words:(err)=>(err?.status===403?'forbidden':formatApiError(err))},
);
const data=read.data;
const forbidden=read.error==='forbidden';
const error=data||forbidden?'':read.error;
const reloadRef=useRef(read.reload);
reloadRef.current=read.reload;
const load=useCallback(()=>reloadRef.current(),[]);

useEffect(()=>{
setDocumentMeta({title:buildTitle(t('forum.moderation'),t('forum.forum')),robots:'noindex, nofollow'});
},[]);

const staff=viewer?.is_staff===true;
const gate=forbidden||(viewer&&!staff);
return html`
    <${CommunityPageFrame}
      branding=${branding}
      active="forum"
      trail=${[forumTrailRoot(branding),{label:t('forum.moderation')}]}
      title=${t('forum.moderationQueue')}
      lede=${t('forum.moderationLede')}
      pageClass="mcsh-forum-moderation-page"
      showTrail
      subnavAside=${html`<${ForumActions} branding=${branding} viewer=${viewer} compact />`}
    >
      ${gate?html`
        <${ForumEmpty} icon="shield" title=${t('forum.staffOnlyTitle')}
          action=${html`<a class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm" href=${base} onClick=${go(base)}>${t('forum.backToForum')}</a>`}>
          ${t('forum.staffOnlyBody')}
        <//>
      `:html`
        <header class="mcsh-forum-page-head">
          <div>
            <h2>${t('forum.moderationQueue')}</h2>
            <p>${t('forum.moderationLede')}</p>
          </div>
          ${data?html`<span class=${`mcsh-forum-count-badge mcsh-forum-count-badge--lg${data.open_total?' is-alert':''}`}>${count('forum.openReports',data.open_total)}</span>`:null}
        </header>
        <div class="mcsh-forum-toolbar">
          <${SortTabs} options=${REPORT_STATUSES} value=${status} onChange=${(value)=>{setStatus(value);setPage(1);}} label=${t('forum.filterReports')} />
        </div>
        <${ErrorBox} error=${error} />
        ${read.loading?html`<${SkeletonRows} rows=${4} height="6rem" />`:null}
        ${data&&data.items.length===0?html`
          <${ForumEmpty} icon="check-circle" title=${status==='open'?t('forum.queueClearTitle'):t('forum.noReportsTitle')}>
            ${status==='open'?t('forum.queueClearBody'):t('forum.noReportsBody')}
          <//>
        `:null}
        ${data?.items?.length?html`
          <div class=${`mcsh-forum-report-list${read.stale?' is-loading':''}`}>
            ${data.items.map((report)=>html`<${ReportCard} key=${report.id} report=${report} onResolve=${setResolving} />`)}
          </div>
        `:null}
        <${Pager} page=${page} totalPages=${totalPagesOf(data)} onPage=${setPage} />
        <${ResolveDialog} report=${resolving} onClose=${()=>setResolving(null)} onDone=${()=>{setResolving(null);refresh();load();}} />
      `}
    <//>
  `;
}
