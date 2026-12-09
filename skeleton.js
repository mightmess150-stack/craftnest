






import{h}from'../vendor/preact.mjs';
import htm from'../vendor/htm.mjs';

const html=htm.bind(h);

function Lines({count=3,width='100%'}){
return html`
    ${Array.from({length:count}).map(
(_,i)=>html`
        <div
          class="mcsh-skel mcsh-skel--line"
          style=${`width:${i===count-1?'60%':width};margin-top:${i?'0.625rem':'0'}`}
        ></div>
      `,
)}
  `;
}

const SHAPES={



home:()=>html`
    <div class="mcsh-home" aria-hidden="true">
      <section class="mcsh-hero">
        <div class="mcsh-hero__bg"></div>
        <div class="mcsh-hero__scrim"></div>
        <div class="mcsh-hero__vignette"></div>
        <div class="mcsh-hero__inner">
          <div class="mcsh-skel" style="width:11rem;height:2.125rem;margin:0 auto 1.5rem;border-radius:9999px"></div>
          <div class="mcsh-skel" style="width:min(36rem,100%);height:clamp(2.25rem,7vw,4.5rem);margin:0 auto"></div>
          <div class="mcsh-skel" style="width:min(30rem,85%);height:clamp(2.25rem,7vw,4.5rem);margin:0.5rem auto 0"></div>
          <div class="mcsh-skel mcsh-skel--line" style="width:min(38rem,100%);margin:1.75rem auto 0"></div>
          <div class="mcsh-skel mcsh-skel--line" style="width:min(26rem,70%);margin:0.625rem auto 0"></div>
          <div class="mcsh-hero__actions">
            <div class="mcsh-skel" style="width:12.5rem;height:3.5rem;border-radius:0.75rem"></div>
            <div class="mcsh-skel" style="width:12.5rem;height:3.5rem;border-radius:0.75rem"></div>
          </div>
          <div class="mcsh-skel" style="max-width:32rem;height:6.75rem;margin:3rem auto 0;border-radius:1rem"></div>
        </div>
      </section>
    </div>
  `,
marketing:()=>html`
    <div class="mcsh-wrap" style="padding-top:4rem">
      <div class="mcsh-skel mcsh-skel--title" style="margin:0 auto"></div>
      <div style="max-width:34rem;margin:1.5rem auto 0"><${Lines} count=${2} /></div>
      <div class="mcsh-grid mcsh-grid--4" style="margin-top:3rem">
        ${Array.from({length:4}).map(()=>html`<div class="mcsh-skel mcsh-skel--card"></div>`)}
      </div>
    </div>
  `,
cards:()=>html`
    <div class="mcsh-wrap" style="padding-top:3rem">
      <div class="mcsh-skel mcsh-skel--title"></div>
      <div class="mcsh-grid mcsh-grid--3" style="margin-top:2rem">
        ${Array.from({length:6}).map(
()=>html`<div class="mcsh-skel" style="height:11rem;border-radius:1rem"></div>`,
)}
      </div>
    </div>
  `,
list:()=>html`
    <div class="mcsh-wrap" style="padding-top:3rem">
      <div class="mcsh-skel mcsh-skel--title"></div>
      <div class="mcsh-stack" style="margin-top:2rem">
        ${Array.from({length:5}).map(()=>html`<div class="mcsh-skel mcsh-skel--row"></div>`)}
      </div>
    </div>
  `,
detail:()=>html`
    <div class="mcsh-wrap mcsh-wrap--narrow" style="padding-top:3rem">
      <div class="mcsh-skel mcsh-skel--title"></div>
      <div class="mcsh-skel" style="height:16rem;border-radius:1rem;margin-top:1.5rem"></div>
    </div>
  `,
form:()=>html`
    <div class="mcsh-wrap mcsh-wrap--narrow" style="padding-top:3rem">
      <div class="mcsh-skel mcsh-skel--title"></div>
      <div class="mcsh-stack" style="margin-top:2rem;max-width:32rem">
        ${Array.from({length:4}).map(
()=>html`<div class="mcsh-skel" style="height:3rem;border-radius:0.75rem"></div>`,
)}
      </div>
    </div>
  `,
auth:()=>html`
    <div style="max-width:var(--mcsh-w-md);margin:0 auto;padding:4rem 1.25rem">
      <div class="mcsh-skel" style="height:2.5rem;width:2.5rem;border-radius:0.75rem;margin:0 auto"></div>
      <div class="mcsh-skel mcsh-skel--title" style="margin:1.5rem auto 0;max-width:14rem"></div>
      <div class="mcsh-stack" style="margin-top:2rem">
        ${Array.from({length:3}).map(
()=>html`<div class="mcsh-skel" style="height:3rem;border-radius:0.75rem"></div>`,
)}
      </div>
    </div>
  `,
workspace:()=>html`
    <div class="mcsh-panel-layout">
      <aside class="mcsh-panel-side">
        <div class="mcsh-skel" style="height:3rem;border-radius:0.75rem"></div>
        <div class="mcsh-stack" style="margin-top:1.5rem;gap:0.5rem">
          ${Array.from({length:8}).map(
()=>html`<div class="mcsh-skel" style="height:2rem;border-radius:0.5rem"></div>`,
)}
        </div>
      </aside>
      <div class="mcsh-panel-main">
        <div class="mcsh-stat-strip">
          ${Array.from({length:4}).map(
()=>html`<div class="mcsh-skel" style="height:5.5rem;border-radius:0.5rem"></div>`,
)}
        </div>
        <div class="mcsh-skel" style="height:18rem;border-radius:1rem"></div>
      </div>
    </div>
  `,
article:()=>html`
    <div class="mcsh-wrap mcsh-wrap--narrow" style="padding-top:3rem">
      <div class="mcsh-skel mcsh-skel--title"></div>
      <div style="margin-top:2rem"><${Lines} count=${8} /></div>
    </div>
  `,
guides:()=>html`
    <div class="mcsh-wrap" style="padding-top:3rem">
      <div class="mcsh-skel mcsh-skel--title"></div>
      <div class="mcsh-skel mcsh-skel--line" style="width:42%;margin-top:0.75rem"></div>
      <div class="mcsh-guides-toolbar">
        <div class="mcsh-skel" style="height:2.5rem;flex:1;border-radius:0.75rem"></div>
        <div class="mcsh-skel" style="height:2.5rem;width:7.5rem;border-radius:0.75rem"></div>
      </div>
      <div class="mcsh-guides-grid">
        ${Array.from({length:6},(_,i)=>html`<${GuidePostSkeleton} key=${i} />`)}
      </div>
    </div>
  `,
};


export function GuidePostSkeleton(){
return html`
    <article class="mcsh-guide-card mcsh-guide-skeleton" aria-hidden="true">
      <div class="mcsh-guide-card-cover mcsh-skel"></div>
      <div class="mcsh-guide-card-body">
        <div class="mcsh-skel" style="height:1.05rem;width:82%;margin-bottom:0.35rem"></div>
        <${Lines} count=${2} />
        <div class="mcsh-guide-card-meta" style="margin-top:0.65rem">
          <div class="mcsh-skel" style="height:0.65rem;width:4.5rem"></div>
          <div class="mcsh-skel" style="height:0.65rem;width:3.2rem"></div>
        </div>
      </div>
    </article>
  `;
}

export function PageSkeleton({shape='list'}){
const render=SHAPES[shape]||SHAPES.list;
return render();
}


export function BlockSkeleton({height='8rem',radius='1rem'}){
return html`<div class="mcsh-skel" style=${`height:${height};border-radius:${radius}`}></div>`;
}


export function SkeletonRows({rows=4,height='3.25rem',panel=true}){
const body=html`
    ${Array.from({length:rows}).map(
(_,i)=>html`<div key=${i} class="mcsh-skel" style=${`height:${height};border-radius:0.5rem;margin-top:${i?'0.5rem':'0'}`}></div>`,
)}
  `;
if(!panel)return html`<div aria-hidden="true">${body}</div>`;
return html`<div class="mcsh-card mcsh-card--pad" aria-hidden="true">${body}</div>`;
}


export function SkeletonCards({count=3,height='11rem'}){
return html`
    <div class="mcsh-slist-grid" aria-hidden="true">
      ${Array.from({length:count}).map(
(_,i)=>html`<div key=${i} class="mcsh-skel" style=${`height:${height};border-radius:1rem`}></div>`,
)}
    </div>
  `;
}
