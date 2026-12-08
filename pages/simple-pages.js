





import{h,Fragment}from'../vendor/preact.mjs';
import htm from'../vendor/htm.mjs';
import{Icon}from'../lib/icons.js';
import{go}from'../lib/nav.js';
import{useT}from'../lib/i18n.js';
import{DISCORD_URL}from'../components/layout.js';

const html=htm.bind(h);

const PERKS=[
{icon:'clock',title:'flexibleHours',body:'flexibleHoursDesc'},
{icon:'globe',title:'remoteWork',body:'remoteWorkDesc'},
{icon:'star',title:'greatBenefits',body:'greatBenefitsDesc'},
];

export function CareersPage(){
const t=useT('common');
const duties=['duty1','duty2','duty3','duty4'];
const requirements=['req1','req2','req3','req4'];

const column=(heading,keys)=>html`
    <div class="mcsh-role__col">
      <h3 class="mcsh-role__col-title">${t(`careers.${heading}`)}</h3>
      <ul class="mcsh-role__list">
        ${keys.map(
(key)=>html`
            <li key=${key}>
              <span class="mcsh-plan__tick"><${Icon} name="check" size=${10} /></span>
              <span>${t(`careers.${key}`)}</span>
            </li>
          `,
)}
      </ul>
    </div>
  `;

return html`
    <div class="mcsh-page-dark">
      <section class="mcsh-products__hero">
        <div class="mcsh-wrap mcsh-wrap--lg">
          <div class="mcsh-section__head">
            <p class="mcsh-products__kicker">${t('careers.badge')}</p>
            <h1 class="mcsh-h2" style="margin-top:1.25rem">
              ${t('careers.title')} <span class="mcsh-accent">${t('careers.titleHighlight')}</span>
            </h1>
            <p>${t('careers.subtitle')}</p>
          </div>
        </div>
      </section>

      ${

''}
      <section class="mcsh-section mcsh-section--tight mcsh-careers">
        <div class="mcsh-wrap mcsh-wrap--lg">
          <div class="mcsh-features">
            ${PERKS.map(
(perk)=>html`
                <div class="mcsh-feature" key=${perk.title}>
                  <div class="mcsh-feature__icon"><${Icon} name=${perk.icon} size=${20} /></div>
                  <h3 class="mcsh-h3">${t(`careers.${perk.title}`)}</h3>
                  <p>${t(`careers.${perk.body}`)}</p>
                </div>
              `,
)}
          </div>

          <article class="mcsh-role">
            <header class="mcsh-role__head">
              <div>
                <h2 class="mcsh-role__title">${t('careers.supportRole')}</h2>
                <p class="mcsh-role__summary">${t('careers.supportRoleDesc')}</p>
              </div>
              ${
''}
              <ul class="mcsh-role__meta">
                <li><span class="mcsh-pill"><${Icon} name="globe" size=${11} />${t('careers.remoteWork')}</span></li>
                <li><span class="mcsh-pill"><${Icon} name="clock" size=${11} />${t('careers.flexibleHours')}</span></li>
              </ul>
            </header>

            <div class="mcsh-role__cols">
              ${column('whatYoullDo',duties)}
              ${column('whatWereLookingFor',requirements)}
            </div>

            <footer class="mcsh-role__foot">
              <p>${t('careers.readyToJoin')}</p>
              <a
                class="mcsh-btn mcsh-btn-accent"
                href=${DISCORD_URL}
                target="_blank"
                rel="noopener noreferrer"
              >
                <img src="/assets/images/discord-80.webp" alt="" width="18" height="18" class="mcsh-invert" />
                ${t('careers.applyViaDiscord')}
              </a>
            </footer>
          </article>
        </div>
      </section>
    </div>
  `;
}

const DOWNLOADS=[
{
name:'MCSH Plugin',
descriptionKey:'downloads.pluginDescription',
filename:'mcsh.jar',
sizeKey:'downloads.fileSize',
typeKey:'downloads.typeValue',
icon:'package',
},
];

export function DownloadsPage(){
const t=useT('common');
return html`
    <div class="mcsh-page-dark">
      <section class="mcsh-products__hero">
        <div class="mcsh-wrap mcsh-wrap--xl">
          <div class="mcsh-section__head">
            <p class="mcsh-products__kicker">${t('downloads.title')}</p>
            <h1 class="mcsh-h2" style="margin-top:1.25rem">${t('downloads.title')}</h1>
            <p>${t('downloads.subtitle')}</p>
          </div>
        </div>
      </section>

      <section class="mcsh-section mcsh-section--tight">
        <div class="mcsh-wrap mcsh-wrap--narrow">
          ${DOWNLOADS.map(
(item)=>html`
              <div class="mcsh-card mcsh-card--pad mcsh-download" key=${item.filename}>
                <span class="mcsh-feature__icon"><${Icon} name=${item.icon} size=${20} /></span>
                <div style="flex:1;min-width:0">
                  <h2 class="mcsh-h3" translate="no">${item.name}</h2>
                  <p class="mcsh-muted mcsh-sm mcsh-mt-sm">${t(item.descriptionKey)}</p>
                  <dl class="mcsh-download__facts">
                    <div><dt>${t('downloads.typeLabel')}</dt><dd>${t(item.typeKey)}</dd></div>
                    <div><dt>${t('downloads.fileLabel')}</dt><dd translate="no">${item.filename}</dd></div>
                    <div><dt>${t('downloads.sizeLabel')}</dt><dd>${t(item.sizeKey)}</dd></div>
                  </dl>
                </div>
                <a
                  class="mcsh-btn mcsh-btn-accent"
                  href=${`/assets/downloads/${item.filename}`}
                  download
                >
                  <${Icon} name="download" size=${16} />${t('downloads.downloadFile',{file:item.filename})}
                </a>
              </div>
            `,
)}

          <div class="mcsh-card mcsh-card--pad mcsh-mt-lg">
            <h2 class="mcsh-h3">${t('downloads.needAssistance')}</h2>
            <p class="mcsh-muted mcsh-sm mcsh-mt-sm">
              ${t('downloads.needAssistanceDesc')}${' '}
              <a class="mcsh-link" href="/community" onClick=${go('/community')}>
                ${t('downloads.communityForums')}</a
              >${/^[,.;:!?]/.test(t('downloads.needAssistanceSuffix'))?'':' '}${t('downloads.needAssistanceSuffix')}
            </p>
          </div>
        </div>
      </section>
    </div>
  `;
}
