import{h}from'../vendor/preact.mjs';
import{useEffect,useMemo,useRef,useState}from'../vendor/hooks.mjs';
import htm from'../vendor/htm.mjs';
import{Breadcrumb}from'../components/community-ui.js';
import{CommunityChat,CommunityChatDiscord,CommunityChatWait,rememberedChatConfig}from'../components/community-chat.js';
import{
boardIcon,
categoryIcon,
CommunityPageFrame,
displayMotd,
ForumBlock,
ForumRow,
isRecent,
onServerIconError,
ratingLabel,
ServerCard,
serverIconClass,
serverIconSrc,
urlFiltersToSearch,
useUrlFilters,
Widget,
}from'../components/community-ui.js';
import{go}from'../lib/nav.js';
import{getCurrentHref,navigate}from'../router.js';
import{
communityApi,
communityChatEnabled,
communityEnabled,
communityInviteUrl,
communityPathPrefix,
communityServersEnabled,
brandName,
isCommunityBrandingPending,
onCommunityWake,
}from'../lib/community-api.js';
import{KEYS as communityKeys,read as readCommunity,warm as warmCommunity}from'../lib/community-store.js';
import{guidesEnabled,guidesBase}from'../lib/community-guides-api.js';
import{
forumBase,
forumEnabled,
forumIndexHref,
memberDirectoryEnabled,
membersBase,
profileHref,
}from'../lib/community-forum-api.js';
import{useBranding}from'../lib/branding.js';
import{useResource}from'../lib/panel-resource.js';
import{isLoggedIn}from'../auth.js';
import{fmtAge,fmtWhen,formatNumber}from'../lib/format.js';
import{buildTitle,setDocumentMeta}from'../lib/seo.js';
import{showToast}from'../components/toast.js';
import{Icon}from'../lib/icons.js';
import{useT}from'../lib/i18n.js';
import{Motd}from'../lib/motd.js';
import{Select}from'../components/select.js';
import{PageSkeleton,SkeletonCards,SkeletonRows}from'../components/skeleton.js';

const html=htm.bind(h);


const t=useT('community');


export function StarPicture({value,label}){
const lit=Math.round(Number(value)||0);
return html`
    <div class="mcsh-community-stars is-readonly" role="img" aria-label=${label}>
      ${[1,2,3,4,5].map((n)=>html`
        <span aria-hidden="true" class=${`mcsh-community-star ${n<=lit?'is-on':''}`}>★</span>
      `)}
    </div>
  `;
}

function StarPicker({value,label,onPick,busy}){
const[hover,setHover]=useState(0);
const lit=hover||Math.round(Number(value)||0);
return html`
    <div
      class="mcsh-community-stars"
      role="group"
      aria-label=${label}
      aria-busy=${busy?'true':undefined}
      onMouseLeave=${()=>setHover(0)}
    >
      ${[1,2,3,4,5].map((n)=>html`
        <button
          type="button"
          class=${`mcsh-community-star ${n<=lit?'is-on':''}`}
          aria-disabled=${busy?'true':undefined}
          aria-label=${t('hub.pickStars',{n})}
          onMouseEnter=${()=>setHover(n)}
          onFocus=${()=>setHover(n)}
          onBlur=${()=>setHover(0)}
          onClick=${()=>{if(!busy)onPick(n);}}
        >★</button>
      `)}
    </div>
  `;
}





function Stars({value,label,onPick,busy=false}){
return onPick
?html`<${StarPicker} value=${value} label=${label} onPick=${onPick} busy=${busy} />`
:html`<${StarPicture} value=${value} label=${label} />`;
}







export function ServerRating({server,signedIn,busy,onPick}){
const legacy=server.source==='legacy';
const mine=!legacy&&signedIn?Math.round(Number(server.user_rating)||0):0;
const average=Number(server.average_rating)||0;
const averageText=average?t('hub.ratingAverage',{average:average.toFixed(1)}):t('hub.ratingNone');
let caption;
if(legacy)caption=t('hub.ratingsClosedOldDirectory');
else if(!signedIn)caption=t('hub.logInToLeaveA');
else if(mine)caption=t('hub.yourRatingReplace',{rating:mine});
else caption=t('hub.pickAStarToLeave');
const label=mine?t('hub.yourRating',{rating:mine}):averageText;
return html`
    <${Stars} value=${mine||average} label=${label} onPick=${legacy?null:onPick} busy=${busy} />
    ${!mine&&html`<p class="mcsh-muted">${averageText}${server.total_ratings?` ${t('hub.ratingsCount',{count:server.total_ratings})}`:''}</p>`}
    <p class="mcsh-muted">${caption}</p>
  `;
}





export function pageWindow(current,total,span=1){
if(total<=1)return[];
const wanted=new Set([1,total]);
for(let page=current-span;page<=current+span;page+=1){
if(page>1&&page<total)wanted.add(page);
}
const out=[];
let previous=0;
for(const page of[...wanted].sort((a,b)=>a-b)){
if(previous&&page-previous>1)out.push('…');
out.push(page);
previous=page;
}
return out;
}







let lastOverview=null;






const SHAPE={guides:7,servers:5,forum:7,newest:3,recent:4,latest:6,members:6};


function ForumRowWait(){
return html`
    <span class="mcsh-forum-row mcsh-forum-row--wait mcsh-skel" aria-hidden="true">
      <span class="mcsh-forum-icon"></span>
      <span class="mcsh-forum-main-cell">
        <span class="mcsh-forum-title">&nbsp;</span>
        <p class="mcsh-forum-desc">&nbsp;</p>
      </span>
      <span class="mcsh-forum-stats"><span class="mcsh-forum-stat">&nbsp;</span></span>
      <span class="mcsh-forum-last-empty">&nbsp;</span>
    </span>
  `;
}


function WidgetWait({rows}){
return html`
    <ul class="mcsh-forum-widget-list" aria-hidden="true">
      ${Array.from({length:rows},(_,i)=>html`
        <li key=${i}>
          <span class="mcsh-forum-widget-wait mcsh-skel">
            <span class="mcsh-forum-widget-title">&nbsp;</span>
            <span class="mcsh-forum-widget-meta">&nbsp;</span>
          </span>
        </li>
      `)}
    </ul>
  `;
}

export function CommunityHubPage(){
const branding=useBranding();
const brandingPending=isCommunityBrandingPending(branding);
const[data,setData]=useState(()=>readCommunity(communityKeys.overview)||lastOverview);
const enabled=brandingPending||communityEnabled(branding);
const serversOn=data?.servers?.enabled??(brandingPending||communityServersEnabled(branding));
const guidesOn=data?.guides?.enabled??(brandingPending||guidesEnabled(branding));
const chatOn=data?.chat?.enabled??(brandingPending||communityChatEnabled(branding));
const invite=communityInviteUrl(branding);
const prefix=communityPathPrefix(branding);
const gBase=guidesBase(branding);
const fBase=forumBase(branding);


const fIndex=forumIndexHref(branding);
const mBase=membersBase(branding);
const forumOn=data?.forum?.enabled??(brandingPending||forumEnabled(branding));
const membersOn=data?.members?.enabled??(brandingPending||(
forumEnabled(branding)&&memberDirectoryEnabled(branding)
));

const[failed,setFailed]=useState(false);
const[query,setQuery]=useState('');
const[chatReady,setChatReady]=useState(false);
const[chatConfig,setChatConfig]=useState(()=>rememberedChatConfig());








useEffect(()=>{
let alive=true;
const load=({force=true}={})=>{
warmCommunity({force})
.then((next)=>{
if(!alive)return;
lastOverview=next;
setData(next);
setFailed(false);
})
.catch(()=>{
if(alive)setFailed(true);
});
};
load({force:false});
const stopWake=onCommunityWake(()=>load({force:true}));
return()=>{
alive=false;
stopWake();
};
},[]);



useEffect(()=>{
if(!data)return undefined;


const warm=()=>import('../components/forum-ui.js').then((m)=>m.warmForumViewer()).catch(()=>{});
if(typeof requestIdleCallback==='function'){
const idle=requestIdleCallback(warm,{timeout:2000});
return()=>cancelIdleCallback(idle);
}
const timer=setTimeout(warm,500);
return()=>clearTimeout(timer);
},[Boolean(data)]);




useEffect(()=>{
if(!chatOn){
setChatReady(false);
return undefined;
}
if(data?.chat){
setChatReady(true);
return undefined;
}


if(!data&&!failed)return undefined;
const start=()=>setChatReady(true);
if(typeof requestIdleCallback==='function'){
const idle=requestIdleCallback(start,{timeout:800});
return()=>cancelIdleCallback(idle);
}
const timer=setTimeout(start,200);
return()=>clearTimeout(timer);
},[chatOn,data,failed]);

const snapshotPending=!data&&!failed;
const stats=data?.stats||{};

const serverTags=(data?.servers?.tags||[])
.filter((tag)=>(tag.count??0)>0)
.slice()
.sort((a,b)=>(b.count-a.count)||String(a.name).localeCompare(String(b.name)))
.slice(0,8);
const guideCats=data?.guides?.categories||[];
if(data){
SHAPE.guides=guideCats.length||SHAPE.guides;
SHAPE.servers=serverTags.length||SHAPE.servers;
SHAPE.forum=(data.forum?.boards||[]).length||SHAPE.forum;
SHAPE.newest=(data.guides?.spotlight||[]).length||SHAPE.newest;
SHAPE.recent=(data.servers?.spotlight||[]).length||SHAPE.recent;
SHAPE.latest=Math.min((data.forum?.latest||[]).length,6)||SHAPE.latest;
SHAPE.members=Math.min((data.members?.items||[]).length,6)||SHAPE.members;
}


const searchPlaceholder=serversOn?t('hub.searchServers'):t('hub.searchGuides');
const onSearch=(e)=>{
e.preventDefault();
const q=query.trim();
if(!q)return;
const target=serversOn
?`${prefix}/servers?q=${encodeURIComponent(q)}`
:`${gBase}?q=${encodeURIComponent(q)}`;
go(target)(e);
};

if(!brandingPending&&branding&&!enabled){
return html`
      <${CommunityPageFrame}
        branding=${branding}
        active="index"
        title=${t('hub.minecraftCommunity')}
        lede=${t('hub.communityFeaturesAreNotAvailable')}
      >
        <p class="mcsh-muted">${t('hub.communityFeaturesAreNotAvailable')}</p>
      <//>
    `;
}

return html`
    <${CommunityPageFrame}
      branding=${branding}
      active="index"
      pageClass="mcsh-community-hub"
      title=${t('hub.minecraftCommunity')}
      lede=${t('hub.hubLede',{brand:brandName(branding)})}
    >
            ${failed?html`
              <p class="mcsh-warn-text">${t('hub.theCommunityIndexCouldNot')}</p>
            `:null}

            ${(serversOn||guidesOn)&&html`
              <form class="mcsh-community-search" onSubmit=${onSearch} role="search">
                <input
                  class="mcsh-input"
                  type="search"
                  maxlength="120"
                  value=${query}
                  placeholder=${searchPlaceholder}
                  aria-label=${searchPlaceholder}
                  onInput=${(e)=>setQuery(e.target.value)}
                />
                <button class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm" type="submit">${t('hub.search')}</button>
              </form>
            `}

            <div class="mcsh-forum-layout">
              <div class="mcsh-forum-main">
                ${chatOn&&html`
                  <section class="mcsh-forum-block mcsh-forum-chat" id="chat">
                    <div class="mcsh-forum-block-head">
                      <div>
                        <h2>${t('hub.liveChat')}</h2>
                        <p>${t('hub.youCanChatWithEveryone')}</p>
                      </div>
                      <${CommunityChatDiscord} config=${chatConfig} inviteUrl=${invite} />
                    </div>
                    ${chatReady?html`
                      <${CommunityChat}
                        inviteUrl=${invite}
                        seedChannels=${data?.chat?.channels}
                        onConfig=${setChatConfig}
                      />
                    `:html`<${CommunityChatWait} channels=${data?.chat?.channels?.length||3} />`}
                  </section>
                `}

                ${guidesOn&&html`
                  <${ForumBlock}
                    title=${t('hub.guides')}
                    lede=${t('hub.writtenByPeopleWhoRun')}
                    empty=${t('hub.noGuidesPublishedYet')}
                    pending=${!data&&!failed}
                    action=${html`
                      <a class="mcsh-link" href=${gBase} onClick=${go(gBase)}>${t('hub.allGuides')}</a>
                    `}
                  >
                    ${snapshotPending?Array.from({length:SHAPE.guides},(_,i)=>html`<${ForumRowWait} key=${i} />`):guideCats.map((c)=>{
const href=`${gBase}?category=${encodeURIComponent(c.name)}`;
return html`
                        <${ForumRow}
                          key=${c.name}
                          href=${href}
                          icon=${categoryIcon('guides',c.name)}
                          title=${c.name}
                          description=${c.latest?t('hub.latestGuide',{title:c.latest.title}):t('hub.noGuidesHereYet')}
                          isNew=${isRecent(c.latest?.at)}
                          stats=${[{value:c.count,label:t('hub.statGuides')}]}
                          last=${c.latest&&{
title:c.latest.title,
author:c.latest.author,
avatar:c.latest.avatar,
at:c.latest.at,
}}
                        />
                      `;
})}
                  <//>
                `}

                ${serversOn&&html`
                  <${ForumBlock}
                    title=${t('hub.serverDirectory')}
                    lede=${t('hub.playerCountsComeLiveFrom')}
                    empty=${t('hub.noServersListedYetYours')}
                    pending=${!data&&!failed}
                    action=${html`
                      <a class="mcsh-link" href=${`${prefix}/servers`} onClick=${go(`${prefix}/servers`)}>${t('hub.allServers')}</a>
                    `}
                  >
                    ${snapshotPending?Array.from({length:SHAPE.servers},(_,i)=>html`<${ForumRowWait} key=${i} />`):serverTags.map((tag)=>{
const href=`${prefix}/servers?tag=${encodeURIComponent(tag.name)}`;
return html`
                        <${ForumRow}
                          key=${tag.name}
                          href=${href}
                          icon=${categoryIcon('servers',tag.name)}
                          title=${tag.name}
                          description=${t(tag.count===1?'hub.publicWorldOne':'hub.publicWorlds',{count:tag.count})}
                          isNew=${isRecent(tag.latest?.at)}
                          stats=${[{value:tag.count,label:t('hub.statServers')}]}
                          last=${tag.latest&&{
title:tag.latest.title,
at:tag.latest.at,
}}
                        />
                      `;
})}
                  <//>
                `}

                ${forumOn&&html`
                  <${ForumBlock}
                    title=${t('hub.forum')}
                    lede=${t('hub.questionsAnswersAndBuilds')}
                    empty=${t('hub.noBoardsYet')}
                    pending=${!data&&!failed}
                    action=${html`
                      <a class="mcsh-link" href=${fIndex} onClick=${go(fIndex)}>${t('hub.allBoards')}</a>
                    `}
                  >
                    ${snapshotPending?Array.from({length:SHAPE.forum},(_,i)=>html`<${ForumRowWait} key=${i} />`):(data?.forum?.boards||[]).map((board)=>html`
                      <${ForumRow}
                        key=${board.slug}
                        href=${board.url||`${fBase}/${board.slug}`}
                        icon=${boardIcon(board)}
                        title=${board.name}
                        description=${board.description}
                        isNew=${isRecent(board.last_post_at)}
                        stats=${[
{value:board.thread_count,label:t('hub.statThreads')},
{value:board.post_count,label:t('hub.statPosts')},
]}
                        last=${board.last_post_at&&{title:t('hub.lastPost'),at:board.last_post_at}}
                      />
                    `)}
                  <//>
                `}
              </div>

              <aside class="mcsh-forum-side">
                ${guidesOn&&(snapshotPending||(data?.guides?.spotlight||[]).length>0)&&html`
                  <${Widget} title=${t('hub.newestGuides')}>
                    ${snapshotPending?html`<${WidgetWait} rows=${SHAPE.newest} />`:html`
                      <ul class="mcsh-forum-widget-list">
                        ${data.guides.spotlight.map((g)=>{
const href=`${gBase}/${g.slug}`;
return html`
                            <li key=${g.slug}>
                              <a href=${href} onClick=${go(href)}>
                                <span class="mcsh-forum-widget-title" dir="auto">${g.title}</span>
                                <span class="mcsh-forum-widget-meta" title=${fmtWhen(g.published_at)}>
                                  ${g.author_display_name?`${g.author_display_name} · `:''}
                                  ${fmtAge(g.published_at)}
                                </span>
                              </a>
                            </li>
                          `;
})}
                      </ul>
                    `}
                  <//>
                `}

                ${serversOn&&(snapshotPending||(data?.servers?.spotlight||[]).length>0)&&html`
                  <${Widget} title=${t('hub.recentlyUpdatedServers')}>
                    ${snapshotPending?html`<${WidgetWait} rows=${SHAPE.recent} />`:html`
                      <ul class="mcsh-forum-widget-list">
                        ${data.servers.spotlight.map((s)=>{
const href=`${prefix}/servers/${s.slug}`;
return html`
                            <li key=${s.slug}>
                              <a href=${href} onClick=${go(href)}>
                                <span class="mcsh-forum-widget-title">${s.display_name}</span>
                                <span class="mcsh-forum-widget-meta">
                                  ${s.players_online!=null?`${formatNumber(s.players_online)} ${t('ui.online')} · `:''}
                                  ${(s.tags&&s.tags[0])||s.category||t('ui.server')}
                                </span>
                              </a>
                            </li>
                          `;
})}
                      </ul>
                    `}
                  <//>
                `}

                ${forumOn&&(snapshotPending||(data?.forum?.latest||[]).length>0)&&html`
                  <${Widget} title=${t('hub.latestThreads')}>
                    ${snapshotPending?html`<${WidgetWait} rows=${SHAPE.latest} />`:html`
                      <ul class="mcsh-forum-widget-list">
                        ${data.forum.latest.slice(0,6).map((thread)=>{
const href=thread.url||`${fBase}/${thread.category?.slug}/${thread.slug}`;
return html`
                            <li key=${thread.id||thread.slug}>
                              <a href=${href} onClick=${go(href)}>
                                <span class="mcsh-forum-widget-title" dir="auto">${thread.title}</span>
                                <span class="mcsh-forum-widget-meta" title=${fmtWhen(thread.last_post_at||thread.created_at)}>
                                  ${thread.reply_count?`${t('forum.repliesCount',{count:thread.reply_count})} · `:''}
                                  ${fmtAge(thread.last_post_at||thread.created_at)}
                                </span>
                              </a>
                            </li>
                          `;
})}
                      </ul>
                    `}
                  <//>
                `}

                ${membersOn&&(snapshotPending||(data?.members?.items||[]).length>0)&&html`
                  <${Widget} title=${t('hub.members')}>
                    ${snapshotPending?html`<${WidgetWait} rows=${SHAPE.members} />`:html`
                      <ul class="mcsh-forum-widget-list">
                        ${data.members.items.slice(0,6).map((member)=>{
const href=profileHref(branding,member.handle)||`${mBase}`;
return html`
                            <li key=${member.handle}>
                              <a href=${href} onClick=${go(href)}>
                                <span class="mcsh-forum-widget-title">${member.handle}</span>
                                <span class="mcsh-forum-widget-meta">
                                  ${member.stats?.posts??0} ${member.stats?.posts===1?'reply':'replies'}
                                  ${member.stats?.solutions?` · ${member.stats.solutions} answers`:''}
                                </span>
                              </a>
                            </li>
                          `;
})}
                      </ul>
                      <a class="mcsh-link" href=${mBase} onClick=${go(mBase)}>${t('hub.allMembers')}</a>
                    `}
                  <//>
                `}

                <${Widget} title=${t('hub.communityStatistics')}>
                  <div class="mcsh-forum-figures">
                    <div class="mcsh-forum-figure">
                      <strong>${stats.servers??'—'}</strong><span>${t('hub.serversListed')}</span>
                    </div>
                    <div class="mcsh-forum-figure">
                      <strong>${stats.players_online??'—'}</strong><span>${t('hub.onlinePlayers')}</span>
                    </div>
                    <div class="mcsh-forum-figure">
                      <strong>${stats.guides??'—'}</strong><span>${t('hub.guidesPublished')}</span>
                    </div>
                    ${forumOn?html`
                      <div class="mcsh-forum-figure">
                        <strong>${stats.forum_threads??data?.forum?.stats?.threads??'—'}</strong><span>${t('hub.threads')}</span>
                      </div>
                      <div class="mcsh-forum-figure">
                        <strong>${stats.forum_members??data?.forum?.stats?.members??'—'}</strong><span>${t('hub.members')}</span>
                      </div>
                    `:null}
                    <div class="mcsh-forum-figure">
                      <strong>${stats.messages_today??'—'}</strong><span>${t('hub.messagesToday')}</span>
                    </div>
                  </div>
                </${Widget}>
              </aside>
            </div>
    <//>
  `;
}

const SORTS=[
{value:'players',labelKey:'hub.sortMostPlayers'},
{value:'rating',labelKey:'hub.sortTopRated'},
{value:'newest',labelKey:'hub.sortRecentlyUpdated'},
];
const PAGE_SIZE=24;
export const SERVER_FILTERS={q:'',tag:'',category:'',sort:'players',page:'1'};
const SERVER_FILTER_VALUES={sort:SORTS.map((s)=>s.value)};

function toPage(raw){
const n=parseInt(raw,10);
return Number.isFinite(n)&&n>0?n:1;
}

function defaultServersPage(filters){
if(filters.q||filters.tag||filters.category||filters.sort!=='players')return null;
if(toPage(filters.page)!==1)return null;
return readCommunity(communityKeys.servers);
}

export function CommunityServersPage(){
const branding=useBranding();
const prefix=communityPathPrefix(branding);
const[filters,applyFilter]=useUrlFilters(SERVER_FILTERS,SERVER_FILTER_VALUES);
const[queryText,setQueryText]=useState(filters.q);
const[overview,setOverview]=useState(()=>readCommunity(communityKeys.overview)||lastOverview);
const[tagsOpen,setTagsOpen]=useState(false);

const{q,tag,category,sort}=filters;
const page=toPage(filters.page);
const seededPage=defaultServersPage(filters);


const read=useResource(
`servers:list:${q}:${tag}:${category}:${sort}:${page}`,
()=>communityApi.listServers({q,tag,category,sort,page,page_size:PAGE_SIZE}),
{words:(err)=>err?.message||t('hub.couldNotLoadServers')},
);
const lastList=useRef(null);
if(read.data)lastList.current=read.data;
const result=read.data||lastList.current||seededPage;
const items=result?.items||[];
const total=result?.total||0;
const stale=read.data===null&&Boolean(lastList.current)&&!read.error;
const loading=stale||(!result&&!read.error);
const error=result?'':read.error;
const reloadList=useRef(read.reload);
reloadList.current=read.reload;


function apply(patch,options){
applyFilter({page:'1',...patch},options);
}

useEffect(()=>{setQueryText(q);},[q]);



useEffect(()=>{
if(queryText.trim()===q)return undefined;
const timer=setTimeout(()=>apply({q:queryText.trim()},{replace:true}),350);
return()=>clearTimeout(timer);
},[queryText]);

useEffect(()=>onCommunityWake(()=>reloadList.current()),[]);


useEffect(()=>{
const apply=(next)=>{if(next){lastOverview=next;setOverview(next);}};
warmCommunity().then(apply).catch(()=>{});
return onCommunityWake(()=>(
warmCommunity({force:true}).then(apply).catch(()=>{})
));
},[]);

const vocab=overview?.servers?.tags
||(branding?.public_server_list?.tags||[]).map((name)=>({name,count:null}));
const editions=overview?.servers?.editions
||(branding?.public_server_list?.editions||branding?.public_server_list?.categories||[])
.map((name)=>({name,count:null}));
const tagChips=useMemo(
()=>vocab.filter((item)=>item.count==null||item.count>0||item.name===tag),
[vocab,tag],
);
const mobileTags=tagsOpen?tagChips:tagChips.slice(0,6);
const pages=Math.max(1,Math.ceil(total/PAGE_SIZE));
const firstRank=(page-1)*PAGE_SIZE+1;



const servers=overview?.stats?.total_servers;
const players=overview?.stats?.total_players;
const users=overview?.stats?.total_accounts;

function tagHref(name){
return`${prefix}/servers${urlFiltersToSearch(SERVER_FILTERS,{...filters,tag:name,page:'1'})}`;
}

function editionHref(name){
return`${prefix}/servers${urlFiltersToSearch(SERVER_FILTERS,{...filters,category:name,page:'1'})}`;
}

return html`
    <${CommunityPageFrame}
      branding=${branding}
      active="servers"
      pageClass="mcsh-community-list"
      trail=${[
{href:prefix,label:t('hub.trailCommunity')},
{href:`${prefix}/servers`,label:t('hub.trailServers')},
]}
      title=${t('hub.minecraftServerList')}
      lede=${t('hub.serverListLede',{brand:brandName(branding)})}
    >
            <div class="mcsh-slist-figures">
              <div class="mcsh-slist-figure">
                <strong class="is-accent">${servers!=null?formatNumber(servers):'—'}</strong>
                <span>${t('hub.servers')}</span>
              </div>
              <div class="mcsh-slist-rule" aria-hidden="true"></div>
              <div class="mcsh-slist-figure">
                <strong>${players!=null?formatNumber(players):'—'}</strong>
                <span>${t('hub.totalPlayersOnline')}</span>
              </div>
              <div class="mcsh-slist-rule" aria-hidden="true"></div>
              <div class="mcsh-slist-figure">
                <strong>${users!=null?formatNumber(users):'—'}</strong>
                <span>${t('hub.users')}</span>
              </div>
            </div>

            <div class="mcsh-slist-bar">
              <div class="mcsh-slist-controls">
                <form class="mcsh-slist-search" role="search" onSubmit=${(e)=>{
e.preventDefault();
apply({q:queryText.trim()});
}}>
                  <${Icon} name="search" size=${15} />
                  <input
                    class="mcsh-input"
                    type="text"
                    maxlength="120"
                    value=${queryText}
                    placeholder=${t('hub.searchServers')}
                    aria-label=${t('hub.searchServers2')}
                    onInput=${(e)=>setQueryText(e.target.value)}
                  />
                  ${queryText&&html`
                    <button
                      type="button"
                      class="mcsh-slist-search-clear"
                      aria-label=${t('hub.clearSearch')}
                      onClick=${()=>{setQueryText('');apply({q:''},{replace:true});}}
                    ><${Icon} name="x" size=${14} /></button>
                  `}
                </form>
                <label class="mcsh-slist-sort">
                  <span class="mcsh-sr-only">${t('hub.sort')}</span>
                  <${Select}
                    aria-label=${t('hub.sort')}
                    value=${sort}
                    options=${SORTS.map((s)=>({value:s.value,label:t(s.labelKey)}))}
                    onChange=${(value)=>apply({sort:value})}
                  />
                </label>
                <div class="mcsh-slist-editions" role="group" aria-label=${t('hub.filterByEdition')}>
                  ${editions.map((e)=>html`
                    <a
                      key=${e.name}
                      class=${`mcsh-slist-edition ${category===e.name?'is-active':''}`}
                      href=${editionHref(category===e.name?'':e.name)}
                      onClick=${(ev)=>{ev.preventDefault();apply({category:category===e.name?'':e.name});}}
                    >
                      <${Icon} name=${e.name==='Bedrock'?'box':'coffee'} size=${12} />
                      <span>${e.name}</span>
                    </a>
                  `)}
                </div>
              </div>

              <div class="mcsh-slist-cats mcsh-slist-cats--mobile" role="group" aria-label=${t('hub.filterByTag')}>
                ${mobileTags.map((item)=>html`
                  <a
                    key=${item.name}
                    class=${`mcsh-slist-cat ${tag===item.name?'is-active':''}`}
                    href=${tagHref(tag===item.name?'':item.name)}
                    onClick=${(e)=>{e.preventDefault();apply({tag:tag===item.name?'':item.name});}}
                  >${item.name}</a>
                `)}
                ${tagChips.length>6&&html`
                  <button
                    type="button"
                    class="mcsh-slist-more-tags"
                    onClick=${()=>setTagsOpen((open)=>!open)}
                  >${tagsOpen?t('hub.less'):`+${tagChips.length-6}`}</button>
                `}
              </div>
              <div class="mcsh-slist-cats mcsh-slist-cats--desktop" role="group" aria-label=${t('hub.filterByTag')}>
                ${tagChips.map((item)=>html`
                  <a
                    key=${item.name}
                    class=${`mcsh-slist-cat ${tag===item.name?'is-active':''}`}
                    href=${tagHref(tag===item.name?'':item.name)}
                    onClick=${(e)=>{e.preventDefault();apply({tag:tag===item.name?'':item.name});}}
                  >${item.name}</a>
                `)}
              </div>

              ${(q||tag||category)&&html`
                <div class="mcsh-slist-active" id="server-list">
                  <span class="mcsh-slist-count">
                    ${loading?'':`${total} result${total===1?'':'s'}`}
                  </span>
                  ${tag&&html`
                    <button type="button" class="mcsh-slist-clear-chip" onClick=${()=>apply({tag:''})}>
                      ${tag} <${Icon} name="x" size=${10} />
                    </button>
                  `}
                  ${category&&html`
                    <button type="button" class="mcsh-slist-clear-chip" onClick=${()=>apply({category:''})}>
                      ${category} <${Icon} name="x" size=${10} />
                    </button>
                  `}
                </div>
              `}
            </div>

            ${!(q||tag||category)&&html`
              <p class="mcsh-slist-count" id="server-list" aria-live="polite">
                ${loading
?''
:`${total} server${total===1?'':'s'}`}
                ${!loading&&pages>1&&` · page ${page} of ${pages}`}
              </p>
            `}

            ${error&&html`<p class="mcsh-warn-text">${error}</p>`}

            ${loading&&!items.length?html`<${SkeletonCards} count=${6} height="14.5rem" />`:null}

            ${!error&&!loading&&items.length===0&&html`
              <p class="mcsh-slist-empty">
                ${t('hub.noPublishedServersMatch')}
              </p>
            `}

            ${items.length>0&&html`
              <div class=${`mcsh-slist-grid ${loading?'is-loading':''}`}>
                ${items.map((s,i)=>html`
                  <${ServerCard}
                    key=${s.slug}
                    server=${s}
                    prefix=${prefix}
                    rank=${firstRank+i}
                    onTagClick=${(name)=>apply({tag:name})}
                  />
                `)}
              </div>
            `}

            ${pages>1&&html`
              <nav class="mcsh-slist-pages" aria-label=${t('hub.serverListPages')}>
                <button
                  type="button"
                  class="mcsh-slist-page"
                  disabled=${page<=1}
                  onClick=${()=>apply({page:String(page-1)},{scrollTo:'server-list'})}
                >${t('hub.previous')}</button>
                ${pageWindow(page,pages).map((entry,i)=>(entry==='…'
?html`<span class="mcsh-slist-gap" key=${`gap${i}`}>…</span>`
:html`
                    <button
                      type="button"
                      key=${entry}
                      class=${`mcsh-slist-page ${entry===page?'is-active':''}`}
                      aria-current=${entry===page?'page':undefined}
                      onClick=${()=>apply({page:String(entry)},{scrollTo:'server-list'})}
                    >${entry}</button>
                  `))}
                <button
                  type="button"
                  class="mcsh-slist-page"
                  disabled=${page>=pages}
                  onClick=${()=>apply({page:String(page+1)},{scrollTo:'server-list'})}
                >${t('hub.next')}</button>
              </nav>
            `}
    <//>
  `;
}

export function CommunityServerDetailPage({listingSlug}){
const branding=useBranding();
const prefix=communityPathPrefix(branding);
const slug=listingSlug||'';
const slugRef=useRef(slug);
slugRef.current=slug;
const[server,setServer]=useState(null);
const[loading,setLoading]=useState(true);
const[error,setError]=useState('');
const[ratingBusy,setRatingBusy]=useState(false);

async function reload(){
const wanted=slug;
setLoading(true);
setError('');
try{
const data=await communityApi.getServer(wanted);
if(slugRef.current!==wanted)return;
setServer(data);
setDocumentMeta({
title:buildTitle(data.seo_title||data.display_name,'Servers'),
description:data.seo_description||data.tagline||data.description||`Join ${data.display_name} on ${brandName(branding)}.`,
});
}catch(err){
if(slugRef.current!==wanted)return;
setError(err.message||t('hub.listingNotFound'));
setServer(null);
}finally{
if(slugRef.current===wanted)setLoading(false);
}
}

useEffect(()=>{
if(!slug){
setLoading(false);
setError(t('hub.serverListingNotFound'));
setServer(null);
return undefined;
}
let alive=true;
reload();
const stopWake=onCommunityWake(()=>{
const wanted=slug;
communityApi.getServer(wanted).then((data)=>{
if(alive&&slugRef.current===wanted)setServer(data);
}).catch(()=>{});
});
return()=>{
alive=false;
stopWake();
};
},[slug]);

async function rate(n){
if(!isLoggedIn()){
navigate(`/login?next=${encodeURIComponent(getCurrentHref())}`);
return;
}
if(ratingBusy)return;
setRatingBusy(true);
try{
const res=await communityApi.rateServer(slug,n);
setServer((s)=>s?{
...s,
user_rating:res.rating,
average_rating:res.average_rating,
total_ratings:res.total_ratings,
}:s);
showToast(t('hub.thanksForRating'));
}catch(err){
showToast(err.message||t('hub.couldNotSaveRating'),'error');
}finally{
setRatingBusy(false);
}
}


const motd=server?displayMotd(server,branding):'';
const gallery=useMemo(()=>server?.gallery||[],[server]);
const paragraphs=useMemo(
()=>String(server?.description||'').split('\n').filter((line)=>line.trim()),
[server],
);

const frame={
branding,
active:'servers',
pageClass:'mcsh-community-detail',
trail:[
{href:prefix,label:t('hub.trailCommunity')},
{href:`${prefix}/servers`,label:t('hub.trailServers')},
],
title:server?.display_name||t('hub.serverNotFound'),
lede:server?.tagline||'',
};

if(loading&&!server){
return html`
      <${CommunityPageFrame} ...${frame} title=${t('hub.minecraftServerList')}>
        <${PageSkeleton} shape="article" />
      <//>
    `;
}

if(error||!server){
return html`
      <${CommunityPageFrame} ...${frame}>
        <h1 class="mcsh-community-missing-title">${t('hub.serverNotFound')}</h1>
        <p class="mcsh-muted">${error||t('hub.listingNotFound')}</p>
        <p><a class="mcsh-link" href=${`${prefix}/servers`} onClick=${go(`${prefix}/servers`)}>${t('hub.backToDirectory')}</a></p>
      <//>
    `;
}

return html`
    <${CommunityPageFrame} ...${frame}>
            <header class=${`mcsh-community-detail-hero${server.banner?'':' is-plain'}`}>
              ${server.banner
?html`<img class="mcsh-community-detail-banner" src=${server.banner} alt=${`${server.display_name} banner`} />`
:null}
              <div class="mcsh-community-detail-hero-inner">
                <img
                  class=${serverIconClass(server,'mcsh-community-detail-icon')}
                  src=${serverIconSrc(server)}
                  width="72"
                  height="72"
                  alt=${`${server.display_name} server icon`}
                  onError=${onServerIconError}
                />
                <div>
                  <${Breadcrumb}
                    trail=${[
{href:prefix,label:t('hub.trailCommunity')},
{href:`${prefix}/servers`,label:t('hub.trailServers')},
...(/^(java|bedrock)$/i.test(String(server.category||''))
?[{
href:`${prefix}/servers?category=${encodeURIComponent(server.category)}`,
label:server.category,
}]
:[]),
{label:server.display_name},
]}
                  />
                  <h1>${server.display_name}</h1>
                  ${server.tagline&&html`<p class="mcsh-lede">${server.tagline}</p>`}
                </div>
              </div>
            </header>

              <div class="mcsh-forum-layout">
                <div class="mcsh-forum-main">
                  <${ForumBlock}
                    title=${t('hub.aboutServer',{name:server.display_name})}
                    empty=${t('hub.theOwnerHasNotWritten')}
                  >
                    ${paragraphs.length>0
?html`
                        <div class="mcsh-forum-prose">
                          ${paragraphs.map((line,i)=>html`<p key=${i}>${line}</p>`)}
                        </div>
                      `
:[]}
                  <//>

                  <${ForumBlock}
                    title=${t('hub.messageOfTheDay')}
                    lede=${t('hub.straightFromTheServerAs')}
                    empty=${t('hub.theServerIsNotReporting')}
                  >
                    ${motd
?html`
                        <div class="mcsh-community-motd">
                          <span class="mcsh-community-motd-label">MOTD</span>
                          <${Motd} text=${motd} class="mcsh-community-motd-text" />
                        </div>
                      `
:[]}
                  <//>

                  <${ForumBlock}
                    title=${t('hub.gallery')}
                    empty=${t('hub.noScreenshotsYet')}
                  >
                    ${gallery.length>0
?html`
                        <div class="mcsh-community-gallery">
                          ${gallery.map((g,i)=>html`
                            <img key=${i} src=${g} alt=${t('hub.screenshotAlt',{name:server.display_name,number:i+1})} loading="lazy" />
                          `)}
                        </div>
                      `
:[]}
                  <//>
                </div>

                <aside class="mcsh-forum-side">
                  ${server.join_address&&html`
                    ${
''}
                    <${Widget} title=${t('hub.joinAddress')}>
                      <div class="mcsh-forum-widget-copy mcsh-community-join">
                        <code class="mcsh-community-join-address" translate="no">${server.join_address}</code>
                        <button
                          type="button"
                          class="mcsh-btn mcsh-btn-accent mcsh-btn--sm"
                          onClick=${async()=>{
try{
await navigator.clipboard.writeText(server.join_address);
showToast(t('hub.joinAddressCopied'));
}catch{
showToast(t('hub.couldNotCopy'),'error');
}
}}
                        >${t('hub.copyAddress')}</button>
                      </div>
                    <//>
                  `}

                  <${Widget} title=${t('hub.rateThisServer')}>
                    <div class="mcsh-forum-widget-copy">
                      <${ServerRating} server=${server} signedIn=${isLoggedIn()} busy=${ratingBusy} onPick=${rate} />
                    </div>
                  <//>

                  <${Widget} title=${t('hub.atAGlance')}>
                    <dl class="mcsh-forum-facts">
                      ${/^(java|bedrock)$/i.test(String(server.category||''))&&html`
                        <div>
                          <dt>${t('hub.edition')}</dt>
                          <dd>
                            <span class="mcsh-inline-icon" aria-hidden="true">${categoryIcon('servers',server.category,14)}</span>
                            ${' '}
                            <a
                              href=${`${prefix}/servers?category=${encodeURIComponent(server.category)}`}
                              onClick=${go(`${prefix}/servers?category=${encodeURIComponent(server.category)}`)}
                            >${server.category}</a>
                          </dd>
                        </div>
                      `}
                      ${server.show_player_count&&server.players_online!=null&&html`
                        <div>
                          <dt>${t('hub.playersOnline')}</dt>
                          <dd>${server.players_online}</dd>
                        </div>
                      `}
                      <div>
                        <dt>${t('hub.rating')}</dt>
                        <dd>
                          ${server.average_rating!=null
?t((server.total_ratings||0)===1?'hub.ratingOfFiveOne':'hub.ratingOfFive',{rating:ratingLabel(server),count:server.total_ratings||0})
:t('hub.notRatedYet')}
                        </dd>
                      </div>
                      <div>
                        <dt>${t('hub.updated')}</dt>
                        <dd title=${fmtWhen(server.updated_at)}>${fmtAge(server.updated_at)||'—'}</dd>
                      </div>
                    </dl>
                    ${(server.tags||[]).length>0&&html`
                      <div class="mcsh-community-tags">
                        ${server.tags.map((item)=>html`
                          <a
                            key=${item}
                            href=${`${prefix}/servers?tag=${encodeURIComponent(item)}`}
                            onClick=${go(`${prefix}/servers?tag=${encodeURIComponent(item)}`)}
                          >${item}</a>
                        `)}
                      </div>
                    `}
                  <//>

                  ${(server.website_url||server.discord_url)&&html`
                    <${Widget} title=${t('hub.links')}>
                      <div class="mcsh-community-links">
                        ${server.website_url&&html`<a class="mcsh-link" href=${server.website_url} target="_blank" rel="noopener">${t('ui.website')}</a>`}
                        ${server.discord_url&&html`<a class="mcsh-link" href=${server.discord_url} target="_blank" rel="noopener">Discord</a>`}
                      </div>
                    <//>
                  `}
                </aside>
              </div>
    <//>
  `;
}


function Redirect({to}){
useEffect(()=>{
navigate(to,{replace:true});
},[to]);
return html`<${PageSkeleton} shape="cards" />`;
}

export function ServerListRedirect(){
return html`<${Redirect} to="/community/servers" />`;
}
