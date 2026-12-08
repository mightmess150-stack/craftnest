







import{h,Fragment}from'../vendor/preact.mjs';
import{useEffect,useMemo,useRef}from'../vendor/hooks.mjs';
import htm from'../vendor/htm.mjs';
import{Icon}from'../lib/icons.js';
import{go}from'../lib/nav.js';
import{useT}from'../lib/i18n.js';
import{
buildLadder,
freePrice,
isFreeProduct,
isProductOutOfStock,
periodPrice,
periodUsd,
planIconCardUrl,
planIconUrl,
productFor,
purchaseHref,
specsOf,
stepsForTier,
storageLine,
useTierStore,
}from'../lib/catalog.js';
import{useDisplayCurrency}from'../lib/display-currency.js';
import{periodKey,priceLabel,usePriceStore}from'../lib/pricing.js';
import{tierIcon,tierKey}from'../lib/plan-tiers.js';
import{BillingSelect,FAQSection}from'../components/marketing.js';
import{TierToggle,useExternalProduct,usePlans}from'../components/plan-card.js';
import{DISCORD_URL}from'../components/layout.js';
import{getQuery}from'../router.js';
import{bytes}from'../lib/format.js';
import{planFitsSnapshot,snapshotBytesNeeded,softwareLabel,sourceOf}from'../lib/backups.js';
import{useOrderSnapshot}from'../lib/order-snapshot.js';
import{LIST_PLANS,planItem,selectItem,viewItemList}from'../lib/tag-items.js';

const html=htm.bind(h);


const EXTERNAL_MONTHLY_CENTS=500;

function Spec({ok=true,children,extra}){
return html`
    <li class="mcsh-plan__spec">
      <span class=${`mcsh-plan__tick${ok?'':' is-off'}`}>
        <${Icon} name=${ok?'check':'x'} size=${10} />
      </span>
      <span>${children}</span>
      ${extra}
    </li>
  `;
}


function Hint({label,text}){
return html`
    <span class="mcsh-hint-chip" tabindex="0">
      ${label}
      <span class="mcsh-hint-chip__bubble">${text}</span>
    </span>
  `;
}










export function cpuLine(t,performance,cpuPercent){
if(performance){
const name=t('plans.performanceCpuName');
return cpuPercent>0?t('plans.cpuNamed',{cpu:cpuPercent,name}):name;
}
return cpuPercent>0?t('plans.cpuBudget',{cpu:cpuPercent}):t('plans.sharedResources');
}






export function planTooSmall(product,snapshot){
if(!snapshot)return false;
const specs=specsOf(product);
const diskGb=Number(specs.disk_gb)||(isFreeProduct(product)?10:0);
return!planFitsSnapshot(diskGb,snapshot);
}


function PlanCard({t,product,period,delay,snapshot,index,heading='h3'}){
useDisplayCurrency();
const specs=specsOf(product);
const isFree=isFreeProduct(product);
const ram=Number(specs.ram_gb)||0;
const popular=Boolean(product?.metadata?.most_popular||specs.most_popular);
const name=isFree?t(tierKey(ram,true)):product?.name||t(tierKey(ram,false));
const href=purchaseHref(product,period,{snapshot:snapshot?.uuid||''});
const diskGb=Number(specs.disk_gb)||(isFree?10:0);
const tooSmall=planTooSmall(product,snapshot);
const performance=(product?.metadata?.tier_code||'')==='performance';
const players=performance
?ram*4
:Number(specs.ideal_players)||(isFree?ram*2:ram*4);

const cpuPercent=(Number(specs.vcpu)||0)*100;
const disk=Number(specs.disk_gb)||0;
const iconName=product?.metadata?.icon||'';
const icon=planIconCardUrl(planIconUrl(iconName)||tierIcon(ram,isFree));
const iconClass=iconName==='baby-dragon'?'is-baby':iconName==='ender-dragon'?'is-ender':'';
const storage=storageLine(
disk||(isFree?10:0),
performance?t('plans.nvmeSSD'):specs.storage_label||t('plans.ssdStorage'),
t('plans.ssdStorage'),
);
const soldOut=isProductOutOfStock(product);
const oosLabel=t('plans.outOfStock',{defaultValue:'Out of stock'});
const choose=(e)=>{
selectItem(LIST_PLANS,planItem(product,{price:isFree?0:periodUsd(product,period)}),index);
go(href)(e);
};

return html`
    <article
      class=${`mcsh-plan mcsh-plan--tall${popular?' is-popular':''}${soldOut?' is-oos':''}${tooSmall?' mcsh-plan-card is-too-small':''}`}
      style=${`animation-delay:${delay}ms`}
    >
      ${popular&&html`<span class="mcsh-plan__badge">${t('plans.popular')}</span>`}
      ${isFree&&html`<span class="mcsh-plan__free">${t('plans.freeForever')}</span>`}

      <div class="mcsh-plan__icon mcsh-plan__icon--lg">
        <img
          class=${iconClass}
          src=${icon}
          alt=""
          loading="lazy"
          width="96"
          height="96"
        />
      </div>

      <${heading} class="mcsh-plan__name">
        <span translate=${isFree?undefined:'no'}>${name}</span>
        ${soldOut&&html`<span class="mcsh-plan__oos">${oosLabel}</span>`}
      <//>
      <p class="mcsh-plan__meta">
        <${Icon} name=${isFree?'clock':'gamepad-2'} size=${13} />
        ${isFree?t('plans.autoSleep'):t('plans.alwaysOnline')}
      </p>

      <div class="mcsh-plan__price">
        <span class="mcsh-plan__amount">
          ${isFree?freePrice():periodPrice(product,period)}
        </span>
        <span class="mcsh-plan__cycle">
          ${isFree?t('plans.forever'):`/${t(`plans.${periodKey(period)}`)}`}
        </span>
      </div>

      <ul class="mcsh-plan__specs">
        <${Spec}
          extra=${performance
?html`
                <${Hint}
                  label="+15%"
                  text=${t('plans.ramBonusTooltip',{ram,total:Math.round(ram*1.15*10)/10})}
                />
              `
:null}
        >
          ${isFree
?t('plans.freeRam')
:performance
?html`${t('planCard.ramGb',{ram})} ${t('plans.ddr5')} ${t('plans.ram')}`
:t('plans.ramGb',{amount:ram})}
        <//>
        <${Spec}>${storage}<//>
        ${

''}
        <${Spec} ok=${performance||cpuPercent>0}>${cpuLine(t,performance,cpuPercent)}<//>
        <${Spec}>${t('plans.players',{count:players})}<//>
        <${Spec}>${t('plans.ddosProtection')}<//>
      </ul>

      <div class="mcsh-plan__cta">
        ${soldOut
?html`
              <span class="mcsh-btn mcsh-btn-ghost mcsh-btn--block" aria-disabled="true">
                ${oosLabel}
              </span>
            `
:tooSmall
?html`
              <span class="mcsh-btn mcsh-btn-ghost mcsh-btn--block" aria-disabled="true">
                ${t('snapshotOrder.tooSmall')}
              </span>
              <span class="mcsh-plan-card__toosmall">
                <${Icon} name="alert-triangle" size=${12} />
                ${t('snapshotOrder.tooSmallDetail',{need:bytes(snapshotBytesNeeded(snapshot)),disk:`${diskGb} GB`})}
              </span>
            `
:html`
              <a
                class=${`mcsh-btn mcsh-btn--block ${popular||isFree?'mcsh-btn-accent':'mcsh-btn-ghost'}`}
                href=${href}
                onClick=${choose}
              >
                ${isFree?t('plans.startFree'):t('plans.selectPlan',{name})}
                ${!isFree&&html`<${Icon} name="arrow-right" size=${14} />`}
              </a>
            `}
      </div>
    </article>
  `;
}






const NAME_MARK='\u0000';
function withStrong(sentence,name){
const[before,after='']=String(sentence).split(NAME_MARK);
return html`${before}<strong>${name}</strong>${after}`;
}








export function tooSmallClause(t,snapshot,plans){
const rows=Array.isArray(plans)?plans:[];
if(!snapshot||!rows.length)return'';
const small=rows.filter((product)=>planTooSmall(product,snapshot)).length;
if(!small)return'';
return small===rows.length?t('snapshotOrder.pickPlanNone'):t('snapshotOrder.pickPlan');
}








export function SnapshotOrderStrip({t,order,plans=[]}){
if(!order.uuid)return null;
const clear=(e)=>{
if(e.metaKey||e.ctrlKey||e.shiftKey)return;
e.preventDefault();
order.clear();
};
if(order.loading){
return html`<p class="mcsh-snap-strip" role="status"><span class="mcsh-snap-strip__text">${t('snapshotOrder.loading')}</span></p>`;
}
if(order.error==='login'){
const next=`/login?next=${encodeURIComponent(`/products?snapshot=${order.uuid}`)}`;
return html`
      <p class="mcsh-snap-strip is-warn" role="status">
        <span class="mcsh-snap-strip__text">
          <span class="mcsh-snap-strip__mark"><${Icon} name="hard-drive" size=${15} /></span>
          ${t('snapshotOrder.loginTitle')}
        </span>
        <a class="mcsh-snap-strip__action" href=${next} onClick=${go(next)}>${t('snapshotOrder.login')}</a>
      </p>
    `;
}
if(order.error||!order.snapshot){
return html`
      <p class="mcsh-snap-strip is-warn" role="status">
        <span class="mcsh-snap-strip__text">
          <span class="mcsh-snap-strip__mark"><${Icon} name="alert-triangle" size=${15} /></span>
          ${t('snapshotOrder.missingTitle')}
        </span>
        <a class="mcsh-snap-strip__action" href="/servers?tab=snapshots" onClick=${go('/servers?tab=snapshots')}>${t('snapshotOrder.backToSnapshots')}</a>
      </p>
    `;
}
const s=order.snapshot;
const source=sourceOf(s);
const software=softwareLabel(s);
const facts=[
software,
bytes(snapshotBytesNeeded(s)),
source.name?`${t('snapshotOrder.from',{server:source.name})}${source.deleted?` (${t('snapshotOrder.deleted')})`:''}`:'',
].filter(Boolean);
const rule=tooSmallClause(t,s,plans);
return html`
    <p class="mcsh-snap-strip" role="status">
      <span class="mcsh-snap-strip__text">
        <span class="mcsh-snap-strip__mark"><${Icon} name="rotate-cw" size=${15} /></span>
        <span class="mcsh-snap-strip__lead">${withStrong(t('snapshotOrder.restoringFrom',{name:NAME_MARK}),s.name||'snapshot')}</span>
        ${facts.map((fact)=>html`<span class="mcsh-snap-strip__fact">${fact}</span>`)}
        ${rule&&html`<span class="mcsh-snap-strip__rule">${rule}</span>`}
      </span>
      <a class="mcsh-snap-strip__action" href="/products" onClick=${clear}>${t('snapshotOrder.dontUse')}</a>
    </p>
  `;
}








function ExternalServerCard({t,period,product}){
useDisplayCurrency();
const ready=product!==undefined;
const sellable=Boolean(product)&&!isProductOutOfStock(product);
return html`
    <article class="mcsh-plan mcsh-plan--tall">
      <div class="mcsh-plan__row">
        <span class="mcsh-plan__glyph"><${Icon} name="globe" size=${20} /></span>
        <span class="mcsh-plan__chip">${t('external.proxy')}</span>
      </div>
      <h3 class="mcsh-plan__name">${t('external.title')}</h3>
      <p class="mcsh-plan__meta">${t('external.subtitle')}</p>

      <div class="mcsh-plan__price">
        <span class="mcsh-plan__from">${t('external.from')}</span>
        <span class="mcsh-plan__amount">
          ${product?periodPrice(product,period):priceLabel(EXTERNAL_MONTHLY_CENTS,period)}
        </span>
        <span class="mcsh-plan__cycle">/${t(`plans.${periodKey(period)}`)}</span>
      </div>

      <ul class="mcsh-plan__specs">
        <${Spec}>${t('external.subdomain')}<//>
        <${Spec}>${t('external.customDomain')}<//>
        <${Spec}>${t('external.ddosProxy')}<//>
        <${Spec}>${t('external.serverList')}<//>
        <${Spec}>${t('external.noMigration')}<//>
      </ul>

      <div class="mcsh-plan__cta">
        ${sellable
?html`
              <a
                class="mcsh-btn mcsh-btn-ghost mcsh-btn--block"
                href=${`/products/external-server/purchase?billing=${encodeURIComponent(period)}`}
                onClick=${go(`/products/external-server/purchase?billing=${encodeURIComponent(period)}`)}
              >
                ${t('external.connect')}
              </a>
            `
:html`
              <button type="button" class="mcsh-btn mcsh-btn--block" disabled>
                ${ready?t('external.comingSoon'):t('checkout.waitingToCreate',{defaultValue:'Loading..'})}
              </button>
            `}
      </div>
    </article>
  `;
}

export function ProductsPage(){
const t=useT('products');
const{billingPeriod}=usePriceStore();
const{hardwareTier,setHardwareTier}=useTierStore();
const{plans:catalogue}=usePlans();
const steps=useMemo(()=>(catalogue?buildLadder(catalogue):null),[catalogue]);

const externalProduct=useExternalProduct();
const order=useOrderSnapshot();
const snapshot=order.snapshot;

useEffect(()=>{
const query=getQuery();
if(query.tier==='budget'||query.tier==='performance'){
setHardwareTier(query.tier);
}
},[]);

const visible=stepsForTier(steps||[],hardwareTier).map((step)=>({
step,
product:productFor(step,hardwareTier),
})).filter((row)=>row.product);
const faq=t('faq.items',{returnObjects:true});
const faqItems=Array.isArray(faq)?faq:[];
const main=visible.slice(0,8);
const higher=visible.slice(8);

const listed=useRef(false);
useEffect(()=>{
if(listed.current||!visible.length)return;
listed.current=true;
viewItemList(LIST_PLANS,visible.map(({product})=>planItem(product,{
price:isFreeProduct(product)?0:periodUsd(product,billingPeriod),
})));
},[visible.length]);

return html`
    <div class="mcsh-products">
      <section class="mcsh-products__hero">
        <div class="mcsh-wrap mcsh-wrap--xl">
          <div class="mcsh-section__head">
            <p class="mcsh-products__kicker">${t('page.badge')}</p>
            <h1 class="mcsh-h2" style="margin-top:1.25rem">
              ${t('page.heading')} <span class="mcsh-accent">${t('page.headingHighlight')}</span>
            </h1>
            <p>${t('page.description')}</p>
            <div class="mcsh-plan-toolbar">
              <${TierToggle} value=${hardwareTier} onChange=${setHardwareTier} />
              <${BillingSelect} products=${visible.map((row)=>row.product)} />
            </div>
          </div>
          <${SnapshotOrderStrip} t=${t} order=${order} plans=${visible.map((row)=>row.product)} />
        </div>
      </section>

      <section class="mcsh-section mcsh-section--tight">
        <div class="mcsh-wrap mcsh-wrap--xl">
          ${steps===null
?html`
                <div class="mcsh-plan-grid mcsh-plan-grid--four">
                  ${Array.from({length:8}).map(
()=>html`<div class="mcsh-skel" style="height:471px;border-radius:1rem"></div>`,
)}
                </div>
              `
:html`
                <div class="mcsh-plan-grid mcsh-plan-grid--four">
                  ${main.map(
({step,product},i)=>html`
                      <${PlanCard}
                        key=${`${hardwareTier}:${step.key}`}
                        t=${t}
                        product=${product}
                        period=${billingPeriod}
                        delay=${i*120}
                        snapshot=${snapshot}
                        index=${i}
                        heading="h2"
                      />
                    `,
)}
                </div>
              `}
        </div>
      </section>

      <section class="mcsh-section mcsh-section--tight">
        <div class="mcsh-wrap mcsh-wrap--xl">
          <div class="mcsh-section__head mcsh-section__head--split">
            <div>
              <p class="mcsh-eyebrow mcsh-eyebrow--wide">${t('higherTier.eyebrow')}</p>
              <h2 class="mcsh-h3">${t('higherTier.title')}</h2>
            </div>
            <p>${t('higherTier.subtitle')}</p>
          </div>
          <div class="mcsh-plan-grid mcsh-plan-grid--three">
            <${ExternalServerCard} t=${t} period=${billingPeriod} product=${externalProduct} />
            ${higher.map(
({step,product},i)=>html`
                <${PlanCard}
                  key=${`${hardwareTier}:${step.key}`}
                  t=${t}
                  product=${product}
                  period=${billingPeriod}
                  delay=${i*120}
                  snapshot=${snapshot}
                  index=${main.length+i}
                />
              `,
)}
          </div>
        </div>
      </section>

      <${FAQSection} hideContact=${true} title=${t('faq.title')} items=${faqItems} />

      <section class="mcsh-section mcsh-section--tight mcsh-center">
        <div class="mcsh-wrap mcsh-wrap--lg">
          <h2 class="mcsh-h2">${t('page.notSureTitle')}</h2>
          <p class="mcsh-lede">${t('page.notSureSubtitle')}</p>
          <div class="mcsh-hero__actions">
            <a class="mcsh-btn mcsh-btn-outline mcsh-btn--lg" href=${DISCORD_URL} target="_blank" rel="noopener noreferrer">
              ${t('page.contactSales')}
            </a>
          </div>
        </div>
      </section>
    </div>
  `;
}
