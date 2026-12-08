/**
 * Forwarders for the link shapes the platform's email builds.
 *
 * `app/services/org_portal_urls.py` composes customer links from a brand's
 * `custom_domain` using one fixed set of paths, `/billing/invoices/{id}` and
 * `/services/{id}` among them. MCServerHost's URLs are its own, so those land
 * nowhere. Rather than change the shared builder for one brand, these two
 * routes accept the platform's shape and redirect to the local one.
 *
 * Neither appears in navigation. They exist so an invoice link in somebody's
 * inbox opens the invoice.
 */
import { h } from '../vendor/preact.mjs';
import { useEffect, useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { useT } from '../lib/i18n.js';
import { api } from '../api.js';
import { navigate } from '../router.js';
import { PageSkeleton } from '../components/skeleton.js';
import { ServerMissing } from '../components/server-missing.js';
import { ServiceStateCard } from '../components/service-state-card.js';
import { isMissingServerError, serverUuidOf } from '../lib/server-ref.js';
import { serviceState } from '../lib/service-state.js';
import { upgradeSuffix } from '../lib/upgrade-intent.js';

const html = htm.bind(h);
const t = useT('errors');

function Forwarding({ failed }) {
  if (failed) {
    return html`
      <div class="mcsh-page">
        <div class="mcsh-wrap mcsh-wrap--narrow mcsh-center" style="padding:5rem 1rem">
          <h1 class="mcsh-h3">${t('compat.weCouldNotFindThat')}</h1>
          <p class="mcsh-muted mcsh-mt-sm">
            ${t('compat.linkMayHaveExpired')}
          </p>
          <div class="mcsh-mt-lg"><a class="mcsh-btn mcsh-btn-accent" href="/account">${t('compat.goToYourAccount')}</a></div>
        </div>
      </div>
    `;
  }
  return html`
    <div class="mcsh-page" aria-busy="true">
      <p class="mcsh-sr-only">${t('compat.takingYouThere')}</p>
      <${PageSkeleton} shape="detail" />
    </div>
  `;
}

/** `/billing/invoices/:invoiceId` → `/account/invoices/:invoiceId`. */
export function InvoiceLink({ invoiceId }) {
  useEffect(() => {
    const qs = window.location.search || '';
    navigate(`/account/invoices/${invoiceId}${qs}`, { replace: true });
  }, [invoiceId]);
  return html`<${Forwarding} />`;
}

/**
 * `/services/:id` → `/servers/:uuid`.
 *
 * The platform names a service by its billing id; the panel is keyed by the
 * container's UUID, so this has to resolve one to the other before it can
 * forward.
 */
export function ServiceLink({ id, tab }) {
  const [failed, setFailed] = useState(false);
  const [missing, setMissing] = useState(false);
  const [service, setService] = useState(null);

  useEffect(() => {
    let alive = true;
    api
      .get(`portal/services/${id}`)
      .then((row) => {
        if (!alive) return;
        const uuid = serverUuidOf(row);
        const state = serviceState(row);
        // No panel is not the same as no server. A service awaiting payment,
        // still provisioning, suspended or already ended is real, is theirs,
        // and has something worth saying, so it gets its status rather than
        // "does not exist or you do not have permission to view it".
        if (!uuid || !state.canOpenPanel) {
          setService(row);
          return;
        }
        // `billing` is where the brand emails send a customer to change plan; here
        // the plan card on the server's dashboard is that place.
        const suffix = tab === 'billing'
          ? upgradeSuffix()
          : tab ? `?tab=${encodeURIComponent(tab)}` : '';
        navigate(`/servers/${uuid}${suffix}`, { replace: true });
      })
      .catch((err) => {
        if (!alive) return;
        // Only a real 404 or 403 means what the missing page says.
        if (isMissingServerError(err)) setMissing(true);
        else setFailed(true);
      });
    return () => {
      alive = false;
    };
  }, [id, tab]);

  if (service) return html`<${ServiceStateCard} service=${service} />`;

  if (missing) return html`<${ServerMissing} />`;
  return html`<${Forwarding} failed=${failed} />`;
}
