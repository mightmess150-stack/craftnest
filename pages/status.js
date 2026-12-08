











import{h}from'../vendor/preact.mjs';
import{useEffect,useState}from'../vendor/hooks.mjs';
import htm from'../vendor/htm.mjs';
import{api}from'../api.js';
import{onCommunityWake}from'../lib/community-api.js';
import{useResource,warm}from'../lib/panel-resource.js';
import{Icon}from'../lib/icons.js';
import{useT}from'../lib/i18n.js';
import{dateTime,formatNumber}from'../lib/format.js';

const html=htm.bind(h);

const REFRESH_MS=5000;

const LOCATION_ORDER=['lhr','iad','sin','fra'];

const REGION_BY_CODE={
lhr:'lhr',
lon:'lhr',
london:'lhr',
iad:'iad',
ashburn:'iad',
sin:'sin',
singapore:'sin',
fra:'fra',
frankfurt:'fra',
};

const REGION_BY_COUNTRY={
GB:'lhr',
US:'iad',
SG:'sin',
DE:'fra',
};










const CORE_SERVICES=[
{name:'Main Website',key:'website',label:'systemStatus.mainWebsite'},
{name:'MCServerHost API',key:'api'},
{name:'Stripe API',key:'stripe'},
{name:'PayPal API',key:'paypal'},
{name:'Solana API',key:'solana'},
];

const UPDATE_STATES=new Set(['investigating','identified','monitoring','update','resolved']);


function updateStateLabel(t,state){
const word=String(state||'').toLowerCase();
return UPDATE_STATES.has(word)?t(`systemStatus.updateState.${word}`):String(state||'');
}

function toneOf(state){
if(
state==='operational'
||state==='online'
||state==='healthy'
||state==='active'
||state==='ok'
)return'ok';
if(state==='degraded'||state==='maintenance')return'warn';
if(state==='offline'||state==='down')return'bad';
return'muted';
}

function statusIcon(tone){
if(tone==='ok')return'circle-check';
if(tone==='warn')return'alert-triangle';
if(tone==='bad')return'ban';
return'clock';
}

function pctNum(value){
if(value==null||value==='')return null;
const n=Number(value);
if(!Number.isFinite(n))return null;
return Math.max(0,Math.min(100,n));
}

function fmtPct(value){
const n=pctNum(value);
return n==null?'—':formatNumber(Math.round(n)/100,{style:'percent'});
}

function meterTone(value){
const n=pctNum(value);
if(n==null)return'muted';
if(n>=85)return'bad';
if(n>=75)return'warn';
return'ok';
}

function asNodeList(data){
if(Array.isArray(data?.nodes))return data.nodes;
return[];
}

function groupByLocation(nodes){
const groups=[];
const index=new Map();
for(const node of nodes){
const key=String(node.location_code||node.location_name||'other');
let group=index.get(key);
if(!group){
group={
key,
name:node.location_name||node.location_code||key,
country:node.country_code||'',
nodes:[],
};
index.set(key,group);
groups.push(group);
}
group.nodes.push(node);
}
groups.sort((a,b)=>{
const ia=LOCATION_ORDER.indexOf(String(a.key).toLowerCase());
const ib=LOCATION_ORDER.indexOf(String(b.key).toLowerCase());
return(ia===-1?99:ia)-(ib===-1?99:ib);
});
return groups;
}

function locationHeading(t,loc){
const code=String(loc.key||loc.name||'')
.toLowerCase()
.split(/[^a-z0-9]+/)[0];
const regionKey=REGION_BY_CODE[code]||REGION_BY_COUNTRY[String(loc.country||'').toUpperCase()];
if(regionKey){
const region=t(`systemStatus.locationRegion.${regionKey}`);
if(region&&!region.startsWith('systemStatus.')){
return`${loc.name}, ${region}`;
}
}
return loc.country?`${loc.name}, ${loc.country}`:loc.name;
}

function groupTone(nodes){
if(!nodes.length)return'muted';
const tones=nodes.map((n)=>toneOf(String(n.status||'').toLowerCase()));
if(tones.every((tone)=>tone==='ok'))return'ok';
if(tones.every((tone)=>tone==='bad'))return'bad';
if(tones.some((tone)=>tone==='bad'||tone==='warn'))return'warn';
return'muted';
}

function groupSummary(t,nodes){
const tones=nodes.map((n)=>toneOf(String(n.status||'').toLowerCase()));
const ok=tones.filter((tone)=>tone==='ok').length;
const down=tones.filter((tone)=>tone==='bad').length;
if(!nodes.length)return t('systemStatus.checking');
if(ok===nodes.length)return t('systemStatus.allNodesOperational',{count:nodes.length});
if(down===nodes.length)return t('systemStatus.allNodesOffline');
return t('systemStatus.nodesOperationalCount',{ok,total:nodes.length});
}

function toneLabel(t,tone,status){
if(tone==='ok')return t('systemStatus.operational');
if(tone==='warn')return t('systemStatus.degraded');
if(tone==='bad')return t('systemStatus.offline');
if(status==='maintenance')return t('systemStatus.degraded');
return t('systemStatus.checking');
}

function nodeLabel(t,tone,status){
if(tone==='ok')return t('systemStatus.online');
if(tone==='warn')return t('systemStatus.degraded');
if(tone==='bad')return t('systemStatus.offline');
if(status==='maintenance')return t('systemStatus.degraded');
return t('systemStatus.checking');
}

function ServiceRow({t,service,state,detail,latency}){
const tone=toneOf(state);
return html`
    <div class="mcsh-status__svc" title=${detail||''}>
      <div class="mcsh-status__svc-main">
        <${Icon}
          name=${statusIcon(tone)}
          size=${18}
          class=${`mcsh-status__icon mcsh-status__icon--${tone}`}
        />
        <div>
          <h3 class="mcsh-status__svc-name" translate=${service.label?undefined:'no'}>${service.label?t(service.label):service.name}</h3>
          <p class="mcsh-status__svc-body">${t(`systemStatus.services.${service.key}`)}</p>
        </div>
      </div>
      <div class="mcsh-status__svc-side">
        ${Number.isFinite(Number(latency))&&latency>0
&&html`<span class="mcsh-status__svc-latency">${t('systemStatus.latencyMs',{ms:formatNumber(Math.round(Number(latency)))})}</span>`}
        <span class=${`mcsh-status-pill mcsh-status-pill--${tone}`}>${toneLabel(t,tone)}</span>
      </div>
    </div>
  `;
}

function Meter({label,value}){
const n=pctNum(value);
const tone=meterTone(value);
const width=n==null?'0%':`${n}%`;
return html`
    <div class="mcsh-status__meter">
      <div class="mcsh-status__meter-top">
        <span>${label}</span>
        <span class="mcsh-status__meter-val">${fmtPct(value)}</span>
      </div>
      <div class=${`mcsh-status__bar mcsh-status__bar--${tone}`} aria-hidden="true">
        <span style=${{width}}></span>
      </div>
    </div>
  `;
}


export function queuedStarts(node){
const raw=node?.queued_starts;
if(raw==null||raw==='')return null;
const n=Math.round(Number(raw));
return Number.isFinite(n)&&n>0?n:null;
}





function StartQueue({t,node}){
const waiting=queuedStarts(node);
if(waiting==null)return null;
return html`
    <p class="mcsh-status__queue">
      <span class="mcsh-status__queue-label">
        <${Icon} name="clock" size=${14} />
        ${t('systemStatus.startQueue')}
      </span>
      <span class="mcsh-status__queue-val">${formatNumber(waiting)}</span>
    </p>
  `;
}

function NodeCard({t,node}){
const status=String(node.status||'operational').toLowerCase();
const tone=toneOf(status);
return html`
    <article class="mcsh-status__node">
      <div class="mcsh-status__node-head">
        <div class="mcsh-status__node-id">
          <span class=${`mcsh-dot mcsh-dot--${tone}`}></span>
          <span class="mcsh-status__node-name" translate="no">${node.name}</span>
        </div>
        <span class=${`mcsh-status-pill mcsh-status-pill--sm mcsh-status-pill--${tone}`}>
          ${nodeLabel(t,tone,status)}
        </span>
      </div>
      <div class="mcsh-status__meters">
        <${Meter} label=${t('systemStatus.serverLoad')} value=${node.load_percent} />
        <${Meter} label=${t('systemStatus.memoryUsage')} value=${node.memory_percent} />
        <${Meter} label=${t('systemStatus.diskUsage')} value=${node.disk_percent} />
      </div>
      <${StartQueue} t=${t} node=${node} />
    </article>
  `;
}

function LocationPanel({t,loc,panelKey,closed,onToggle,aggregate}){
const tone=groupTone(loc.nodes);
const isClosed=closed.has(panelKey);
const hasAggregate=aggregate&&[aggregate.load_percent,aggregate.memory_percent,aggregate.disk_percent].some((v)=>v!=null);
return html`
    <div class=${`mcsh-status__loc${isClosed?' is-closed':''}`}>
      <button
        type="button"
        class="mcsh-status__loc-head"
        aria-expanded=${!isClosed}
        onClick=${()=>onToggle(panelKey)}
      >
        <span class="mcsh-status__loc-lead">
          <${Icon} name="chevron-down" size=${16} class="mcsh-status__chevron" />
          <${Icon}
            name=${statusIcon(tone)}
            size=${18}
            class=${`mcsh-status__icon mcsh-status__icon--${tone}`}
          />
          <span>
            <h3 class="mcsh-status__loc-name">${locationHeading(t,loc)}</h3>
            <p class="mcsh-status__loc-count">${groupSummary(t,loc.nodes)}</p>
          </span>
        </span>
        <span class=${`mcsh-status-pill mcsh-status-pill--${tone}`}>${toneLabel(t,tone)}</span>
      </button>
      ${hasAggregate
&&html`
          <div class="mcsh-status__loc-agg" aria-label=${t('systemStatus.locationLoad')}>
            <${Meter} label=${t('systemStatus.serverLoad')} value=${aggregate.load_percent} />
            <${Meter} label=${t('systemStatus.memoryUsage')} value=${aggregate.memory_percent} />
            <${Meter} label=${t('systemStatus.diskUsage')} value=${aggregate.disk_percent} />
          </div>
        `}
      ${isClosed
?null
:html`
            <div class="mcsh-status__loc-body">
              <div class="mcsh-status__nodes">
                ${loc.nodes.map((node)=>html`<${NodeCard} key=${node.name} t=${t} node=${node} />`)}
              </div>
            </div>
          `}
    </div>
  `;
}

function fleetAggregate(status,code,tier){
const loc=(status?.locations||[]).find((l)=>String(l.code||'').toLowerCase()===String(code).toLowerCase());
if(!loc)return null;
return loc.fleets?.[tier]||null;
}

function NodeSection({t,title,section,tier,status,nodes,closed,onToggle}){
if(!nodes.length)return null;
const locations=groupByLocation(nodes);
return html`
    <div class="mcsh-status__block">
      <h2 class="mcsh-status__h2">${title}</h2>
      <div class="mcsh-status__locs">
        ${locations.map(
(loc)=>html`
            <${LocationPanel}
              key=${loc.key}
              t=${t}
              loc=${loc}
              panelKey=${`${section}:${loc.key}`}
              closed=${closed}
              onToggle=${onToggle}
              aggregate=${fleetAggregate(status,loc.key,tier)}
            />
          `,
)}
      </div>
    </div>
  `;
}







let bodyHeight=1900;

const STATUS_READ={key:'public:status',load:()=>api.get('storefront/status',{public:true})};

function rememberBodyHeight(el){
if(el&&el.offsetHeight>0)bodyHeight=el.offsetHeight;
}


export function warmStatus(){
warm('public:status',STATUS_READ.load);
}

export function StatusPage(){
const t=useT('common');
const[closed,setClosed]=useState(()=>new Set());


const read=useResource(STATUS_READ.key,STATUS_READ.load,{
ttl:REFRESH_MS,
words:()=>'failed',
});
const status=read.data||(read.error?{}:null);
const reload=read.reload;

useEffect(()=>{

const pull=()=>{
if(document.visibilityState==='hidden')return;
reload();
};
const timer=setInterval(pull,REFRESH_MS);
const stopWake=onCommunityWake(pull);
return()=>{
clearInterval(timer);
stopWake();
};
},[]);

const toggleLoc=(key)=>{
setClosed((prev)=>{
const next=new Set(prev);
if(next.has(key))next.delete(key);
else next.add(key);
return next;
});
};

const overall=String(status?.overall||status?.status||'').toLowerCase();



const byKey=Object.fromEntries(
(status?.services||[]).map((svc)=>[String(svc.key||svc.name||'').toLowerCase(),svc]),
);

const nodes=asNodeList(status);
const premium=nodes.filter((n)=>n.is_premium||n.tier==='performance');
const publicNodes=nodes.filter((n)=>!n.is_premium&&n.tier!=='performance');

return html`
    <div class="mcsh-status">
      <div class="mcsh-status__bg" aria-hidden="true">
        <div class="mcsh-status__bg-image"></div>
        <div class="mcsh-status__bg-scrim"></div>
      </div>
      <div class="mcsh-wrap mcsh-wrap--xl">
        <header class="mcsh-status__hero">
          <p class="mcsh-status__badge">
            <${Icon} name="activity" size=${14} class="mcsh-status__badge-icon" />
            <span>${t('systemStatus.title')}</span>
          </p>
          <h1 class="mcsh-status__title">${t('systemStatus.title')}</h1>
          <p class="mcsh-status__lede">${t('systemStatus.subtitle')}</p>
          <p class="mcsh-status__tick">${t('systemStatus.updatesEvery')}</p>
        </header>

        ${status===null?html`
          <div class="mcsh-skel mcsh-status__body-wait" style=${`height:${bodyHeight}px`} aria-hidden="true"></div>
        `:html`
        <div ref=${rememberBodyHeight}>
        <div class="mcsh-status__block">
          <h2 class="mcsh-status__h2">${t('systemStatus.incidents')}</h2>
          ${(status?.incidents||[]).length===0
?html`<p class="mcsh-status__none"><${Icon} name="check-circle" size=${16} />${t('systemStatus.noIncidents')}</p>`
:html`
              <ol class="mcsh-status__incidents">
                ${status.incidents.map((n)=>html`
                  <li key=${n.id} class=${`mcsh-status__incident is-${n.status==='resolved'?'resolved':n.kind}`}>
                    <div class="mcsh-status__incident-head">
                      <span class="mcsh-status__incident-kind">
                        <${Icon} name=${n.kind==='maintenance'?'wrench':'alert-triangle'} size=${14} />
                        ${n.status==='resolved'?t('systemStatus.incidentResolved'):t(n.kind==='maintenance'?'systemStatus.maintenance':'systemStatus.incident')}
                      </span>
                      <h3>${n.title}</h3>
                      <time datetime=${n.starts_at||n.created_at}>${dateTime(n.starts_at||n.created_at)}</time>
                    </div>
                    ${n.body&&html`<p>${n.body}</p>`}
                    ${(n.updates||[]).length>0&&html`
                      <ul class="mcsh-status__updates">
                        ${n.updates.map((u)=>html`<li key=${u.id}><span class="mcsh-status__update-state">${updateStateLabel(t,u.state)}</span><span>${u.body}</span><time datetime=${u.created_at}>${dateTime(u.created_at)}</time></li>`)}
                      </ul>
                    `}
                  </li>
                `)}
              </ol>
            `}
        </div>

        <div class="mcsh-status__block">
          <h2 class="mcsh-status__h2">${t('systemStatus.coreServices')}</h2>
          <div class="mcsh-status__svcs">
            ${CORE_SERVICES.map(
(service)=>{
const probed=byKey[service.key]||byKey[service.name.toLowerCase()];
return html`
                  <${ServiceRow}
                    key=${service.key}
                    t=${t}
                    service=${service}
                    state=${String(probed?.status||overall).toLowerCase()}
                    detail=${probed?.detail||''}
                    latency=${probed?.latency_ms}
                  />
                `;
},
)}
            ${(status?.mail||[]).map(
(m)=>html`
                <${ServiceRow}
                  key=${`mail-${m.code}`}
                  t=${t}
                  service=${{name:m.name,key:'mail'}}
                  state=${String(m.status||'operational').toLowerCase()}
                />
              `,
)}
          </div>
        </div>

        <${NodeSection}
          t=${t}
          title=${t('systemStatus.premiumNodes')}
          section="premium"
          tier="performance"
          status=${status}
          nodes=${premium}
          closed=${closed}
          onToggle=${toggleLoc}
        />
        <${NodeSection}
          t=${t}
          title=${t('systemStatus.publicNodes')}
          section="public"
          tier="budget"
          status=${status}
          nodes=${publicNodes}
          closed=${closed}
          onToggle=${toggleLoc}
        />
        </div>
        `}
      </div>
    </div>
  `;
}
