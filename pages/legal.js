






import{h,Fragment}from'../vendor/preact.mjs';
import{useEffect,useState}from'../vendor/hooks.mjs';
import htm from'../vendor/htm.mjs';
import{Icon}from'../lib/icons.js';
import{go}from'../lib/nav.js';
import{PRIVACY_SECTIONS,REFUND_SECTIONS,TOS_SECTIONS}from'../data/legal.js';
import{DISCORD_URL}from'../components/layout.js';

const html=htm.bind(h);

const UPDATED='Last updated: September 2026';
const SUPPORT_EMAIL='support@mcserverhost.com';





function anchorFor(section,index){
const slug=String(section.title||'')
.toLowerCase()
.replace(/[^a-z0-9]+/g,'-')
.replace(/^-+|-+$/g,'');
return slug||`section-${index+1}`;
}








function useActiveSection(anchors){
const[active,setActive]=useState('');
const key=anchors.join('|');
useEffect(()=>{
if(!anchors.length)return undefined;
const mark=()=>{
let current=anchors[0];
for(const id of anchors){
const el=document.getElementById(id);
if(!el)continue;
if(el.getBoundingClientRect().top<=120)current=id;
else break;
}
setActive(current);
};
mark();
window.addEventListener('scroll',mark,{passive:true});
return()=>window.removeEventListener('scroll',mark);
},[key]);
return active;
}

function TableOfContents({sections,anchors,active,open,onToggle}){
const jump=(anchor)=>(event)=>{
if(!document.getElementById(anchor))return;
event.preventDefault();
onToggle(false);
history.replaceState(null,'',`#${anchor}`);



requestAnimationFrame(()=>{
document.getElementById(anchor)?.scrollIntoView({behavior:'smooth',block:'start'});
});
};

return html`
    <aside class="mcsh-legal-aside">
      <button
        type="button"
        class="mcsh-legal-toc__toggle"
        aria-expanded=${open?'true':'false'}
        onClick=${()=>onToggle(!open)}
      >
        <${Icon} name="menu" size=${15} />
        <span>Jump to section</span>
        <span class="mcsh-legal-toc__caret"><${Icon} name="chevron-down" size=${15} /></span>
      </button>
      <nav class=${`mcsh-legal-toc${open?' is-open':''}`} aria-label="Sections">
        <p class="mcsh-legal-toc__title">On this page</p>
        <ol>
          ${sections.map(
(section,i)=>html`
              <li key=${anchors[i]}>
                <a
                  href=${`#${anchors[i]}`}
                  class=${active===anchors[i]?'is-current':''}
                  aria-current=${active===anchors[i]?'true':undefined}
                  onClick=${jump(anchors[i])}
                >
                  <span class="mcsh-legal-toc__num">${section.id??i+1}</span>
                  <span>${section.title}</span>
                </a>
              </li>
            `,
)}
        </ol>
      </nav>
    </aside>
  `;
}






function Shell({eyebrow,eyebrowIcon='shield',title,subtitle,children,cta,sections,updated=UPDATED}){
const list=sections||[];
const anchors=list.map(anchorFor);
const active=useActiveSection(anchors);
const[tocOpen,setTocOpen]=useState(false);

const header=html`
    <${Fragment}>
      <a class="mcsh-legal__back" href="/" onClick=${go('/')}>
        <${Icon} name="chevron-left" size=${16} />Back to Home
      </a>

      <header class="mcsh-legal__header">
        <p class="mcsh-legal__eyebrow">
          <${Icon} name=${eyebrowIcon} size=${14} />${eyebrow}
        </p>
        <h1 class="mcsh-legal__title">${title}</h1>
        <p class="mcsh-legal__sub">${subtitle}</p>
        <p class="mcsh-legal__updated">${updated}</p>
      </header>
    <//>
  `;

if(!list.length){
return html`
      <div class="mcsh-legal" lang="en" dir="ltr">
        <div class="mcsh-wrap mcsh-wrap--lg">
          ${header}
          <div class="mcsh-legal__body">${children}</div>
          ${cta}
        </div>
      </div>
    `;
}

return html`
    <div class="mcsh-legal" lang="en" dir="ltr">
      <div class="mcsh-wrap mcsh-wrap--xl">
        ${header}
        <div class="mcsh-legal-layout">
          <div class="mcsh-legal-main">
            <div class="mcsh-legal__body">${children}</div>
            ${cta}
          </div>
          <${TableOfContents}
            sections=${list}
            anchors=${anchors}
            active=${active}
            open=${tocOpen}
            onToggle=${setTocOpen}
          />
        </div>
      </div>
    </div>
  `;
}






function ContactCta({icon='mail',title,body,action}){
return html`
    <section class="mcsh-legal__cta">
      <span class="mcsh-legal__cta-icon"><${Icon} name=${icon} size=${22} /></span>
      <h2>${title}</h2>
      <p>${body}</p>
      ${action
?html`
          <a class="mcsh-legal__cta-btn" href=${action.href} onClick=${go(action.href)}>${action.label}</a>
          <p class="mcsh-legal__cta-alt">or email <a href=${`mailto:${SUPPORT_EMAIL}`}>${SUPPORT_EMAIL}</a></p>
        `
:html`<a class="mcsh-legal__cta-btn" href=${`mailto:${SUPPORT_EMAIL}`}>${SUPPORT_EMAIL}</a>`}
    </section>
  `;
}


const REFUND_TICKET='/support/new?department=billing&from=%2Frefund-policy';















function Bullets(items,marker){
return html`
    <ul class="mcsh-legal__list">
      ${items.map((item)=>{
const object=item&&typeof item==='object';
const text=object?item.text:item;
return html`
          <li key=${text}>
            ${marker==='neutral'
?html`<span class="mcsh-legal__dot" aria-hidden="true"></span>`
:html`
                  <span
                    class=${`mcsh-plan__tick${marker==='cross'?' mcsh-legal__cross':''}`}
                  >
                    <${Icon}
                      name=${marker==='cross'?'x':(object&&item.icon)||'check'}
                      size=${10}
                    />
                  </span>
                `}
            <span>${text}</span>
          </li>
        `;
})}
    </ul>
  `;
}






function Definitions(entries){
return html`
    <dl class="mcsh-legal__defs">
      ${entries.map(
(entry)=>html`
          <div key=${entry.term}>
            <dt>${entry.term}</dt>
            <dd>${entry.text}</dd>
          </div>
        `,
)}
    </dl>
  `;
}






function renderContent(content){
if(!content)return null;
if(typeof content==='string')return html`<p>${content}</p>`;
if(!Array.isArray(content))return null;
if(content.every((row)=>row&&typeof row==='object'&&'label'in row)){
return html`
      <dl class="mcsh-legal__facts">
        ${content.map(
(row)=>html`
            <div key=${row.label}>
              <dt>${row.label}</dt>
              <dd>${row.value}</dd>
            </div>
          `,
)}
      </dl>
    `;
}
return content.map((line)=>html`<p key=${String(line).slice(0,24)}>${line}</p>`);
}






function Section({section,index,anchor}){
return html`
    <section class="mcsh-legal__section" id=${anchor}>
      <div class="mcsh-legal__head">
        ${section.icon
&&html`<span class="mcsh-legal__icon"><${Icon} name=${section.icon} size=${18} /></span>`}
        <div class="mcsh-legal__head-copy">
          ${section.id?html`<span class="mcsh-legal__num">Section ${section.id}</span>`:null}
          <h2>${section.title}</h2>
        </div>
      </div>

      ${section.description&&html`<p>${section.description}</p>`}

      ${renderContent(section.content)}

      ${section.subsections
&&section.subsections.map(
(sub)=>html`
            <div class="mcsh-legal__sub-block" key=${sub.title}>
              <h3>${sub.title}</h3>
              ${sub.content&&html`<p>${sub.content}</p>`}
              ${sub.list&&Bullets(sub.list,section.marker)}
            </div>
          `,
)}

      ${section.groups
&&section.groups.map(
(group)=>html`
            <div class="mcsh-legal__sub-block" key=${group.subtitle}>
              <h3>${group.subtitle}</h3>
              ${Bullets(group.items||[],section.marker)}
            </div>
          `,
)}

      ${section.definitions&&Definitions(section.definitions)}
      ${section.list&&Bullets(section.list,section.marker)}
      ${section.items&&Bullets(section.items,section.marker)}

      ${section.prohibited
&&html`
            <div class="mcsh-legal__prohibited">
              ${section.prohibitedTitle
&&html`<p class="mcsh-legal__prohibited-title">${section.prohibitedTitle}</p>`}
              ${section.prohibited.map(
(item)=>html`
                  <p key=${item}>
                    <${Icon} name="x" size=${13} />
                    <span>${item}</span>
                  </p>
                `,
)}
            </div>
          `}

      ${

''}
      ${(section.paragraphs||[]).map((text)=>html`<p key=${text}>${text}</p>`)}

      ${section.note&&html`<p class="mcsh-legal__note">${section.note}</p>`}
    </section>
  `;
}

export function TOSPage(){
return html`
    <${Shell}
      eyebrow="Legal Information"
      title="Terms of Service"
      subtitle="Please read these terms carefully before using our services"
      updated="Last updated: December 2026"
      sections=${TOS_SECTIONS}
      cta=${html`
        <${ContactCta}
          title="Questions About These Terms"
          body="Email us if anything here is unclear or concerns you"
        />
      `}
    >
      ${TOS_SECTIONS.map(
(section,i)=>
html`<${Section} key=${i} section=${section} index=${i} anchor=${anchorFor(section,i)} />`,
)}
    <//>
  `;
}

export function PrivacyPolicy(){
return html`
    <${Shell}
      eyebrow="Legal Information"
      eyebrowIcon="lock"
      title="Privacy Policy"
      subtitle="How we collect, use, share and protect your personal information, and the rights you have over it"
      updated="Last updated: November 2026"
      sections=${PRIVACY_SECTIONS}
      cta=${html`
        <${ContactCta}
          title="Questions About Your Privacy"
          body="Email us about this policy or your personal data"
        />
      `}
    >
      ${PRIVACY_SECTIONS.map(
(section,i)=>
html`<${Section} key=${i} section=${section} index=${i} anchor=${anchorFor(section,i)} />`,
)}
    <//>
  `;
}


export function RefundPolicyPage(){
return html`
    <${Shell}
      eyebrow="Legal Information"
      eyebrowIcon="wallet"
      title="Refund Policy"
      subtitle="Our refund and cancellation policies for MCServerHost services"
      updated="Last updated: November 2026"
      sections=${REFUND_SECTIONS}
      cta=${html`
        <${ContactCta}
          icon="life-buoy"
          title="Requesting a Refund"
          body="Open a ticket with our billing team and give the invoice number. We answer in the ticket."
          action=${{href:REFUND_TICKET,label:'Open a billing ticket'}}
        />
      `}
    >
      ${REFUND_SECTIONS.map(
(section,i)=>
html`<${Section} key=${i} section=${section} index=${i} anchor=${anchorFor(section,i)} />`,
)}
    <//>
  `;
}






const CONTACT_CARDS=[
{
icon:'life-buoy',
title:'Support tickets',
body:'Open a ticket from your account. Chat and email stay in the same conversation.',
link:{label:'Open support',href:'/support'},
},
{
icon:'mail',
title:'Email Support',
body:'For general inquiries, billing questions, and technical support.',
link:{label:SUPPORT_EMAIL,href:`mailto:${SUPPORT_EMAIL}`},
},
{
icon:'life-buoy',
title:'Discord Community',
body:'Join our Discord for real-time support and community discussions.',
link:{label:'discord.gg/mcserverhost',href:DISCORD_URL,external:true},
},
];

const RESPONSE_TIME=
'We typically respond within 24 hours. Discord support is often faster during business hours.';

const CONTACT_TIPS=[
'Your MCServerHost username or the email associated with your account',
'The server ID or name (if applicable)',
'A clear description of the issue, including any error messages',
'Steps to reproduce the problem (for technical issues)',
'Screenshots or relevant log output (if available)',
];

export function ContactPage(){
return html`
    <div class="mcsh-legal" lang="en" dir="ltr">
      <div class="mcsh-wrap mcsh-wrap--lg">
        <a class="mcsh-legal__back" href="/" onClick=${go('/')}>
          <${Icon} name="chevron-left" size=${16} />Back to Home
        </a>

        ${
''}
        <header class="mcsh-legal__header">
          <p class="mcsh-legal__eyebrow">
            <${Icon} name="mail" size=${14} />Get in Touch
          </p>
          <h1 class="mcsh-legal__title">Contact Us</h1>
          <p class="mcsh-legal__sub">Reach our team by ticket, email or Discord.</p>
        </header>

        <div class="mcsh-legal__body">
          <div class="mcsh-contact-grid">
            ${CONTACT_CARDS.map(
(card)=>html`
                <div class="mcsh-card" key=${card.title}>
                  <span class="mcsh-feature__icon"><${Icon} name=${card.icon} size=${18} /></span>
                  <h3 class="mcsh-h3">${card.title}</h3>
                  <p class="mcsh-muted mcsh-sm mcsh-mt-sm">${card.body}</p>
                  ${card.link
&&html`
                        <p class="mcsh-mt-sm">
                          <a
                            class="mcsh-link"
                            href=${card.link.href}
                            target=${card.link.external?'_blank':undefined}
                            rel=${card.link.external?'noopener noreferrer':undefined}
                            >${card.link.label}</a
                          >
                        </p>
                      `}
                </div>
              `,
)}
          </div>

          <p class="mcsh-contact-sla">
            <${Icon} name="clock" size=${14} />
            <span>${RESPONSE_TIME}</span>
          </p>

          <section class="mcsh-legal__section">
            <div class="mcsh-legal__head">
              <span class="mcsh-legal__icon"><${Icon} name="check" size=${18} /></span>
              <h2>Tips for Faster Support</h2>
            </div>
            <p>To help us resolve your issue quickly, please include:</p>
            ${Bullets(CONTACT_TIPS)}
          </section>

          <section class="mcsh-legal__section">
            <div class="mcsh-legal__head">
              <span class="mcsh-legal__icon"><${Icon} name="book-open" size=${18} /></span>
              <h2>Before Contacting</h2>
            </div>
            ${
''}
            <p>
              Check our
              ${' '}<a class="mcsh-link" href="/tos" onClick=${go('/tos')}>Terms of Service</a>${' '}
              and
              ${' '}<a class="mcsh-link" href="/refund-policy" onClick=${go('/refund-policy')}>Refund Policy</a>${' '}
              for quick answers.
            </p>
          </section>

          ${''}
          <section class="mcsh-legal__section">
            <div class="mcsh-legal__head">
              <span class="mcsh-legal__icon"><${Icon} name="globe" size=${18} /></span>
              <h2>Address</h2>
            </div>
            <address class="mcsh-contact-address">
              Coritan LLC<br />
              382 NE 191st St #423171<br />
              Miami, FL 33179, US
            </address>
            <p class="mcsh-legal__note">MCServerHost is a trading name of Coritan LLC.</p>
          </section>
        </div>
      </div>
    </div>
  `;
}
