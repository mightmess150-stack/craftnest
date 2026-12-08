



import{h}from'../vendor/preact.mjs';
import{useCallback,useEffect,useMemo,useRef,useState}from'../vendor/hooks.mjs';
import htm from'../vendor/htm.mjs';
import{Breadcrumb,SectionHead}from'../components/community-ui.js';
import{
categoryIcon,
CommunityPageFrame,
EditorCounter,
EditorField,
urlFiltersToSearch,
useUrlFilters,
}from'../components/community-ui.js';
import{go}from'../lib/nav.js';
import{useT}from'../lib/i18n.js';
import{categoryLabel,difficultyLabel,guidesApi,guidesBase,guidesEnabled}from'../lib/community-guides-api.js';
import{KEYS as communityKeys,read as readCommunity,write as writeCommunity}from'../lib/community-store.js';
import{brandName,communityPathPrefix}from'../lib/community-api.js';
import{useBranding}from'../lib/branding.js';
import{useResource}from'../lib/panel-resource.js';
import{useKeptResource}from'../components/forum-ui.js';
import{useGlide}from'../lib/panel-glide.js';
import{isLoggedIn}from'../auth.js';
import{fmtAge,fmtWhen,formatNumber}from'../lib/format.js';
import{setDocumentMeta,buildTitle}from'../lib/seo.js';
import{showToast}from'../components/toast.js';
import{formatApiError}from'../api.js';
import{navigate}from'../router.js';
import{GuidePostSkeleton,PageSkeleton,SkeletonRows}from'../components/skeleton.js';
import{Select}from'../components/select.js';
import{useConfirm}from'../components/ui.js';
import{ImageDialog,ImageToolButton,loadDialogFocus,useImageInsert,withoutUploadMarks}from'../components/image-picker.js';
import{checkImageFile,mediaApi,mediaErrorMessage}from'../lib/community-media-api.js';
import{mediaImg}from'../lib/media.js';
import{Icon}from'../lib/icons.js';

const html=htm.bind(h);


const t=useT('community');

const TAG_MARK='\u0000';


function taggedLine(tag){
const[before,after='']=t('guides.taggedLine',{tag:TAG_MARK}).split(TAG_MARK);
return html`${before}<strong>#${tag}</strong>${after}`;
}


const SENT_BACK=new Set(['changes_requested','rejected']);

function statusChip(item){
if(item.proposal_status==='pending')return t('guides.statusPendingChanges');
if(item.proposal_status==='changes_requested')return t('guides.statusChangesRequested');
if(item.proposal_status==='rejected')return t('guides.statusRejectedProposal');
if(item.status==='published')return t('guides.statusLive');
if(item.status==='archived')return t('guides.statusArchived');
return t('guides.draft');
}






function sentBackNote(article){
const status=article?.proposal_status;
if(!SENT_BACK.has(status))return null;
const latest=Array.isArray(article.reviews)?article.reviews[0]:null;
const fromReview=latest&&SENT_BACK.has(latest.decision)?latest.note:'';
return{decision:status,note:String(fromReview||article.review_note||article.rejection_reason||'').trim()};
}


function usefulGuideLede(summary,title,brand){
const text=String(summary||'').trim();
const name=String(title||'').trim();
if(!text)return'';
if(!name)return text;
const folded=text.toLowerCase();
const titleFolded=name.toLowerCase();
if(folded===titleFolded)return'';
const brandFolded=String(brand||'').trim().toLowerCase();
if(brandFolded&&folded===`${titleFolded} at ${brandFolded}`)return'';
if(folded.startsWith(`${titleFolded} at `))return'';
return text;
}

function authorInitial(name){
const text=String(name||'').trim();
return text?text.charAt(0).toUpperCase():'?';
}






function GuideAvatar({name,src}){
return html`
    <span class="mcsh-guide-avatar" aria-hidden="true">
      ${src
?html`<img ...${mediaImg(src,{sizes:'28px',width:28,height:28})} alt="" aria-hidden="true" loading="lazy" />`
:authorInitial(name)}
    </span>
  `;
}





const CARD_COVER_SIZES='(min-width: 960px) 400px, (min-width: 640px) 50vw, 100vw';

const HERO_COVER_SIZES='(max-width: 800px) 100vw, 768px';

const EDITOR_COVER_SIZES='(min-width: 1024px) 312px, 100vw';

function GuideCard({guide,base,onTag,first=false}){
const href=`${base}/${guide.slug}`;
const tags=(guide.tags||[]).slice(0,3);
return html`
    <article class="mcsh-guide-card">
      <a class="mcsh-guide-card-link" href=${href} onClick=${go(href)}>
        ${guide.cover
?html`<img class="mcsh-guide-card-cover" ...${mediaImg(guide.cover,{sizes:CARD_COVER_SIZES,min:320})} alt=${t('guides.coverAlt',{title:guide.title})} loading=${first?'eager':'lazy'} fetchpriority=${first?'high':'auto'} />`
:html`<div class="mcsh-guide-card-cover mcsh-guide-card-cover--empty" aria-hidden="true"></div>`}
        <div class="mcsh-guide-card-body">
          <strong dir="auto">${guide.title}</strong>
          ${guide.summary&&html`<p>${guide.summary}</p>`}
          <div class="mcsh-guide-card-meta">
            ${guide.category
?html`<span><span class="mcsh-inline-icon" aria-hidden="true">${categoryIcon('guides',guide.category,14)}</span> ${categoryLabel(guide.category)}</span>`
:null}
            ${guide.difficulty?html`<span>${difficultyLabel(guide.difficulty)}</span>`:null}
            ${guide.featured?html`<span>${t('guides.featured')}</span>`:null}
            ${guide.view_count>0?html`<span>${t('guides.viewsCount',{count:guide.view_count})}</span>`:null}
          </div>
        </div>
      </a>
      ${tags.length>0&&onTag&&html`
        <div class="mcsh-guide-card-tags">
          ${tags.map((tag)=>html`
            <button
              key=${tag}
              type="button"
              class="mcsh-guide-tag"
              onClick=${()=>onTag(tag)}
            >#${tag}</button>
          `)}
        </div>
      `}
    </article>
  `;
}

function GuidesSkeleton({count=6}){
return html`
    <div class="mcsh-guides-grid" aria-hidden="true">
      ${Array.from({length:count},(_,i)=>html`<${GuidePostSkeleton} key=${i} />`)}
    </div>
  `;
}

function FeatureOff(){
const branding=useBranding();
return html`
    <${CommunityPageFrame}
      branding=${branding}
      active="guides"
      title=${t('guides.guides')}
      lede=${t('guides.communityGuidesAreNotAvailable')}
    >
      <p class="mcsh-muted">${t('guides.communityGuidesAreNotAvailable')}</p>
    <//>
  `;
}

const GUIDE_SORTS=[
{value:'views',labelKey:'guides.sortMostViewed'},
{value:'helpful',labelKey:'guides.sortMostHelpful'},
{value:'newest',labelKey:'guides.sortNewest'},
{value:'featured',labelKey:'guides.sortFeatured'},
];
const GUIDE_FILTERS={
q:'',category:'',difficulty:'',tag:'',sort:'views',page:'1',
};
const GUIDES_PAGE_SIZE=24;

export function CommunityGuidesDirectoryPage(){
const branding=useBranding();
const enabled=guidesEnabled(branding);
const base=guidesBase(branding);
const hub=communityPathPrefix(branding);
const kb=branding?.community_knowledgebase||{};
const categories=kb.categories||[];
const difficulties=kb.difficulties||[];
const canWrite=Boolean(branding?.community_knowledgebase)&&kb.allow_customer_contrib!==false;
const[filters,apply]=useUrlFilters(GUIDE_FILTERS,{
sort:GUIDE_SORTS.map((s)=>s.value),
});
const{q,category,difficulty,tag,sort}=filters;
const page=Math.max(1,Number(filters.page)||1);
const[queryText,setQueryText]=useState(q);
const isDefault=!q&&!category&&!difficulty&&!tag&&sort==='views'&&page===1;
const seeded=isDefault?readCommunity(communityKeys.guides):null;


const read=useKeptResource(
`guides:list:${q}:${category}:${difficulty}:${tag}:${sort}:${page}`,
()=>guidesApi.list({q,category,difficulty,tag,sort,page,page_size:GUIDES_PAGE_SIZE}).then((data)=>{
if(isDefault)writeCommunity(communityKeys.guides,data);
return data;
}),
{words:(err)=>formatApiError(err)||t('guides.failedToLoadGuides')},
);
const result=read.data||seeded;
const items=result?.items||[];
const total=result?.total||0;
const loading=read.stale;
const error=result?'':read.error;

useEffect(()=>{setQueryText(q);},[q]);



useEffect(()=>{
if(queryText.trim()===q)return undefined;
const timer=setTimeout(
()=>apply({q:queryText.trim(),page:'1'},{replace:true}),
350,
);
return()=>clearTimeout(timer);
},[queryText]);

if(branding&&branding.community_knowledgebase&&!enabled)return html`<${FeatureOff} />`;

const pages=Math.max(1,Math.ceil(total/GUIDES_PAGE_SIZE));
const filtered=Boolean(q||category||difficulty||tag);
const first=total?(page-1)*GUIDES_PAGE_SIZE+1:0;
const last=Math.min(page*GUIDES_PAGE_SIZE,total);
const writeHref=`${base}/new`;

return html`
    <${CommunityPageFrame}
      branding=${branding}
      active="guides"
      pageClass="mcsh-guides-dir"
      trail=${[{href:hub,label:t('guides.community')},{href:base,label:t('guides.guides')}]}
      title=${t('guides.minecraftGuidesWrittenByPlayers')}
      lede=${t('guides.directoryLede',{brand:brandName(branding)})}
    >
            <div class="mcsh-guides-toolbar">
              <form class="mcsh-community-filters mcsh-community-filters--four" onSubmit=${(e)=>e.preventDefault()}>
                <input
                  type="search"
                  class="mcsh-input"
                  maxlength="120"
                  placeholder=${t('guides.searchGuides')}
                  aria-label=${t('guides.searchGuides')}
                  value=${queryText}
                  onInput=${(e)=>setQueryText(e.target.value)}
                />
                <${Select}
                  aria-label=${t('guides.category')}
                  value=${category}
                  options=${[
{value:'',label:t('guides.allCategories')},
...categories.map((c)=>({
value:c,
label:categoryLabel(c),
})),
]}
                  onChange=${(value)=>apply({category:value,page:'1'})}
                />
                <${Select}
                  aria-label=${t('guides.difficulty')}
                  value=${difficulty}
                  options=${[
{value:'',label:t('guides.allLevels')},
...difficulties.map((d)=>({value:d,label:difficultyLabel(d)})),
]}
                  onChange=${(value)=>apply({difficulty:value,page:'1'})}
                />
                <${Select}
                  aria-label=${t('guides.sort')}
                  value=${sort}
                  options=${GUIDE_SORTS.map((s)=>({value:s.value,label:t(s.labelKey)}))}
                  onChange=${(value)=>apply({sort:value,page:'1'})}
                />
              </form>
              ${isLoggedIn()&&html`
                <div class="mcsh-guides-actions">
                  <a class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm" href=${`${base}/mine`} onClick=${go(`${base}/mine`)}>
                    <${Icon} name="file-text" size=${14} /> ${t('guides.myArticles')}
                  </a>
                  ${canWrite&&html`
                    <a class="mcsh-btn mcsh-btn-accent mcsh-btn--sm" href=${writeHref} onClick=${go(writeHref)}>${t('guides.writeAGuide')}</a>
                  `}
                </div>
              `}
            </div>

            ${tag&&html`
              <p class="mcsh-guides-active-filter">
                ${taggedLine(tag)}
                <button type="button" class="mcsh-link mcsh-linkbtn" onClick=${()=>apply({tag:'',page:'1'})}>${t('forum.clearFilter')}</button>
              </p>
            `}

            ${!result&&!error?html`
              <p class="mcsh-muted mcsh-community-count" aria-hidden="true">&nbsp;</p>
              <${GuidesSkeleton} />
            `:null}
            ${error&&html`<p class="mcsh-warn-text">${error}</p>`}

            ${result&&!loading&&!error&&items.length===0&&html`
              <div class="mcsh-guides-empty">
                <p class="mcsh-muted">
                  ${filtered
?t('guides.noGuidesMatchThatTry')
:t('guides.noPublishedGuidesYet')}
                </p>
                ${filtered
?html`
                    <button
                      type="button"
                      class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm"
                      onClick=${()=>{setQueryText('');apply({q:'',category:'',difficulty:'',tag:'',page:'1'});}}
                    >${t('guides.clearFilters')}</button>
                  `
:canWrite&&html`
                    <a class="mcsh-btn mcsh-btn-accent mcsh-btn--sm" href=${writeHref} onClick=${go(writeHref)}>
                      ${t('guides.writeTheFirstOne')}
                    </a>
                  `}
              </div>
            `}

            ${items.length>0&&html`
              <p class="mcsh-muted mcsh-community-count" id="guide-list">
                ${total} guide${total===1?'':'s'}${pages>1?` · showing ${first}–${last}`:''}
              </p>
              <div class=${`mcsh-guides-grid ${loading?'is-loading':''}`}>
                ${items.map((g,index)=>html`
                  <${GuideCard}
                    key=${g.slug}
                    guide=${g}
                    base=${base}
                    first=${index===0&&page===1}
                    onTag=${(item)=>apply({tag:item,page:'1'})}
                  />
                `)}
              </div>
              ${pages>1&&html`
                <nav class="mcsh-guides-pager" aria-label=${t('guides.guidePages')}>
                  ${page>1&&html`<a
                    class="mcsh-sr-only"
                    rel="prev"
                    href=${`${base}${urlFiltersToSearch(GUIDE_FILTERS,{...filters,page:String(page-1)})}`}
                  >${t('guides.previousPage')}</a>`}
                  ${page<pages&&html`<a
                    class="mcsh-sr-only"
                    rel="next"
                    href=${`${base}${urlFiltersToSearch(GUIDE_FILTERS,{...filters,page:String(page+1)})}`}
                  >${t('guides.nextPage')}</a>`}
                  <button
                    type="button"
                    class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm"
                    disabled=${page<=1}
                    onClick=${()=>apply({page:String(page-1)},{scrollTo:'guide-list'})}
                  >${t('guides.previous')}</button>
                  <span class="mcsh-muted text-sm">${t('forum.pageOf',{page:formatNumber(page),total:formatNumber(pages)})}</span>
                  <button
                    type="button"
                    class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm"
                    disabled=${page>=pages}
                    onClick=${()=>apply({page:String(page+1)},{scrollTo:'guide-list'})}
                  >${t('guides.next')}</button>
                </nav>
              `}
            `}
    <//>
  `;
}

export function CommunityGuideDetailPage({slug:slugProp}){
const branding=useBranding();
const enabled=guidesEnabled(branding);
const base=guidesBase(branding);
const slug=slugProp||'';
const[view,setView]=useState('live');



const read=useKeptResource(
`guides:article:${slug}:${view}`,
()=>guidesApi.get(slug,view),
{scope:slug,words:(err)=>formatApiError(err)||t('guides.guideNotFound')},
);
const data=read.data;
const setData=read.setData;
const loading=read.loading;
const error=data?'':(slug?read.error:t('guides.guideNotFound'));
const commentsOn=Boolean(branding?.community_knowledgebase)&&branding.community_knowledgebase.comments_enabled!==false;
const commentsRead=useResource(
commentsOn?`guides:comments:${slug}`:'guides:comments:off',
()=>(commentsOn
?guidesApi.listComments(slug).then((c)=>({items:c.items||c.comments||[]}))
:Promise.resolve({items:[]})),
{words:()=>'failed'},
);
const comments=commentsRead.data?.items||[];
const setComments=useCallback(
(next)=>commentsRead.setData((now)=>({items:typeof next==='function'?next(now?.items||[]):next})),
[commentsRead.setData],
);
const commentsFailed=Boolean(commentsRead.error);

const commentsSettled=commentsRead.data!==null||commentsFailed;
const reloadRef=useRef(read.reload);
reloadRef.current=read.reload;

useGlide({skip:'.mcsh-guide-aside'});
const[comment,setComment]=useState('');
const[posting,setPosting]=useState(false);
const[reportOpen,setReportOpen]=useState(false);
const[reportReason,setReportReason]=useState('');
const[reporting,setReporting]=useState(false);
const[activeHeading,setActiveHeading]=useState('');

const reload=()=>reloadRef.current();

useEffect(()=>{
const content=data?.content||data?.live;
if(!content)return;
setDocumentMeta({
title:buildTitle(content.seo_title||content.title||slug,t('guides.guides')),
description:content.seo_description||content.summary||t('guides.readGuideOn',{title:content.title||t('guides.thisGuide'),brand:brandName(branding)}),
image:content.cover
?`${window.location.origin}/social/community/guides/${encodeURIComponent(slug)}.png`
:null,
});
},[data?.content?.title,data?.live?.title,slug]);

function switchView(next){
setView(next);
}





useEffect(()=>{
const headings=Array.from(document.querySelectorAll('.mcsh-guide-post .mcsh-guide-prose h2[id], .mcsh-guide-post .mcsh-guide-prose h3[id], .mcsh-guide-post .mcsh-guide-prose h4[id]'));
if(!headings.length)return undefined;
const mark=()=>{
const offset=96;
let current=headings[0].id;
for(const heading of headings){
if(heading.getBoundingClientRect().top<=offset)current=heading.id;
else break;
}
setActiveHeading(current);
};
mark();
window.addEventListener('scroll',mark,{passive:true});
return()=>window.removeEventListener('scroll',mark);
},[data?.content?.body_html]);

async function onHelpful(yes){
if(!isLoggedIn()){
showToast(t('guides.logInToVote'),'error');
return;
}
try{
await guidesApi.voteHelpful(slug,yes);


setData((prev)=>{
if(!prev)return prev;
const helpful={yes:prev.helpful?.yes||0,no:prev.helpful?.no||0};
if(prev.your_vote===true)helpful.yes=Math.max(0,helpful.yes-1);
if(prev.your_vote===false)helpful.no=Math.max(0,helpful.no-1);
if(yes)helpful.yes+=1;
else helpful.no+=1;
return{...prev,helpful,your_vote:yes};
});
}catch(err){
showToast(formatApiError(err)||t('guides.voteFailed'),'error');
}
}

async function onComment(e){
e.preventDefault();
const text=comment.trim();
if(!text||posting)return;
setPosting(true);
try{
const res=await guidesApi.postComment(slug,text);
setComment('');
if(res?.comment){


setComments((prev)=>[...prev,{...res.comment,pending:res.status==='pending'}]);
}
showToast(
res?.status==='pending'
?t('guides.commentPostedAModeratorWill')
:t('guides.commentPosted'),
);
}catch(err){
showToast(formatApiError(err)||t('guides.commentFailed'),'error');
}finally{
setPosting(false);
}
}

async function onReport(e){
e.preventDefault();
const text=reportReason.trim();
if(!text||reporting)return;
setReporting(true);
try{
await guidesApi.report(slug,text);
setReportReason('');
setReportOpen(false);
showToast(t('guides.reportedAModeratorWillTake'));
}catch(err){
showToast(formatApiError(err)||t('guides.couldNotSendThatReport'),'error');
}finally{
setReporting(false);
}
}

if(branding&&branding.community_knowledgebase&&!enabled)return html`<${FeatureOff} />`;

const content=data?.content;
const canToggle=data?.can_view_proposed&&data?.proposed;
const pending=data?.has_pending_proposal||data?.proposal_status==='pending';
const lede=usefulGuideLede(content?.summary,content?.title,brandName(branding));
const frame={
branding,
active:'guides',
pageClass:'mcsh-guide-detail',
trail:[
{href:communityPathPrefix(branding),label:t('guides.community')},
{href:base,label:t('guides.guides')},
],
title:content?.title||t('guides.guides'),
lede:lede||'',
};

if(loading&&!data){
return html`
      <${CommunityPageFrame} ...${frame}>
        <${PageSkeleton} shape="article" />
      <//>
    `;
}

if(error){
return html`
      <${CommunityPageFrame} ...${frame} title=${t('guides.guideNotFound')}>
        <h1 class="mcsh-community-missing-title">${t('guides.guideNotFound')}</h1>
        <p class="mcsh-muted">${error}</p>
        <p><a class="mcsh-link" href=${base} onClick=${go(base)}>← All guides</a></p>
      <//>
    `;
}

if(!content){
return html`
      <${CommunityPageFrame} ...${frame} title=${t('guides.nothingPublishedYet')}>
        <h1 class="mcsh-community-missing-title">${t('guides.nothingPublishedYet')}</h1>
        <p class="mcsh-muted">
          This guide exists but has no published version to read. If it is
          yours, it is waiting in your library.
        </p>
        <p><a class="mcsh-link" href=${base} onClick=${go(base)}>← All guides</a></p>
      <//>
    `;
}

return html`
    <${CommunityPageFrame} ...${frame}>
              ${pending&&(data.can_view_proposed)&&html`
                <div class="mcsh-guide-banner" role="status">
                  ${t('guides.youHaveChangesAwaitingStaff')}
                </div>
              `}
              ${SENT_BACK.has(data.proposal_status)&&(data.review_note||data.rejection_reason)&&html`
                <div class="mcsh-guide-banner mcsh-guide-banner--warn" role="status">
                  ${t(data.proposal_status==='changes_requested'?'guides.proposalChangesRequested':'guides.proposalRejected',{reason:data.review_note||data.rejection_reason})}
                  ${' '}<a class="mcsh-link" href=${`${base}/${slug}/edit`} onClick=${go(`${base}/${slug}/edit`)}>${t('guides.editAndResubmit')}</a>
                </div>
              `}

            <header class="mcsh-guide-hero">
              <${Breadcrumb}
                trail=${[
{href:communityPathPrefix(branding),label:t('guides.community')},
{href:base,label:t('guides.guides')},
...(content.category
?[{
href:`${base}?category=${encodeURIComponent(content.category)}`,
label:categoryLabel(content.category),
}]
:[]),
{label:content.title},
]}
              />
              ${content.cover&&html`
                <img class="mcsh-guide-cover" ...${mediaImg(content.cover,{sizes:HERO_COVER_SIZES,min:320})} alt="" fetchpriority="high" />
              `}
              <h1>${content.title}</h1>
              ${lede&&html`<p class="mcsh-guide-lede">${lede}</p>`}
              <div class="mcsh-guide-byline">
                ${data.author_display_name&&html`
                  <span class="mcsh-guide-byline-author">
                    <${GuideAvatar} name=${data.author_display_name} src=${data.author_avatar} />
                    ${data.author_display_name}
                  </span>
                `}
                ${data.published_at&&html`
                  <time datetime=${data.published_at} title=${fmtWhen(data.published_at)}>
                    ${fmtAge(data.published_at)}
                  </time>
                `}
                <span>${(data.view_count||0)===1?t('guides.viewsCountOne'):t('guides.viewsCount',{count:data.view_count||0})}</span>
                ${content.category&&html`
                  <span><span class="mcsh-inline-icon" aria-hidden="true">${categoryIcon('guides',content.category,14)}</span> ${categoryLabel(content.category)}</span>
                `}
                ${content.difficulty&&html`<span>${difficultyLabel(content.difficulty)}</span>`}
                ${

''}
                ${data.can_edit&&html`
                  <a class="mcsh-guide-byline-action" href=${`${base}/${slug}/edit`} onClick=${go(`${base}/${slug}/edit`)}>
                    <${Icon} name="pencil" size=${12} />
                    ${data.is_author?t('guides.editYourGuide'):t('guides.editAsModerator')}
                  </a>
                `}
                ${isLoggedIn()&&!data.can_edit&&html`
                  <button
                    type="button"
                    class=${`mcsh-guide-byline-action${reportOpen?' is-open':''}`}
                    aria-expanded=${reportOpen?'true':'false'}
                    onClick=${()=>setReportOpen((v)=>!v)}
                  >
                    <${Icon} name=${reportOpen?'x':'flag'} size=${12} />
                    ${reportOpen?t('guides.cancelReport'):t('guides.reportAProblem')}
                  </button>
                `}
              </div>
              ${canToggle&&html`
                <div class="mcsh-guide-toggle" role="group" aria-label=${t('guides.revisionView')}>
                  <button
                    type="button"
                    class=${`mcsh-btn ${view==='live'?'mcsh-btn-accent':'mcsh-btn-ghost'}`}
                    onClick=${()=>switchView('live')}
                  >${t('guides.liveVersion')}</button>
                  <button
                    type="button"
                    class=${`mcsh-btn ${view==='proposed'?'mcsh-btn-accent':'mcsh-btn-ghost'}`}
                    onClick=${()=>switchView('proposed')}
                  >${t('guides.proposedVersion')}</button>
                </div>
              `}
              ${reportOpen&&html`
                <form class="mcsh-guide-report" onSubmit=${onReport}>
                  <label class="mcsh-label" for="guide-report">${t('guides.whatIsWrongWithThis')}</label>
                  <textarea dir="auto"
                    id="guide-report"
                    class="mcsh-input"
                    rows="2"
                    maxlength="500"
                    placeholder=${t('guides.outOfDateWrongFor')}
                    value=${reportReason}
                    onInput=${(e)=>setReportReason(e.target.value)}
                  ></textarea>
                  <button class="mcsh-btn mcsh-btn-accent mcsh-btn--sm" type="submit" disabled=${reporting||!reportReason.trim()}>
                    ${reporting?t('guides.sending'):t('guides.sendReport')}
                  </button>
                </form>
              `}
            </header>

            <div class="mcsh-guide-layout">
              <article class="mcsh-guide-post">
                <div class="mcsh-guide-prose" dir="auto" dangerouslySetInnerHTML=${{__html:content.body_html||''}} />
              </article>
              <aside class="mcsh-guide-aside">
                ${(content.toc||[]).length>0&&html`
                  <nav class="mcsh-guide-toc" aria-label=${t('guides.onThisPage')}>
                    <h2>${t('guides.onThisPage')}</h2>
                    <ul>
                      ${content.toc.map((item)=>html`
                        <li key=${item.anchor} class=${`mcsh-guide-toc-l${item.level}`}>
                          <a
                            class=${activeHeading===item.anchor?'is-current':''}
                            aria-current=${activeHeading===item.anchor?'true':undefined}
                            href=${`#${item.anchor}`}
                            onClick=${(e)=>{
const target=document.getElementById(item.anchor);
if(!target)return;
e.preventDefault();
target.scrollIntoView({behavior:'smooth',block:'start'});
history.replaceState(null,'',`#${item.anchor}`);
setActiveHeading(item.anchor);
}}
                          >${item.title}</a>
                        </li>
                      `)}
                    </ul>
                  </nav>
                `}
                ${branding?.community_knowledgebase?.helpful_votes_enabled!==false&&html`
                  <div class="mcsh-guide-helpful">
                    <h2>${t('guides.wasThisHelpful')}</h2>
                    <div class="mcsh-guides-actions">
                      <button
                        type="button"
                        class=${`mcsh-btn mcsh-btn--sm ${data.your_vote===true?'mcsh-btn-accent':'mcsh-btn-ghost'}`}
                        aria-pressed=${data.your_vote===true}
                        onClick=${()=>onHelpful(true)}
                      >${t('guides.yes')}</button>
                      <button
                        type="button"
                        class=${`mcsh-btn mcsh-btn--sm ${data.your_vote===false?'mcsh-btn-accent':'mcsh-btn-ghost'}`}
                        aria-pressed=${data.your_vote===false}
                        onClick=${()=>onHelpful(false)}
                      >${t('guides.no')}</button>
                    </div>
                    ${data.helpful&&html`
                      <p class="mcsh-muted">${data.helpful.yes||0} yes · ${data.helpful.no||0} no</p>
                    `}
                    ${data.your_vote!=null&&html`
                      <p class="mcsh-muted text-sm">You said this ${data.your_vote?'helped':'did not help'}.</p>
                    `}
                  </div>
                `}
                ${(data.related||[]).length>0&&html`
                  <nav class="mcsh-guide-related" aria-label=${t('guides.relatedGuides')}>
                    <h2>${t('guides.relatedGuides')}</h2>
                    <ul>
                      ${data.related.map((g)=>html`
                        <li key=${g.slug}>
                          <a href=${`${base}/${g.slug}`} onClick=${go(`${base}/${g.slug}`)} dir="auto">${g.title}</a>
                          ${g.summary&&html`<p class="mcsh-muted">${g.summary}</p>`}
                        </li>
                      `)}
                    </ul>
                  </nav>
                `}
              </aside>
            </div>

          ${Boolean(branding?.community_knowledgebase)&&branding.community_knowledgebase.comments_enabled!==false&&html`
            <section class="mcsh-guide-comments-block">
                <${SectionHead} title=${t('guides.comments')} lede=${t('guides.shortNotesOnThisLive')} />
                <ul class="mcsh-guide-comments">
                  ${comments.map((c)=>html`
                    <li key=${c.id} class=${`mcsh-guide-comment${c.pending?' is-pending':''}`}>
                      <header class="mcsh-guide-comment-head">
                        <${GuideAvatar} name=${c.author_display_name} src=${c.author_avatar} />
                        <div class="mcsh-guide-comment-meta">
                          <strong>${c.author_display_name||t('guides.member')}</strong>
                          <time datetime=${c.created_at||''} title=${fmtWhen(c.created_at)}>
                            ${fmtAge(c.created_at)}
                          </time>
                          ${c.pending?html`<span>${t('guides.waitingForModerator')}</span>`:null}
                        </div>
                      </header>
                      ${c.body_html
?html`<div class="mcsh-guide-prose" dir="auto" dangerouslySetInnerHTML=${{__html:c.body_html}} />`
:html`<p>${c.body_markdown||c.body||''}</p>`}
                    </li>
                  `)}
                  ${!commentsSettled&&comments.length===0?html`
                    <li><${SkeletonRows} rows=${2} height="2.4rem" panel=${false} /></li>
                  `:null}
                  ${commentsSettled&&comments.length===0&&!commentsFailed&&html`<li class="mcsh-muted">${t('guides.noCommentsYet')}</li>`}
                  ${commentsFailed&&html`
                    <li class="mcsh-warn-text">
                      ${t('guides.commentsDidNotLoad')}
                      ${' '}
                      <button type="button" class="mcsh-link mcsh-linkbtn" onClick=${()=>commentsRead.reload()}>${t('guides.tryAgain')}</button>
                    </li>
                  `}
                </ul>
                ${isLoggedIn()
?html`
                    <form class="mcsh-form" onSubmit=${onComment}>
                      <textarea dir="auto"
                        class="mcsh-input"
                        rows="3"
                        maxlength="4000"
                        placeholder=${t('guides.writeACommentMarkdown')}
                        value=${comment}
                        onInput=${(e)=>setComment(e.target.value)}
                      />
                      <button type="submit" class="mcsh-btn mcsh-btn-accent" disabled=${posting||!comment.trim()}>
                        ${posting?t('guides.posting'):t('guides.postComment')}
                      </button>
                    </form>
                  `
:html`<p class="mcsh-muted"><a class="mcsh-link" href="/login" onClick=${go('/login')}>${t('guides.logIn')}</a> ${t('guides.toComment')}</p>`}
            </section>
          `}
    <//>
  `;
}

const EMPTY_FORM={
title:'',
slug:'',
summary:'',
body_markdown:'',
category:'',
tags:'',
difficulty:'',
cover_url:'',
seo_title:'',
seo_description:'',
change_note:'',
};

function formFromRevision(rev){
if(!rev)return{...EMPTY_FORM};
return{
title:rev.title||'',
slug:rev.slug||'',
summary:rev.summary||'',
body_markdown:rev.body_markdown||'',
category:rev.category||'',
tags:(rev.tags||[]).join(', '),
difficulty:rev.difficulty||'',
cover_url:rev.cover||'',
seo_title:rev.seo_title||'',
seo_description:rev.seo_description||'',
change_note:'',
};
}






function formFromDraft(stored){
const{cover_data_uri:older,...rest}=stored;
const form={...EMPTY_FORM,...rest,cover_url:rest.cover_url??older??''};
for(const key of Object.keys(EMPTY_FORM))form[key]=form[key]==null?'':String(form[key]);
form.body_markdown=withoutUploadMarks(form.body_markdown);
return form;
}

function sameForm(a,b){
return Object.keys(EMPTY_FORM).every((key)=>String(a[key]??'')===String(b[key]??''));
}

export function slugFromTitle(value){
return String(value||'')
.trim()
.toLowerCase()
.replace(/[^a-z0-9]+/g,'-')
.replace(/^-|-$/g,'')
.slice(0,120);
}

export function splitTags(value){
return String(value||'')
.split(',')
.map((item)=>item.trim())
.filter(Boolean);
}







export function validateGuide(form,limits={}){
const maxBody=limits.max_body_chars||100000;
const maxSummary=limits.max_summary_chars||500;
const maxTags=limits.max_tags||8;
const errors={};

const title=(form.title||'').trim();
if(!title)errors.title=t('guides.aTitleIsRequired');
else if(title.length>200)errors.title=t('guides.titleTooLong',{count:title.length});

const slug=(form.slug||'').trim()||slugFromTitle(form.title);
if(!slug)errors.slug=t('guides.aUrlNeedsAtLeast');
else if(!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)||slug.length<2||slug.length>120){
errors.slug=t('guides.use2120LowercaseLetters');
}

if((form.summary||'').trim().length>maxSummary){
errors.summary=t('guides.summaryTooLong',{max:maxSummary});
}

const body=form.body_markdown||'';
if(!body.trim())errors.body_markdown=t('guides.aGuideNeedsABody');
else if(body.length>maxBody){
errors.body_markdown=t('guides.bodyTooLong',{count:formatNumber(body.length),max:formatNumber(maxBody)});
}

const tags=splitTags(form.tags);
if(tags.length>maxTags)errors.tags=`At most ${maxTags} tags.`;
else{
const bad=tags.find((item)=>!/^[A-Za-z0-9][A-Za-z0-9 _./+-]{0,31}$/.test(item));
if(bad)errors.tags=`"${bad}" is not a valid tag. Use letters, numbers and simple punctuation, up to 32 characters.`;
}

if((form.seo_title||'').trim().length>160)errors.seo_title=t('guides.stopsAt160Characters');
if((form.seo_description||'').trim().length>320)errors.seo_description=t('guides.stopsAt320Characters');
if((form.change_note||'').trim().length>500)errors.change_note=t('guides.stopsAt500Characters');

return errors;
}

function payloadFromForm(form,submit){
return{
title:form.title.trim(),
slug:(form.slug||'').trim()||slugFromTitle(form.title),
summary:form.summary.trim()||null,
body_markdown:form.body_markdown,
category:form.category||null,
tags:splitTags(form.tags),
difficulty:form.difficulty||null,
cover_url:form.cover_url||null,
seo_title:form.seo_title.trim()||null,
seo_description:form.seo_description.trim()||null,
change_note:form.change_note.trim()||null,
submit:Boolean(submit),
};
}

function carriesFiles(e){
return Array.from(e.dataTransfer?.types||[]).includes('Files');
}










function CoverField({value,config,keep='',error,onError,onChange,onBusy}){
const on=config.uploadsEnabled;
const[dialog,setDialog]=useState(false);
const[over,setOver]=useState(false);
const[busy,setBusy]=useState(false);
const alive=useRef(true);
const opener=useRef(null);
const box=useRef(null);
useEffect(()=>()=>{alive.current=false;},[]);

function working(next){
setBusy(next);
onBusy?.(next);
}

async function upload(file){
const problem=checkImageFile(file,config);
if(problem){
onError(problem);
return;
}
onError('');
working(true);
try{
const image=await mediaApi.upload(file,'guide_cover');
if(alive.current)onChange(image.url);
}catch(err){
if(alive.current)onError(mediaErrorMessage(err,config));
}finally{
if(alive.current)working(false);
else onBusy?.(false);
}
}

async function open(){
if(!on)return;
await loadDialogFocus();
setDialog(true);
}

function closed(result){
setDialog(false);
if(!result?.url)return;
onError('');
onChange(result.url);
}

function remove(){
onError('');
onChange('');
requestAnimationFrame(()=>(opener.current||box.current)?.focus());
}



function onDragOver(e){
if(!carriesFiles(e))return;
e.preventDefault();
e.dataTransfer.dropEffect=on&&!busy?'copy':'none';
setOver(on);
}

function onDragLeave(e){
if(!e.currentTarget.contains(e.relatedTarget))setOver(false);
}

function onDrop(e){
if(!carriesFiles(e))return;
e.preventDefault();
setOver(false);
if(busy||!on)return;
const file=Array.from(e.dataTransfer.files||[])[0];
if(file)upload(file);
}

return html`
    <div
      ref=${box}
      tabindex=${on?undefined:'-1'}
      class=${`mcsh-cover-drop${over?' is-over':''}${value?' has-cover':''}`}
      aria-busy=${busy?'true':undefined}
      onDragEnter=${onDragOver}
      onDragOver=${onDragOver}
      onDragLeave=${onDragLeave}
      onDrop=${onDrop}
    >
      ${value
?html`<img class="mcsh-editor-cover" ...${mediaImg(value,{sizes:EDITOR_COVER_SIZES,min:320})} alt=${t('guides.coverPreview')} />`
:html`
          <span class="mcsh-cover-empty">
            <${Icon} name="image" size=${22} />
            <span>${on?t('images.dropCoverHere'):t('images.errorUploadsOff')}</span>
          </span>
        `}
      ${busy?html`<span class="mcsh-cover-busy" role="status">${t('images.uploadingBusy')}</span>`:null}
    </div>
    ${on?html`<p class="mcsh-field-hint">${t('images.uploadHint',{mb:config.maxUploadMb})}</p>`:null}
    ${error?html`<p class="mcsh-editor-error" role="alert">${error}</p>`:null}
    ${on||value?html`
      <div class="mcsh-cover-actions">
        ${on?html`
          <button
            ref=${opener}
            type="button"
            class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm"
            aria-haspopup="dialog"
            disabled=${busy}
            onPointerEnter=${()=>loadDialogFocus()}
            onFocus=${()=>loadDialogFocus()}
            onClick=${open}
          >
            <${Icon} name="image" size=${14} /> ${value?t('guides.replaceCover'):t('guides.addCover')}
          </button>
        `:null}
        ${value?html`
          <button type="button" class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm" disabled=${busy} onClick=${remove}>
            ${t('guides.removeCover')}
          </button>
        `:null}
      </div>
    `:null}
    ${dialog&&on?html`
      <${ImageDialog}
        purpose="guide_cover"
        config=${config}
        title=${t('guides.coverImage')}
        describe=${false}
        keep=${`${keep}\n${value||''}`}
        onClose=${closed}
      />
    `:null}
  `;
}










function GuideEditor({articleId,initial,base,categories,difficulties,limits,article,onSaved,onWithdraw,onDelete}){
const[form,setForm]=useState(initial||EMPTY_FORM);
const[tab,setTab]=useState('write');
const[previewHtml,setPreviewHtml]=useState('');
const[previewToc,setPreviewToc]=useState([]);
const[previewError,setPreviewError]=useState('');
const[previewing,setPreviewing]=useState(false);
const[busy,setBusy]=useState(false);
const[errors,setErrors]=useState({});
const[showSeo,setShowSeo]=useState(false);
const[dirty,setDirty]=useState(false);
const[restored,setRestored]=useState(false);
const[coverBusy,setCoverBusy]=useState(false);
const bodyRef=useRef(null);
const savedRef=useRef(false);
const images=useImageInsert({
textarea:bodyRef,
purpose:'guide_image',
alsoUses:()=>form.cover_url,
update:(fn)=>{
setForm((f)=>({...f,body_markdown:fn(f.body_markdown||'')}));
setErrors((prev)=>(prev.body_markdown?{...prev,body_markdown:undefined}:prev));
setDirty(true);
},
});
const uploading=images.busy||coverBusy;
const coverSeen=useRef(false);
if(form.cover_url)coverSeen.current=true;

const maxBody=limits?.max_body_chars||100000;
const maxSummary=limits?.max_summary_chars||500;
const maxTags=limits?.max_tags||8;
const coversAllowed=limits?.allow_cover_images!==false;
const draftKey=`mh_guide_draft_${articleId||'new'}`;

useEffect(()=>{
setForm(initial||EMPTY_FORM);
setErrors({});
setDirty(false);
},[initial]);



useEffect(()=>{
const start=initial||(articleId?null:EMPTY_FORM);
if(dirty||!start)return;
try{
const stored=JSON.parse(sessionStorage.getItem(draftKey)||'null');
const draft=stored&&typeof stored==='object'?formFromDraft(stored):null;
if(draft&&!sameForm(draft,start)){
setForm(draft);
setDirty(true);
setRestored(true);
}
}catch{}
},[draftKey,initial]);

useEffect(()=>{
if(!dirty)return undefined;
const timer=setTimeout(()=>{
try{sessionStorage.setItem(draftKey,JSON.stringify(form));}catch{}
},800);
return()=>clearTimeout(timer);
},[form,dirty,draftKey]);

useEffect(()=>{
if(!dirty)return undefined;
const warn=(e)=>{e.preventDefault();e.returnValue='';};
window.addEventListener('beforeunload',warn);
return()=>window.removeEventListener('beforeunload',warn);
},[dirty]);

const slug=(form.slug||'').trim()||slugFromTitle(form.title);
const tags=splitTags(form.tags);

useEffect(()=>{
if(tab!=='preview')return undefined;
const body=(form.body_markdown||'').trim();
if(!body){
setPreviewHtml('');
setPreviewToc([]);
setPreviewError('');
setPreviewing(false);
return undefined;
}
let cancelled=false;
setPreviewing(true);
const timer=setTimeout(()=>{
guidesApi
.preview(body)
.then((res)=>{
if(cancelled)return;
setPreviewHtml(res.body_html||'');
setPreviewToc(res.toc||[]);
setPreviewError('');
})
.catch((err)=>{
if(cancelled)return;


setPreviewError(formatApiError(err)||t('guides.previewFailed'));
setPreviewHtml('');
setPreviewToc([]);
})
.finally(()=>{if(!cancelled)setPreviewing(false);});
},250);
return()=>{cancelled=true;clearTimeout(timer);};
},[tab,form.body_markdown]);

function setField(key){
return(e)=>{
const value=e.target.value;
setForm((f)=>({...f,[key]:value}));
setErrors((prev)=>(prev[key]?{...prev,[key]:undefined}:prev));
setDirty(true);
};
}


function applyMarkdown(action){
const field=bodyRef.current;
if(!field)return;
const start=field.selectionStart??0;
const end=field.selectionEnd??0;
const value=field.value;
const selected=value.slice(start,end);
const{text,caret}=action(selected,value,start);
const next=value.slice(0,start)+text+value.slice(end);
setForm((f)=>({...f,body_markdown:next}));
setDirty(true);
requestAnimationFrame(()=>{
field.focus();
const at=start+(caret??text.length);
field.setSelectionRange(at,at);
});
}

const wrap=(marker,placeholder)=>(selected)=>({
text:`${marker}${selected||placeholder}${marker}`,
caret:selected?undefined:marker.length+placeholder.length+marker.length,
});

const linePrefix=(prefix,placeholder)=>(selected,value,start)=>{
const atLineStart=start===0||value[start-1]==='\n';
const lead=atLineStart?'':'\n';
const lines=(selected||placeholder).split('\n');
return{text:lead+lines.map((line)=>`${prefix}${line}`).join('\n')};
};

const TOOLBAR=[
{label:'B',title:t('guides.bold'),action:wrap('**','bold text')},
{label:'I',title:t('guides.italic'),action:wrap('*','italic text')},
{label:'H2',title:t('guides.heading'),action:linePrefix('## ',t('guides.sectionHeading'))},
{label:t('guides.toolbarList'),title:t('guides.bulletedList'),action:linePrefix('- ','item')},
{label:'1.',title:t('guides.numberedList'),action:linePrefix('1. ','item')},
{label:t('guides.quote'),title:t('guides.quote'),action:linePrefix('> ','quoted text')},
{label:t('guides.code'),title:t('guides.code'),action:wrap('`','code')},
{
label:t('guides.toolbarBlock'),
title:t('guides.codeBlock'),
action:(selected)=>({text:`\n\`\`\`\n${selected||'code'}\n\`\`\`\n`}),
},
{
label:t('guides.link'),
title:t('guides.link'),
action:(selected)=>({text:`[${selected||'link text'}](https://)`}),
},
];

function setCover(url){
setForm((f)=>({...f,cover_url:url}));
setDirty(true);
}

function setCoverError(message){
setErrors((prev)=>({...prev,cover:message||undefined}));
}

async function save(submit){
if(uploading)return;
const found=validateGuide(form,limits);
setErrors(found);
if(Object.keys(found).some((k)=>found[k])){
setTab('write');
showToast(t('guides.someFieldsNeedAttentionBefore'),'error');
return;
}
setBusy(true);
try{
const body=payloadFromForm(form,submit);
const res=articleId
?await guidesApi.propose(articleId,body)
:await guidesApi.createArticle(body);
showToast(submit?t('guides.sentToStaffForReview'):t('guides.draftSaved'));
savedRef.current=true;
setDirty(false);
setRestored(false);
try{sessionStorage.removeItem(draftKey);}catch{}
onSaved?.(res);
}catch(err){
showToast(formatApiError(err)||t('guides.saveFailed'),'error');
}finally{
setBusy(false);
}
}

const state=article?statusChip(article):t('guides.draft');
const sentBack=sentBackNote(article);

return html`
    <form class="mcsh-editor" onSubmit=${(e)=>{e.preventDefault();save(true);}}>
      ${sentBack&&html`
        <div class="mcsh-guide-banner mcsh-guide-banner--warn" role="status">
          <strong>${t(sentBack.decision==='changes_requested'?'guides.reviewChangesTitle':'guides.reviewRejectedTitle')}</strong>
          ${sentBack.note&&html`<p class="mcsh-guide-mod-quote">${sentBack.note}</p>`}
          <p class="mcsh-muted">${t('guides.reviewResubmitLine')}</p>
        </div>
      `}
      <div class="mcsh-forum-layout">
        <div class="mcsh-forum-main">
          <section class="mcsh-forum-block">
            <div class="mcsh-forum-block-head">
              <div class="mcsh-forum-tabs">
                <button
                  type="button"
                  class=${`mcsh-forum-tab ${tab==='write'?'is-active':''}`}
                  aria-pressed=${String(tab==='write')}
                  onClick=${()=>setTab('write')}
                >${t('guides.write')}</button>
                <button
                  type="button"
                  class=${`mcsh-forum-tab ${tab==='preview'?'is-active':''}`}
                  aria-pressed=${String(tab==='preview')}
                  onClick=${()=>setTab('preview')}
                >${t('guides.preview')}</button>
              </div>
              <${EditorCounter} used=${(form.body_markdown||'').length} max=${maxBody} />
            </div>

            ${tab==='write'?html`
              <div class="mcsh-editor-pane">
                <${EditorField} label=${t('guides.title')} error=${errors.title}>
                  <input
                    class="mcsh-input mcsh-editor-title"
                    value=${form.title}
                    maxLength=${200}
                    placeholder=${t('guides.howToTunePaperFor')}
                    onInput=${setField('title')}
                  />
                <//>
                <${EditorField}
                  label=${t('guides.summary')}
                  hint=${t('guides.oneLineShownInThe')}
                  error=${errors.summary}
                >
                  <input
                    class="mcsh-input"
                    value=${form.summary}
                    maxLength=${maxSummary}
                    onInput=${setField('summary')}
                  />
                <//>
                <${EditorField} label=${t('guides.guide')} error=${errors.body_markdown}>
                  <div class="mcsh-editor-toolbar" role="toolbar" aria-label=${t('guides.formatting')}>
                    ${TOOLBAR.map((item)=>html`
                      <button
                        key=${item.label}
                        type="button"
                        class="mcsh-editor-tool"
                        title=${item.title}
                        aria-label=${item.title}
                        onClick=${()=>applyMarkdown(item.action)}
                      >${item.label}</button>
                    `)}
                    ${images.enabled?html`<${ImageToolButton} variant="guide" onOpen=${images.open} />`:null}
                    <span class="mcsh-editor-tool-hint mcsh-muted">${t('guides.markdown')}</span>
                  </div>
                  <textarea dir="auto"
                    ref=${bodyRef}
                    class=${`mcsh-input mcsh-editor-body${images.over?' is-drop-over':''}`}
                    rows="22"
                    maxlength="200000"
                    value=${form.body_markdown}
                    placeholder=${'## Before you start\n\nMarkdown works here: headings, lists, code blocks and tables.'}
                    onInput=${setField('body_markdown')}
                    ...${images.bind}
                  />
                <//>
                ${restored&&html`
                  <p class="mcsh-muted text-sm">
                    ${t('guides.restoredTheCopyYouWere')}
                  </p>
                `}
              </div>
            `:html`
              <div class="mcsh-editor-pane">
                <h1 class="mcsh-editor-preview-title">${form.title||'Untitled guide'}</h1>
                ${form.summary&&html`<p class="mcsh-lede">${form.summary}</p>`}
                ${previewing&&html`<p class="mcsh-muted">${t('guides.rendering')}</p>`}
                ${previewError&&html`
                  <p class="mcsh-warn-text" role="alert">${previewError}</p>
                `}
                ${!previewing&&!previewError&&!previewHtml&&html`
                  <p class="mcsh-muted">${t('guides.writeSomethingInTheWrite')}</p>
                `}
                ${previewToc.length>0&&html`
                  <nav class="mcsh-editor-toc" aria-label=${t('guides.sectionsInThisGuide')}>
                    <span class="mcsh-muted text-sm">${t('guides.sections')}</span>
                    <ol>
                      ${previewToc.map((item)=>html`
                        <li key=${item.anchor} class=${`mcsh-guide-toc-l${item.level}`}>${item.title}</li>
                      `)}
                    </ol>
                  </nav>
                `}
                <div class="mcsh-guide-prose" dir="auto" dangerouslySetInnerHTML=${{__html:previewHtml}} />
              </div>
            `}

            <div class="mcsh-editor-actions">
              <span class="mcsh-editor-state">${state}</span>
              <span class="mcsh-editor-spacer"></span>
              ${articleId&&onDelete&&html`
                <button type="button" class="mcsh-btn mcsh-btn-danger" disabled=${busy} onClick=${onDelete}>
                  <${Icon} name="trash" size=${14} /> ${t('guides.deleteGuide')}
                </button>
              `}
              ${article?.has_pending_proposal&&onWithdraw&&html`
                <button type="button" class="mcsh-btn mcsh-btn-ghost" disabled=${busy} onClick=${onWithdraw}>
                  ${t('guides.withdrawProposal')}
                </button>
              `}
              <button type="button" class="mcsh-btn mcsh-btn-ghost" disabled=${busy||uploading} onClick=${()=>save(false)}>
                ${t('guides.saveDraft')}
              </button>
              <button type="submit" class="mcsh-btn mcsh-btn-accent" disabled=${busy||uploading}>
                ${busy?t('guides.saving'):uploading?t('images.uploadingImages'):t('guides.submitForReview')}
              </button>
            </div>
          </section>
        </div>

        <aside class="mcsh-forum-side">
          <section class="mcsh-forum-widget">
            <h2 class="mcsh-forum-widget-head">${t('guides.details')}</h2>
            <div class="mcsh-forum-widget-body">
              <${EditorField} label=${t('guides.category')} error=${errors.category}>
                <${Select}
                  value=${form.category}
                  options=${[
{value:'',label:t('guides.uncategorised')},
...categories.map((c)=>({value:c,label:categoryLabel(c)})),
]}
                  onChange=${(value)=>setField('category')({target:{value}})}
                />
              <//>
              <${EditorField} label=${t('guides.difficulty')}>
                <${Select}
                  value=${form.difficulty}
                  options=${[
{value:'',label:t('guides.notSet')},
...difficulties.map((d)=>({value:d,label:difficultyLabel(d)})),
]}
                  onChange=${(value)=>setField('difficulty')({target:{value}})}
                />
              <//>
              <${EditorField}
                label=${t('guides.tags')}
                hint=${t('guides.tagsHint',{count:tags.length,max:maxTags})}
                error=${errors.tags}
              >
                <input class="mcsh-input" maxlength="700" value=${form.tags} placeholder="paper, performance" onInput=${setField('tags')} />
              <//>
              ${tags.length>0&&html`
                <div class="mcsh-editor-tags">
                  ${tags.map((item)=>html`<span class="mcsh-editor-tag" key=${item}>${item}</span>`)}
                </div>
              `}
            </div>
          </section>

          ${coversAllowed&&(images.enabled||coverSeen.current)&&html`
            <section class="mcsh-forum-widget">
              <h2 class="mcsh-forum-widget-head">${t('guides.coverImage')}</h2>
              <div class="mcsh-forum-widget-body">
                <${CoverField}
                  value=${form.cover_url}
                  config=${images.config}
                  keep=${form.body_markdown}
                  error=${errors.cover}
                  onError=${setCoverError}
                  onChange=${setCover}
                  onBusy=${setCoverBusy}
                />
              </div>
            </section>
          `}

          <section class="mcsh-forum-widget">
            <h2 class="mcsh-forum-widget-head">${t('guides.searchAppearance')}</h2>
            <div class="mcsh-forum-widget-body">
              <p class="mcsh-editor-url">
                <span class="mcsh-muted">${t('guides.address')}</span>
                <code>${base}/${slug||'…'}</code>
              </p>
              <button
                type="button"
                class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm"
                onClick=${()=>setShowSeo((v)=>!v)}
              >${showSeo?t('guides.hide'):t('guides.editAddressAndSeo')}</button>
              ${showSeo&&html`
                <div class="mcsh-editor-seo">
                  <${EditorField}
                    label=${t('guides.urlSlug')}
                    hint=${t('guides.leaveBlankToFollowThe')}
                    error=${errors.slug}
                  >
                    <input class="mcsh-input" maxlength="120" value=${form.slug} placeholder=${slugFromTitle(form.title)} onInput=${setField('slug')} />
                  <//>
                  <${EditorField} label=${t('guides.seoTitle')} error=${errors.seo_title}>
                    <input class="mcsh-input" value=${form.seo_title} maxLength=${160} onInput=${setField('seo_title')} />
                  <//>
                  <${EditorField} label=${t('guides.seoDescription')} error=${errors.seo_description}>
                    <textarea class="mcsh-input" rows="3" value=${form.seo_description} maxLength=${320} onInput=${setField('seo_description')} />
                  <//>
                </div>
              `}
            </div>
          </section>

          <section class="mcsh-forum-widget">
            <h2 class="mcsh-forum-widget-head">${t('guides.publishing')}</h2>
            <div class="mcsh-forum-widget-body">
              <p class="mcsh-muted mcsh-editor-note">
                <strong>${t('guides.saveDraft')}</strong> ${t('guides.publishingSaveDraftNote')}
              </p>
              <p class="mcsh-muted mcsh-editor-note">
                <strong>${t('guides.submitForReview')}</strong> ${t('guides.publishingSubmitNote')}
              </p>
              ${articleId&&html`
                <${EditorField}
                  label=${t('guides.changeNote')}
                  hint=${t('guides.whatChangedForWhoeverReviews')}
                  error=${errors.change_note}
                >
                  <input
                    class="mcsh-input"
                    value=${form.change_note}
                    maxLength=${500}
                    placeholder=${t('guides.changeNotePlaceholder')}
                    onInput=${setField('change_note')}
                  />
                <//>
              `}
            </div>
          </section>
        </aside>
      </div>
      ${images.dialog}
    </form>
  `;
}

export function CommunityGuideNewPage(){
const branding=useBranding();
const enabled=guidesEnabled(branding);
const base=guidesBase(branding);
const kb=branding?.community_knowledgebase||{};
const categories=kb.categories||[];
const difficulties=kb.difficulties||[];

if(branding&&branding.community_knowledgebase&&!enabled)return html`<${FeatureOff} />`;

return html`
    <${CommunityPageFrame}
      branding=${branding}
      active="new"
      pageClass="mcsh-community-hub"
      trail=${[{href:communityPathPrefix(branding),label:t('guides.community')},{href:base,label:t('guides.guides')}]}
      title=${t('guides.writeAGuide')}
      lede=${t('guides.draftsStayPrivateToYou')}
    >
            <${GuideEditor}
              base=${base}
              categories=${categories}
              difficulties=${difficulties}
              limits=${kb}
              onSaved=${(res)=>{
const s=res?.content?.slug||res?.proposed?.slug||res?.slug;
if(s)navigate(`${base}/${s}/edit`);
else navigate(`${base}/mine`);
}}
            />
    <//>
  `;
}

export function CommunityGuideEditPage({slug:slugProp}){
const branding=useBranding();
const enabled=guidesEnabled(branding);
const base=guidesBase(branding);
const slug=slugProp||'';
const kb=branding?.community_knowledgebase||{};
const categories=kb.categories||[];
const difficulties=kb.difficulties||[];
const[article,setArticle]=useState(null);
const[loading,setLoading]=useState(true);
const[error,setError]=useState('');

useEffect(()=>{
setDocumentMeta({
title:buildTitle(t('guides.editGuide'),t('guides.guides')),
description:t('guides.editYourCommunityGuideProposal'),
});
},[]);

useEffect(()=>{
let cancelled=false;
(async()=>{
setLoading(true);
try{
const mine=await guidesApi.myArticles();
const hit=(mine.items||[]).find((i)=>i.slug===slug||i.public_path?.endsWith(`/${slug}`));
if(!hit)throw new Error(t('guides.articleNotFoundInYour'));
const full=await guidesApi.getArticle(hit.id,'proposed');
if(cancelled)return;
setArticle(full);
setError('');
}catch(err){
if(!cancelled){
setError(formatApiError(err)||t('guides.failedToLoad'));
setArticle(null);
}
}finally{
if(!cancelled)setLoading(false);
}
})();
return()=>{cancelled=true;};
},[slug,base]);

const tip=article?.proposed||article?.content||article?.live;


const initial=useMemo(()=>formFromRevision(tip),[tip]);

async function withdraw(){
try{
await guidesApi.withdraw(article.id);
showToast(t('guides.proposalWithdrawn'));
setArticle(await guidesApi.getArticle(article.id,'proposed'));
}catch(err){
showToast(formatApiError(err),'error');
}
}

const{confirm,modal:confirmModal}=useConfirm();
const remove=()=>deleteGuide(article,{confirm,base});

if(branding&&branding.community_knowledgebase&&!enabled)return html`<${FeatureOff} />`;

return html`
    <${CommunityPageFrame}
      branding=${branding}
      active="mine"
      pageClass="mcsh-community-hub"
      trail=${[
{href:communityPathPrefix(branding),label:t('guides.community')},
{href:base,label:t('guides.guides')},
{href:`${base}/mine`,label:t('guides.myArticles')},
]}
      title=${article?.status==='published'?t('guides.editGuide'):t('guides.editDraft')}
      lede=${article?.status==='published'
?t('guides.readersKeepSeeingTheLive')
:t('guides.saveAsYouGoSubmit')}
    >
            ${loading?html`<${PageSkeleton} shape="form" />`:null}
            ${error&&html`<p class="mcsh-warn-text">${error}</p>`}
            ${!loading&&article&&html`
              <${GuideEditor}
                articleId=${article.id}
                initial=${initial}
                article=${article}
                base=${base}
                categories=${categories}
                difficulties=${difficulties}
                limits=${kb}
                onWithdraw=${withdraw}
                onDelete=${remove}
                onSaved=${async()=>{
setArticle(await guidesApi.getArticle(article.id,'proposed'));
}}
              />
            `}
            ${confirmModal}
    <//>
  `;
}








async function deleteGuide(item,{confirm,base,onDone}={}){
const title=item?.title||item?.content?.title||item?.proposed?.title||item?.slug||'';
const ok=await confirm({
title:t('guides.deleteGuideTitle'),
body:html`<p>${t('guides.deleteGuideBody',{title})}</p>`,
confirmLabel:t('guides.deleteGuide'),
cancelLabel:t('guides.keepGuide'),
danger:true,
icon:'trash',
});
if(!ok)return false;
try{
await guidesApi.deleteArticle(item.id);
}catch(err){
showToast(formatApiError(err)||t('guides.thatDidNotWork'),'error');
return false;
}
showToast(t('guides.guideDeleted'));
if(onDone)onDone(item);
else navigate(`${base}/mine`);
return true;
}

const MINE_FILTERS=[
{value:'',labelKey:'guides.filterAll'},
{value:'live',labelKey:'guides.filterLive'},
{value:'pending',labelKey:'guides.filterWaitingOnStaff'},
{value:'draft',labelKey:'guides.filterDrafts'},
{value:'sent_back',labelKey:'guides.filterSentBack'},
];

function mineBucket(item){
if(item.proposal_status==='pending')return'pending';
if(SENT_BACK.has(item.proposal_status))return'sent_back';
if(item.status==='published')return'live';
return'draft';
}

const NOTICE_KEYS={
proposal_approved:'guides.noticeApproved',
proposal_rejected:'guides.noticeRejected',
proposal_changes_requested:'guides.noticeChangesRequested',
proposal_pending:'guides.noticePending',
moderation_needed:'guides.noticeModerationNeeded',
comment_pending:'guides.noticeCommentPending',
};

function noticeText(notice){
const title=notice.payload?.title||notice.payload?.slug||t('guides.aGuide');
return t(NOTICE_KEYS[notice.kind]||'guides.noticeUpdated',{title});
}


function noticeNote(notice){
const payload=notice.payload||{};
return String(payload.note??payload.reason??'').trim();
}


function rowNote(item){
const note=String(item.review_note||item.rejection_reason||'').trim();
if(!note||!SENT_BACK.has(item.proposal_status))return'';
return t(item.proposal_status==='changes_requested'?'guides.rowChangesNote':'guides.rowRejectedNote',{note});
}

export function CommunityGuidesMinePage(){
const branding=useBranding();
const enabled=guidesEnabled(branding);
const base=guidesBase(branding);
const canWrite=Boolean(branding?.community_knowledgebase)&&branding.community_knowledgebase.allow_customer_contrib!==false;
const[bucket,setBucket]=useState('');



const read=useKeptResource(
'guides:mine',
()=>Promise.all([
guidesApi.myArticles(),
guidesApi.notifications().catch(()=>({items:[]})),
]).then(([mine,notes])=>({mine,notes:notes.items||[]})),
{words:(err)=>formatApiError(err)||t('guides.couldNotLoadYourGuides')},
);
const items=read.data?.mine?.items||[];
const isMod=Boolean(read.data?.mine?.is_moderator);
const notifications=read.data?.notes||[];
const loading=!read.data&&!read.error;
const error=read.data?'':read.error;
const setItems=(next)=>read.setData((now)=>({
...now,
mine:{...now.mine,items:typeof next==='function'?next(now.mine.items||[]):next},
}));
const setNotifications=(next)=>read.setData((now)=>({
...now,
notes:typeof next==='function'?next(now.notes||[]):next,
}));

async function dismiss(id){
setNotifications((prev)=>prev.filter((n)=>n.id!==id));
try{await guidesApi.markNotificationRead(id);}catch{}
}

const{confirm,modal:confirmModal}=useConfirm();
const remove=(item)=>deleteGuide(item,{
confirm,
base,
onDone:()=>setItems((prev)=>prev.filter((i)=>i.id!==item.id)),
});

if(branding&&branding.community_knowledgebase&&!enabled)return html`<${FeatureOff} />`;

const unread=notifications.filter((n)=>!n.read_at);
const shown=bucket?items.filter((i)=>mineBucket(i)===bucket):items;

return html`
    <${CommunityPageFrame}
      branding=${branding}
      active="mine"
      isMod=${isMod}
      pageClass="mcsh-community-hub"
      trail=${[{href:communityPathPrefix(branding),label:t('guides.community')},{href:base,label:t('guides.guides')}]}
      title=${t('guides.myArticles')}
      lede=${t('guides.draftsLiveGuidesAndAnything')}
    >
            <section class="mcsh-forum-block">
              <div class="mcsh-forum-block-head">
                <div><h2>${t('guides.yourGuides')}</h2><p>${items.length} in total.</p></div>
                ${canWrite&&html`
                  <a class="mcsh-btn mcsh-btn-accent mcsh-btn--sm" href=${`${base}/new`} onClick=${go(`${base}/new`)}>
                    ${t('guides.writeAGuide')}
                  </a>
                `}
              </div>
              ${items.length>0&&html`
                <div class="mcsh-guide-mine-filters" role="tablist" aria-label=${t('guides.filterYourGuides')}>
                  ${MINE_FILTERS.map((f)=>{
const count=f.value
?items.filter((i)=>mineBucket(i)===f.value).length
:items.length;
if(f.value&&!count)return null;
return html`
                      <button
                        key=${f.value||'all'}
                        type="button"
                        role="tab"
                        aria-selected=${bucket===f.value}
                        class=${`mcsh-guide-mine-filter ${bucket===f.value?'is-active':''}`}
                        onClick=${()=>setBucket(f.value)}
                      >${t(f.labelKey)} (${count})</button>
                    `;
})}
                </div>
              `}
              ${loading?html`<${SkeletonRows} rows=${3} height="3rem" />`:null}
              ${!loading&&error&&html`
                <p class="mcsh-forum-empty mcsh-warn-text">${error}</p>
              `}
              ${!loading&&!error&&items.length===0&&html`
                <p class="mcsh-forum-empty">
                  Nothing yet. A guide can be as short as the thing you wish somebody
                  had told you.
                </p>
              `}
              ${!loading&&!error&&items.length>0&&shown.length===0&&html`
                <p class="mcsh-forum-empty">${t('guides.nothingInThatStateRight')}</p>
              `}
              ${shown.map((item)=>{
const href=`${base}/${item.slug}/edit`;
return html`
                  <article class="mcsh-forum-row mcsh-guide-mine-row" key=${item.id}>
                    <span class="mcsh-forum-icon" aria-hidden="true">${categoryIcon('guides',item.category)}</span>
                    <span class="mcsh-forum-main-cell">
                      <span class="mcsh-forum-title">
                        <a class="mcsh-guide-mine-link" href=${href} onClick=${go(href)}>${item.title||item.slug}</a>
                        <span class="mcsh-editor-status">${statusChip(item)}</span>
                      </span>
                      <p class="mcsh-forum-desc">
                        ${rowNote(item)||`${base}/${item.slug}`}
                      </p>
                    </span>
                    <span class="mcsh-forum-stats">
                      <span class="mcsh-forum-stat">
                        <strong>${item.view_count??0}</strong> ${t('guides.viewsWord')}
                      </span>
                      <span class="mcsh-forum-stat mcsh-guide-mine-age" title=${fmtWhen(item.updated_at)}>
                        ${fmtAge(item.updated_at)||'—'}
                      </span>
                    </span>
                    <span class="mcsh-forum-last mcsh-guide-mine-actions">
                      <a class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm" href=${href} onClick=${go(href)}>
                        <${Icon} name="pencil" size=${13} /> ${t('guides.edit')}
                      </a>
                      <button
                        type="button"
                        class="mcsh-btn mcsh-btn-danger mcsh-btn--sm"
                        aria-label=${t('guides.deleteGuideNamed',{title:item.title||item.slug})}
                        onClick=${()=>remove(item)}
                      >
                        <${Icon} name="trash" size=${13} /> ${t('guides.delete')}
                      </button>
                    </span>
                  </article>
                `;
})}
            </section>

            ${unread.length>0&&html`
              <section class="mcsh-forum-block mcsh-guide-notices">
                <div class="mcsh-forum-block-head"><div><h2>${t('guides.updates')}</h2></div></div>
                <ul class="mcsh-guide-notice-list">
                  ${unread.slice(0,5).map((n)=>html`
                    <li key=${n.id}>
                      <span>
                        ${noticeText(n)}
                        ${noticeNote(n)&&html`<br /><span class="mcsh-muted">${t('guides.noticeNote',{note:noticeNote(n)})}</span>`}
                      </span>
                      <button type="button" class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm" onClick=${()=>dismiss(n.id)}>${t('guides.dismiss')}</button>
                    </li>
                  `)}
                </ul>
              </section>
            `}
            ${confirmModal}
    <//>
  `;
}

export function CommunityGuidesModerationPage(){
const branding=useBranding();
const enabled=guidesEnabled(branding);
const base=guidesBase(branding);
const[queue,setQueue]=useState(null);
const[selected,setSelected]=useState(null);
const[diff,setDiff]=useState(null);
const[note,setNote]=useState('');
const[conflict,setConflict]=useState('');
const[deciding,setDeciding]=useState(false);
const[loading,setLoading]=useState(true);
const[denied,setDenied]=useState(false);
const[busy,setBusy]=useState(false);
const[commentReject,setCommentReject]=useState({id:null,reason:''});

async function load(){
setLoading(true);
try{
setQueue(await guidesApi.moderationQueue());
setDenied(false);
}catch(err){

if(err?.status===403)setDenied(true);
else showToast(formatApiError(err)||t('guides.couldNotLoadTheQueue'),'error');
setQueue(null);
}finally{
setLoading(false);
}
}

async function act(fn,okMessage){
if(busy)return;
setBusy(true);
try{
await fn();
showToast(okMessage);
await load();
}catch(err){
showToast(formatApiError(err)||t('guides.thatDidNotWork'),'error');
}finally{
setBusy(false);
}
}

async function rejectComment(id,why){
if(!why.trim())return;
await act(()=>guidesApi.rejectComment(id,why.trim()),t('guides.commentRejected'));
setCommentReject({id:null,reason:''});
}

useEffect(()=>{
load();
},[base]);

async function openItem(item){
if(item.id!==selected?.id)setNote('');
setSelected(item);
setConflict('');
try{
setDiff(await guidesApi.diff(item.id));
}catch(err){
showToast(formatApiError(err),'error');
setDiff(null);
}
}


const revisionId=diff?.proposed?.revision_id??diff?.proposed_revision_id??selected?.proposed_revision_id??null;

async function decide(kind){
if(!selected||deciding)return;
const text=note.trim();
if(kind!=='approve'&&text.length<3){
showToast(t('guides.noteTooShort'),'error');
return;
}
setDeciding(true);
try{
if(kind==='approve')await guidesApi.approve(selected.id,{note:text,revisionId});
else if(kind==='reject')await guidesApi.reject(selected.id,text,{revisionId});
else await guidesApi.requestChanges(selected.id,text,{revisionId});
showToast(t({approve:'guides.proposalAppliedNowLive',reject:'guides.proposalRejectedToast',changes:'guides.changesRequestedToast'}[kind]));
setNote('');
setConflict('');
setSelected(null);
setDiff(null);
await load();
}catch(err){
if(err?.status===409)setConflict(formatApiError(err));
else showToast(formatApiError(err),'error');
}finally{
setDeciding(false);
}
}

if(branding&&branding.community_knowledgebase&&!enabled)return html`<${FeatureOff} />`;

if(denied){
return html`
      <${CommunityPageFrame}
        branding=${branding}
        active="guides"
        pageClass="mcsh-community-hub"
        trail=${[{href:communityPathPrefix(branding),label:t('guides.community')},{href:base,label:t('guides.guides')}]}
        title=${t('guides.moderation')}
        lede=${t('guides.reviewingGuidesIsAModerator')}
      >
            <section class="mcsh-forum-block">
              <p class="mcsh-forum-empty">
                ${t('guides.thisAccountIsNotA')}
                ${' '}<a class="mcsh-link" href=${base} onClick=${go(base)}>${t('guides.backToGuides')}</a>
              </p>
            </section>
      <//>
    `;
}

const articles=queue?.articles||[];
const comments=queue?.comments||[];
const reports=queue?.reports||[];

return html`
    <${CommunityPageFrame}
      branding=${branding}
      active="moderation"
      isMod=${true}
      pageClass="mcsh-community-hub"
      trail=${[{href:communityPathPrefix(branding),label:t('guides.community')},{href:base,label:t('guides.guides')}]}
      title=${t('guides.moderation')}
      lede=${t('guides.approveAppliesTheProposalTo')}
    >
          <div class="mcsh-guide-mod-grid">
            <div>
              ${loading?html`<${SkeletonRows} rows=${3} height="3rem" />`:null}
              ${!loading&&queue&&html`
                <h2>Proposals (${articles.length})</h2>
                <ul class="mcsh-guide-mine-list">
                  ${articles.map((a)=>html`
                    <li key=${a.id} class=${selected?.id===a.id?'is-selected':''}>
                      <button type="button" class="mcsh-link mcsh-linkbtn" onClick=${()=>openItem(a)}>
                        ${a.title||a.slug}
                      </button>
                      <span class="mcsh-muted"> · ${a.author_display_name||''}</span>
                    </li>
                  `)}
                  ${articles.length===0&&html`<li class="mcsh-muted">${t('guides.nothingWaiting')}</li>`}
                </ul>

                <h2>Comments (${comments.length})</h2>
                <ul class="mcsh-guide-mine-list">
                  ${comments.map((c)=>html`
                    <li key=${c.id}>
                      <p class="mcsh-guide-mod-quote">${c.body_markdown}</p>
                      <span class="mcsh-muted">on ${c.slug}</span>
                      <span class="mcsh-guides-actions">
                        <button
                          type="button"
                          class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm"
                          disabled=${busy}
                          onClick=${()=>act(()=>guidesApi.approveComment(c.id),t('guides.commentApproved'))}
                        >${t('guides.approve')}</button>
                        <button
                          type="button"
                          class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm"
                          disabled=${busy}
                          onClick=${()=>setCommentReject(
commentReject.id===c.id?{id:null,reason:''}:{id:c.id,reason:''},
)}
                        >${t('guides.reject')}</button>
                      </span>
                      ${commentReject.id===c.id&&html`
                        <form
                          class="mcsh-guide-mod-reject"
                          onSubmit=${(e)=>{e.preventDefault();rejectComment(c.id,commentReject.reason);}}
                        >
                          <label class="mcsh-sr-only" for=${`reject-${c.id}`}>${t('guides.whyThisCommentIsRejected')}</label>
                          <input
                            id=${`reject-${c.id}`}
                            class="mcsh-input"
                            maxlength="500"
                            placeholder=${t('guides.whyIsThisBeingRejected')}
                            value=${commentReject.reason}
                            onInput=${(e)=>setCommentReject({id:c.id,reason:e.target.value})}
                          />
                          <button
                            type="submit"
                            class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm"
                            disabled=${busy||!commentReject.reason.trim()}
                          >${t('guides.confirm')}</button>
                        </form>
                      `}
                    </li>
                  `)}
                  ${comments.length===0&&html`<li class="mcsh-muted">${t('guides.nothingWaiting')}</li>`}
                </ul>

                <h2>Reports (${reports.length})</h2>
                <ul class="mcsh-guide-mine-list">
                  ${reports.map((r)=>html`
                    <li key=${r.id}>
                      <p class="mcsh-guide-mod-quote">${r.reason}</p>
                      <span class="mcsh-muted">
                        ${r.comment_id?t('guides.onAComment'):t('guides.onTheGuide')}
                        ${r.article_title?` · ${r.article_title}`:''}
                      </span>
                      <span class="mcsh-guides-actions">
                        ${r.public_path&&html`
                          <a class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm" href=${r.public_path} onClick=${go(r.public_path)}>
                            ${t('guides.openGuide')}
                          </a>
                        `}
                        <button
                          type="button"
                          class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm"
                          disabled=${busy}
                          onClick=${()=>act(()=>guidesApi.resolveReport(r.id),t('guides.reportResolved'))}
                        >${t('guides.resolve')}</button>
                      </span>
                    </li>
                  `)}
                  ${reports.length===0&&html`<li class="mcsh-muted">${t('guides.nothingReported')}</li>`}
                </ul>
              `}
            </div>
            <div>
              ${selected&&diff&&html`
                <h2>${selected.title}</h2>
                ${(diff.change_note??diff.proposed?.change_note??selected.change_note)&&html`
                  <p class="mcsh-guide-mod-quote"><strong>${t('guides.authorNote')}</strong> ${diff.change_note??diff.proposed?.change_note??selected.change_note}</p>
                `}
                ${conflict&&html`
                  <p class="mcsh-warn-text" role="alert">
                    ${conflict}
                    ${' '}<button type="button" class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm" onClick=${()=>openItem(selected)}>${t('guides.reload')}</button>
                  </p>
                `}
                <label class="mcsh-editor-field">${t('guides.moderationNoteLabel')}
                  <textarea class="mcsh-input" rows="3" maxlength="1000" value=${note} onInput=${(e)=>setNote(e.target.value)} />
                  <span class="mcsh-muted">${t('guides.moderationNoteHint')}</span>
                </label>
                <div class="mcsh-guides-actions">
                  <button type="button" class="mcsh-btn mcsh-btn-accent" disabled=${deciding||Boolean(conflict)} onClick=${()=>decide('approve')}>${t('guides.approveApply')}</button>
                  <button type="button" class="mcsh-btn mcsh-btn-ghost" disabled=${deciding||Boolean(conflict)} onClick=${()=>decide('changes')}>${t('guides.requestChanges')}</button>
                  <button type="button" class="mcsh-btn mcsh-btn-ghost" disabled=${deciding||Boolean(conflict)} onClick=${()=>decide('reject')}>${t('guides.reject')}</button>
                </div>
                <h3>${t('guides.diff')}</h3>
                <ul class="mcsh-guide-diff">
                  ${(Array.isArray(diff.diff)?diff.diff:[]).map((d)=>html`
                    <li key=${d.field}>
                      <strong>${d.field}</strong>
                      <div class="mcsh-muted">${String(d.live??'—').slice(0,200)}</div>
                      <div>${String(d.proposed??'—').slice(0,200)}</div>
                    </li>
                  `)}
                  ${(Array.isArray(diff.diff)?diff.diff:[]).length===0&&html`<li class="mcsh-muted">${t('guides.noFieldChangesDetected')}</li>`}
                </ul>
                ${diff.proposed&&html`
                  <h3>${t('guides.proposedPreview')}</h3>
                  <div class="mcsh-guide-prose" dir="auto" dangerouslySetInnerHTML=${{__html:diff.proposed.body_html||''}} />
                `}
              `}
            </div>
          </div>
    <//>
  `;
}
