









import{h,Fragment}from'../vendor/preact.mjs';
import{useEffect,useMemo,useRef}from'../vendor/hooks.mjs';
import htm from'../vendor/htm.mjs';
import{Icon}from'../lib/icons.js';
import{go}from'../lib/nav.js';
import{useT}from'../lib/i18n.js';
import{communityApi,onCommunityWake}from'../lib/community-api.js';
import{useGlide}from'../lib/panel-glide.js';
import{useResource}from'../lib/panel-resource.js';
import{useDisplayCurrency}from'../lib/display-currency.js';
import{usePriceStore,periodKey}from'../lib/pricing.js';
import{tierIcon,tierKey}from'../lib/plan-tiers.js';
import{
buildLadder,
featuredSteps,
isFreeProduct,
freePrice,
isProductOutOfStock,
periodPrice,
periodUsd,
planIconCardUrl,
planIconUrl,
productFor,
purchaseHref,
specsOf,
storageLine,
useTierStore,
}from'../lib/catalog.js';
import{AnimatedCounter,BillingSelect,FAQSection,OtherBrandsSection,withHighlight}from'../components/marketing.js';
import{TierToggle,usePlans}from'../components/plan-card.js';
import{DISCORD_URL}from'../components/layout.js';
import{LIST_HOME,planItem,selectItem,viewItemList}from'../lib/tag-items.js';

const html=htm.bind(h);

const FEATURES=[
{key:'hardware',icon:'cpu'},
{key:'instant',icon:'zap'},
{key:'security',icon:'shield'},
];

const STATS_POLL_MS=3000;

const NO_STATS={
total_players:0,
total_servers:0,
total_accounts:0,
total_active_servers:0,
};







function useServerStats(){
const read=useResource('public:stats',()=>communityApi.stats(),{ttl:STATS_POLL_MS});
const reload=read.reload;
useEffect(()=>{


const load=()=>{
if(document.visibilityState==='hidden')return;
reload();
};
const timer=setInterval(load,STATS_POLL_MS);
const stopWake=onCommunityWake(load);
return()=>{
clearInterval(timer);
stopWake();
};
},[]);
const data=read.data;
return useMemo(()=>(data?{
total_players:Number(data.total_players)||0,
total_servers:Number(data.total_servers)||0,
total_accounts:Number(data.total_accounts)||0,
total_active_servers:Number(data.total_active_servers)||0,
}:NO_STATS),[data]);
}

function Hero({t,stats}){
return html`
    <section class="mcsh-hero">
      <div class="mcsh-hero__bg" aria-hidden="true"></div>
      <div class="mcsh-hero__scrim" aria-hidden="true"></div>
      <div class="mcsh-hero__vignette" aria-hidden="true"></div>

      <div class="mcsh-hero__inner">
        <span class="mcsh-live-pill">
          <span class="mcsh-dot mcsh-dot--on"></span>
          <${AnimatedCounter} memory="home:active" value=${stats.total_active_servers} />
          ${' '}${t('hero.serversOnline')}
        </span>

        <h1 class="mcsh-h1">
          ${t('hero.titleLine1')}<br />
          <span class="mcsh-accent">${t('hero.titleLine2')}</span>
        </h1>

        <p class="mcsh-lede">${t('hero.description')}</p>

        <div class="mcsh-hero__actions">
          <a class="mcsh-cta-primary" href="/products" onClick=${go('/products')}>
            ${t('hero.createServer')}
            <${Icon} name="arrow-right" size=${18} />
          </a>
          <a class="mcsh-cta-glass" href=${DISCORD_URL} target="_blank" rel="noopener noreferrer">
            <img src="/assets/images/discord-80.webp" alt="" width="20" height="20" class="mcsh-invert" />
            ${t('hero.joinDiscord')}
          </a>
        </div>

        <div class="mcsh-stats">
          <div>
            <strong><${AnimatedCounter} memory="home:players" value=${stats.total_players} /></strong>
            <span>${t('hero.playersOnline')}</span>
          </div>
          <div>
            <strong><${AnimatedCounter} memory="home:servers" value=${stats.total_servers} /></strong>
            <span>${t('hero.activeServers')}</span>
          </div>
          <div>
            <strong><${AnimatedCounter} memory="home:accounts" value=${stats.total_accounts} /></strong>
            <span>${t('hero.registeredUsers')}</span>
          </div>
        </div>
      </div>
    </section>
  `;
}

function Features({t}){
return html`
    <section class="mcsh-section mcsh-section--dark">
      <div class="mcsh-wrap mcsh-wrap--xl">
        <div class="mcsh-section__head">
          <h2 class="mcsh-h2">${withHighlight(t('features.heading'))}</h2>
          <p>${t('features.subtitle')}</p>
        </div>
        <div class="mcsh-features">
          ${FEATURES.map(
(f)=>html`
              <div class="mcsh-feature" key=${f.key}>
                <div class="mcsh-feature__icon"><${Icon} name=${f.icon} size=${20} /></div>
                <h3 class="mcsh-h3">${t(`features.items.${f.key}.title`)}</h3>
                <p>${t(`features.items.${f.key}.description`)}</p>
              </div>
            `,
)}
        </div>
      </div>
    </section>
  `;
}

function PlanCard({t,tp,product,period,index}){
useDisplayCurrency();
const detail=specsOf(product);
const isFree=isFreeProduct(product);
const ram=Number(detail.ram_gb)||0;
const popular=Boolean(product?.metadata?.most_popular);
const href=purchaseHref(product,period);
const performance=(product?.metadata?.tier_code||'')==='performance';
const players=performance
?ram*4
:Number(detail.ideal_players)||(isFree?ram*2:ram*4);
const disk=Number(detail.disk_gb)||0;
const name=isFree?tp(tierKey(ram,true)):product?.name||tp(tierKey(ram,false));
const soldOut=isProductOutOfStock(product);
const oosLabel=t('plans.outOfStock',{defaultValue:'Out of stock'});
const choose=(e)=>{
selectItem(LIST_HOME,planItem(product,{price:isFree?0:periodUsd(product,period)}),index);
go(href)(e);
};

const specs=isFree
?[
tp('plans.freeRam'),
storageLine(disk||10,t('plans.ssdStorage')),
t('plans.players',{count:players}),
t('plans.intelMultiCore'),
]
:performance
?[
`${tp('planCard.ramGb',{ram})} ${t('plans.ddr5')} ${t('plans.ram')}`,
storageLine(disk,t('plans.nvmeSSD')),
t('plans.players',{count:players}),
t('plans.ryzen9950x'),
t('plans.ddosProtection'),
]
:[
tp('plans.ramGb',{amount:ram}),
storageLine(disk,detail.storage_label,t('plans.ssdStorage')),
t('plans.players',{count:players}),
t('plans.ddosProtection'),
];

return html`
    <article class=${`mcsh-plan${popular?' is-popular':''}${soldOut?' is-oos':''}`}>
      ${popular&&html`<span class="mcsh-plan__badge">${t('plans.mostPopular')}</span>`}

      <div class="mcsh-plan__icon">
        <img src=${planIconCardUrl(planIconUrl(product?.metadata?.icon)||tierIcon(ram,isFree))} alt="" loading="lazy" width="96" height="96" />
      </div>

      <h3 class="mcsh-plan__name">
        <span translate=${isFree?undefined:'no'}>${name}</span>
        ${soldOut&&html`<span class="mcsh-plan__oos">${oosLabel}</span>`}
      </h3>
      <p class="mcsh-plan__meta">
        <${Icon} name=${isFree?'clock':'gamepad-2'} size=${13} />
        ${isFree?t('plans.autoSleep'):t('plans.alwaysOnline')}
      </p>

      <div class="mcsh-plan__price">
        <span class="mcsh-plan__amount">${isFree?freePrice():periodPrice(product,period)}</span>
        <span class="mcsh-plan__cycle">
          ${isFree?t('plans.forever'):`/${t(`billing.${periodKey(period)}`)}`}
        </span>
      </div>

      <ul class="mcsh-plan__specs">
        ${specs.map(
(spec)=>html`
            <li class="mcsh-plan__spec" key=${spec}>
              <span class="mcsh-plan__tick"><${Icon} name="check" size=${10} /></span>
              <span>${spec}</span>
            </li>
          `,
)}
      </ul>

      <div class="mcsh-plan__cta">
        ${soldOut
?html`
              <span class="mcsh-btn mcsh-btn-ghost mcsh-btn--block" aria-disabled="true">
                ${oosLabel}
              </span>
            `
:html`
              <a
                class=${`mcsh-btn mcsh-btn--block ${popular||isFree?'mcsh-btn-accent':'mcsh-btn-ghost'}`}
                href=${href}
                aria-label=${isFree?undefined:`${t('plans.getStarted')}: ${name}`}
                onClick=${choose}
              >
                ${isFree?t('plans.startFree'):t('plans.getStarted')}
              </a>
            `}
      </div>
    </article>
  `;
}

function Testimonials({t}){
const items=t('testimonials.items',{returnObjects:true});
const list=Array.isArray(items)?items:[];
const rowOne=list.slice(0,5);
const rowTwo=list.slice(5,10);

const card=(item,key)=>html`
    <article class="mcsh-review" key=${key}>
      <div class="mcsh-review__stars">
        ${[0,1,2,3,4].map(()=>html`<${Icon} name="star" size=${14} />`)}
      </div>
      <p class="mcsh-review__text">${item.text}</p>
      <div class="mcsh-review__who">
        <span class="mcsh-review__avatar">${(item.name||'?').charAt(0).toUpperCase()}</span>
        <span>
          <span class="mcsh-review__name">${item.name}</span>
          <span class="mcsh-review__country">${item.title}</span>
        </span>
      </div>
    </article>
  `;

return html`
    <section class="mcsh-section mcsh-section--reviews">
      <div class="mcsh-wrap mcsh-wrap--xl">
        <div class="mcsh-section__head">
          <h2 class="mcsh-h2">
            ${t('testimonials.title')} <span class="mcsh-accent">${t('testimonials.titleHighlight')}</span>
          </h2>
          <p>${t('testimonials.subtitle')}</p>
        </div>
      </div>
      <div class="mcsh-marquee">
        <div class="mcsh-marquee__row mcsh-marquee__row--left">
          ${rowOne.map((item,i)=>card(item,`a${i}`))}
          ${rowOne.map((item,i)=>card(item,`b${i}`))}
        </div>
        <div class="mcsh-marquee__row mcsh-marquee__row--right">
          ${rowTwo.map((item,i)=>card(item,`c${i}`))}
          ${rowTwo.map((item,i)=>card(item,`d${i}`))}
        </div>
      </div>
    </section>
  `;
}

export function HomePage(){
const t=useT('home');
const tp=useT('products');
const stats=useServerStats();
const{billingPeriod}=usePriceStore();
const{hardwareTier,setHardwareTier}=useTierStore();
const{plans:catalogue}=usePlans();
const steps=useMemo(()=>(catalogue?buildLadder(catalogue):null),[catalogue]);



useGlide({skip:'.mcsh-marquee'});

const plans=featuredSteps(steps||[],hardwareTier)
.map((step)=>productFor(step,hardwareTier))
.filter(Boolean);

const listed=useRef(false);
useEffect(()=>{
if(listed.current||!plans.length)return;
listed.current=true;
viewItemList(LIST_HOME,plans.map((product)=>planItem(product,{
price:isFreeProduct(product)?0:periodUsd(product,billingPeriod),
})));
},[plans.length]);

return html`
    <div class="mcsh-home">
      <${Hero} t=${t} stats=${stats} />
      <${Features} t=${t} />

      <section class="mcsh-section mcsh-section--pricing">
        <div class="mcsh-wrap mcsh-wrap--xl">
          <div class="mcsh-section__head">
            <h2 class="mcsh-h2">${withHighlight(t('plans.heading'))}</h2>
            <p>${t('plans.subtitle')}</p>
            <div class="mcsh-plan-toolbar">
              <${TierToggle} value=${hardwareTier} onChange=${setHardwareTier} />
              <${BillingSelect} products=${plans} />
            </div>
          </div>

          <div class="mcsh-plan-grid mcsh-plan-grid--four">
            ${steps===null
?Array.from({length:4}).map(
()=>html`<div class="mcsh-skel" style="height:440px;border-radius:1rem"></div>`,
)
:plans.map(
(product,index)=>html`
                    <${PlanCard}
                      key=${product.slug}
                      t=${t}
                      tp=${tp}
                      product=${product}
                      period=${billingPeriod}
                      index=${index}
                    />
                  `,
)}
          </div>

          <p class="mcsh-center mcsh-mt-lg">
            <a class="mcsh-link" href="/products" onClick=${go('/products')}>${t('plans.viewAllPlans')}</a>
          </p>
        </div>
      </section>

      <${Testimonials} t=${t} />
      <${FAQSection} hideContact=${true} />

      <section class="mcsh-cta">
        <div class="mcsh-wrap mcsh-wrap--lg">
          <h2 class="mcsh-h2">
            ${t('cta.title')} <span class="mcsh-accent">${t('cta.titleHighlight')}</span>${t('cta.titleSuffix')}
          </h2>
          <p class="mcsh-lede">${t('cta.subtitle')}</p>
          <div class="mcsh-hero__actions">
            <a class="mcsh-cta-primary" href="/products" onClick=${go('/products')}>
              ${t('cta.createFreeServer')}
            </a>
            <a class="mcsh-cta-glass" href=${DISCORD_URL} target="_blank" rel="noopener noreferrer">
              <img src="/assets/images/discord-80.webp" alt="" width="20" height="20" class="mcsh-invert" />
              ${t('cta.joinDiscord')}
            </a>
          </div>
        </div>
      </section>

      <${OtherBrandsSection} />
    </div>
  `;
}
