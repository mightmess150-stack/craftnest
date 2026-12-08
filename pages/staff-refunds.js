/**
 * Refund requests: the queue, and each request opened for a decision.
 *
 * The queue is a table, oldest first, with the figures that say how long
 * people have waited. A row opens a drawer, which is where the decision is
 * made: the request in the customer's words, what the policy turns on
 * (window, how it was paid, flags), who the customer is to us (lifetime paid
 * and refunded, earlier requests, open disputes, accounts that look related),
 * the two ways to pay it back as `ChoiceCard`s, a note, and Approve and
 * Decline behind a confirm that names the amount and the invoice. The queue
 * opens for Tier 3 support and above, as the API's reads do; deciding is for
 * owners, admins and billing staff, and the API says which (`can_decide`).
 * It pages oldest first, searches by invoice, customer or hostname, and
 * counts each status for the same search.
 */
import { h } from '../vendor/preact.mjs';
import { useEffect, useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { staffApi } from '../staff-api.js';
import { SkeletonRows } from '../components/skeleton.js';
import { showToast } from '../components/toast.js';
import { gatewayName } from '../components/staff-invoice-actions.js';
import { INVOICES_ROLES_NOTE, can, needsRole, useInvoiceReader } from '../lib/staff-view.js';
import { loadRefundContext, useUpdatedAt } from '../lib/staff-billing-load.js';
import {
  Button,
  Callout,
  ChoiceCard,
  CustomerLink,
  DataTable,
  Drawer,
  Facts,
  Field,
  Link,
  LoadError,
  Pagination,
  Panel,
  QuickCard,
  RowSub,
  RowTitle,
  SearchField,
  Segmented,
  Stat,
  StatStrip,
  StaffGate,
  StaffPage,
  StaffWait,
  StatusPill,
  TextArea,
  Toolbar,
  ViewsMenu,
  ago,
  customerName,
  dateOnly,
  describe,
  duration,
  humanize,
  money,
  toDate,
  useLoad,
  useSavedViews,
  useStaffConfirm,
  useUrlFilters,
  when,
} from '../components/staff-ui.js';

const html = htm.bind(h);

/** A table holds more than a stack of cards did, but each row is a decision, so the page stays short. */
const PAGE = 25;

const STATUSES = [
  { value: 'pending', label: 'To decide', empty: 'Nothing to decide', emptyBody: 'Every refund request has an answer.' },
  { value: 'approved', label: 'Approved', empty: 'No approved requests', emptyBody: 'Approvals land here with how the money went back.' },
  { value: 'rejected', label: 'Declined', empty: 'No declined requests', emptyBody: 'Declines land here with the note the customer read.' },
  { value: 'failed', label: 'Failed', empty: 'No failed refunds', emptyBody: 'A gateway that refuses an approved refund puts the request here.' },
  { value: 'withdrawn', label: 'Withdrawn', empty: 'No withdrawn requests', emptyBody: 'Customers can take a request back before it is decided.' },
  { value: 'all', label: 'All', empty: 'No refund requests yet', emptyBody: 'Customers ask from their invoice page; the queue fills from there.' },
];

const FILTERS = { status: 'pending', q: '', open: '', offset: 0 };

const PRESETS = [
  { key: 'pending', label: 'To decide', icon: 'clock', query: { status: 'pending' } },
  { key: 'failed', label: 'Failed at the gateway', icon: 'alert-triangle', query: { status: 'failed' } },
  { key: 'rejected', label: 'Declined', icon: 'x', query: { status: 'rejected' } },
];

const REASONS = {
  not_delivered: 'Not delivered / not working',
  duplicate_charge: 'Duplicate or accidental charge',
  downtime: 'Extended downtime',
  not_as_described: 'Not as described',
  other: 'Other',
};

const FLAGS = {
  outside_window: 'Outside the refund window. The policy allows wallet credit at our discretion',
  no_gateway_payment: 'Paid from the wallet or marked paid by staff, so only wallet credit is possible',
  wallet_has_crypto_deposits: 'The wallet has taken crypto deposits, so credit stays in the wallet',
};

const invoiceName = (r) => r.invoice_number || `invoice #${r.invoice_id}`;

/** The customer card the link wants, from the two flat fields the API names them in. */
const customerOf = (r) => r.customer || ((r.customer_id || r.customer_email) ? { id: r.customer_id, email: r.customer_email, name: r.customer_name || '' } : null);

const reasonWord = (r) => REASONS[r.reason_code] || (r.reason_code ? humanize(r.reason_code) : 'No reason given');

/** How a decided request ended, as a callout. */
function Decision({ request }) {
  const tone = request.status === 'approved' ? 'accent' : request.status === 'failed' ? 'danger' : 'muted';
  const title = request.status === 'approved'
    ? `Approved · ${request.resolution === 'wallet_credit' ? 'wallet credit' : 'refunded to the payment method'}`
    : request.status === 'rejected' ? 'Declined'
      : request.status === 'failed' ? 'Gateway refund failed'
        : 'Withdrawn by the customer';
  return html`
    <${Callout} tone=${tone} title=${title} icon=${request.status === 'approved' ? 'check-circle' : request.status === 'failed' ? 'alert-triangle' : 'x'}>
      ${(request.decided_at || request.decided_by_email) && html`<p class="mcsh-quiet mcsh-xs">${request.decided_at ? when(request.decided_at) : ''}${request.decided_by_email ? ` · ${request.decided_by_email}` : ''}</p>`}
      ${request.decision_note && html`<blockquote class="mcsh-staff-quote">${request.decision_note}</blockquote>`}
      ${request.failure_message && html`<p class="mcsh-staff-late mcsh-sm">${request.failure_message}</p>`}
    <//>
  `;
}

/** The customer behind a request: figures, earlier requests and look-alike accounts, read when the drawer opens. */
function CustomerContext({ request, me }) {
  const context = useLoad(() => loadRefundContext(request, me), [request.id]);
  const who = customerOf(request);
  return html`
    <section class="mcsh-staff-refund__context" aria-label="About the customer">
      <h3 class="mcsh-staff-quick__heading">About ${who ? customerName(who) : 'the customer'}</h3>
      ${context.loading && !context.data
        ? html`<div aria-busy="true"><${SkeletonRows} rows=${3} height="2.5rem" panel=${false} /></div>`
        : context.data
          ? html`<${QuickCard} card=${context.data} />`
          : html`<p class="mcsh-quiet mcsh-sm">The customer's history could not be read right now.</p>`}
    </section>
  `;
}

/**
 * The drawer a row opens. A pending request is decided here by an owner, an
 * admin or a billing member; for anyone else, and once it is decided, it is
 * read only.
 */
function RefundDrawer({ request, canDecide, me, onClose, onDone, confirmDialog }) {
  const elig = request.eligibility || {};
  const gatewayOk = Boolean(elig.can_gateway_refund);
  const [resolution, setResolution] = useState(gatewayOk ? 'gateway_refund' : 'wallet_credit');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const pending = request.status === 'pending';
  const amount = money(request.amount, request.currency);
  const invoice = request.invoice_id || request.invoice_number ? invoiceName(request) : 'the invoice';
  const customer = customerOf(request);
  const who = customer ? customerName(customer) : 'the customer';
  const gateway = gatewayName(elig.gateway, 'the gateway');
  const orderHref = request.service_id ? `/staff/orders/${request.service_id}` : null;

  async function decide(kind) {
    const needsNote = note.trim().length < 5;
    let reason = note.trim();
    const ok = await confirmDialog(kind === 'approve'
      ? {
        title: resolution === 'wallet_credit' ? `Credit ${amount} to ${who}'s wallet?` : `Refund ${amount} to the payment method?`,
        body: html`
          <p>${resolution === 'wallet_credit'
            ? `${amount} from ${invoice} is added to ${who}'s wallet at once, to spend on the next invoice, and they are emailed.`
            : `${gateway} returns ${amount} from ${invoice} to the card or account that paid it; it takes a few days to show and ${who} is emailed.`}</p>
          ${request.service_hostname && html`<p class="mcsh-sm">A full refund terminates ${request.service_hostname} now.</p>`}
        `,
        confirmLabel: resolution === 'wallet_credit' ? `Credit ${amount}` : `Refund ${amount}`,
        icon: resolution === 'wallet_credit' ? 'wallet' : 'credit-card',
      }
      : {
        title: 'Decline this refund request?',
        body: html`
          <p>The ${amount} paid on ${invoice} stays with the brand. ${who} is emailed the reason${needsNote ? '.' : ' you wrote:'}</p>
          ${!needsNote && html`<blockquote class="mcsh-staff-quote">${note.trim()}</blockquote>`}
        `,
        confirmLabel: 'Decline request',
        danger: true,
        icon: 'x',
        reason: needsNote ? { label: 'Reason for the customer', placeholder: 'Outside the refund window and the server ran all month.', hint: 'The customer reads this in the email. Write at least a sentence.', max: 1000 } : undefined,
      });
    if (!ok) return;
    if (kind === 'reject') {
      reason = typeof ok === 'string' ? ok.trim() : reason;
      if (reason.length < 5) {
        setError('Write the customer a sentence explaining the decision.');
        return;
      }
    }
    setBusy(kind);
    setError('');
    try {
      if (kind === 'approve') {
        const result = await staffApi.post(`staff/refund-requests/${request.id}/approve`, { resolution, note: note.trim() || undefined });
        if (result?.status === 'failed') showToast(`Could not refund ${invoice} · ${gateway} declined it${result.error ? `: ${result.error}` : ''}`, 'error');
        else {
          // What went back, the invoice's state after it and the server it ended are the API's answer, not the request's.
          const sent = result?.refunded != null ? money(result.refunded, result.currency || request.currency) : amount;
          const after = [
            result?.invoice_status && result.invoice_status !== 'refunded' && `${invoice} stays ${humanize(result.invoice_status).toLowerCase()}`,
            result?.service_ended && `${request.service_hostname || 'its server'} ended`,
          ].filter(Boolean).map((part) => ` · ${part}`).join('');
          showToast(`${sent} from ${invoice} ${resolution === 'wallet_credit' ? `credited to ${who}'s wallet` : `refunded to ${who}'s payment method`}${after}`);
        }
      } else {
        await staffApi.post(`staff/refund-requests/${request.id}/reject`, { note: reason });
        showToast(`Refund of ${amount} on ${invoice} declined · ${who} emailed`);
      }
      onDone();
    } catch (err) {
      showToast(`Could not ${kind === 'approve' ? 'approve' : 'decline'} the refund on ${invoice} · ${describe(err)}`, 'error');
    } finally {
      setBusy('');
    }
  }

  const deciding = pending && canDecide;
  const footer = deciding
    ? html`
      <${Button} variant="ghost" icon="x" loading=${busy === 'reject'} disabled=${Boolean(busy)} onClick=${() => decide('reject')}>Decline…<//>
      <${Button} variant="accent" icon="check" loading=${busy === 'approve'} disabled=${Boolean(busy)} onClick=${() => decide('approve')}>${resolution === 'wallet_credit' ? `Credit ${amount}…` : `Refund ${amount}…`}<//>
    `
    : html`
      ${pending && html`<${Button} variant="accent" icon="check" disabled=${true} disabledReason=${needsRole('billing')}>Approve…<//>`}
      <${Button} variant="outline" onClick=${onClose}>Close<//>
    `;

  return html`
    <${Drawer} title=${`${amount} on ${invoice}`} subtitle=${request.created_at ? `Requested ${ago(request.created_at)}` : 'Request date not recorded'} icon="coins" size="lg" busy=${Boolean(busy)} footer=${footer} onClose=${onClose}>
      <div class="mcsh-stack">
        <div class="mcsh-staff-refund__lead">
          <${StatusPill} status=${request.status} />
          <${CustomerLink} customer=${customer} />
        </div>

        <${Callout} tone="muted" icon="message-circle" title=${reasonWord(request)}>
          ${request.reason_text ? html`<blockquote class="mcsh-staff-quote">${request.reason_text}</blockquote>` : html`<span class="mcsh-quiet">The customer wrote nothing more.</span>`}
        <//>

        <${Facts} cols=${2} items=${[
          { label: 'Invoice', value: request.invoice_id ? html`<${Link} href=${`/staff/invoices/${request.invoice_id}`} class="mcsh-staff-link">${invoiceName(request)}<//>` : null },
          { label: 'Requested', value: when(request.created_at) },
          { label: 'Window', value: html`${elig.window === 'new_subscription' ? 'New subscription · 24h' : 'Renewal · 48h'}<br /><span class=${elig.in_window ? 'mcsh-staff-ok' : 'mcsh-staff-late'}>${elig.hours_since_payment != null ? `${elig.hours_since_payment}h after payment` : '—'} · ${elig.in_window ? 'inside' : 'outside'}</span>`, help: 'The policy refunds to the payment method inside the window: 24 hours after a first payment, 48 after a renewal. Outside it, wallet credit at our discretion.' },
          { label: 'Paid via', value: html`${elig.gateway ? gatewayName(elig.gateway) : elig.paid_with_credit ? 'Wallet / manual' : '—'}<br /><span class=${gatewayOk ? 'mcsh-staff-ok' : 'mcsh-quiet'}>${gatewayOk ? 'refundable to the method' : 'wallet credit only'}</span>` },
          request.service_hostname || orderHref
            ? { label: 'Service', value: html`${orderHref ? html`<${Link} href=${orderHref} class="mcsh-staff-link" title=${`Open order #${request.service_id}`}>${request.service_hostname || `Order #${request.service_id}`}<//>` : request.service_hostname}<br /><${StatusPill} status=${request.service_status} size="sm" />` }
            : null,
        ]} />

        ${(elig.flags || []).map((f) => html`<${Callout} key=${f} tone="warn" compact>${FLAGS[f] || humanize(f)}<//>`)}

        ${!pending && html`<${Decision} request=${request} />`}

        <${CustomerContext} request=${request} me=${me} />

        ${deciding && html`
          <div class="mcsh-staff-decide">
            <div class="mcsh-staff-choices" role="radiogroup" aria-label="How to refund">
              <${ChoiceCard}
                on=${resolution === 'gateway_refund'}
                disabled=${!gatewayOk || Boolean(busy)}
                icon="credit-card"
                title="Refund to the payment method"
                body=${gatewayOk ? `Back through ${gateway}, which took the payment` : 'Not available for this payment'}
                onPick=${() => setResolution('gateway_refund')}
              />
              <${ChoiceCard}
                on=${resolution === 'wallet_credit'}
                disabled=${Boolean(busy)}
                icon="wallet"
                title="Credit the wallet"
                body="Spendable on the next invoice at once"
                onPick=${() => setResolution('wallet_credit')}
              />
            </div>
            <${Field} label="Note to the customer" id=${`refund-note-${request.id}`} error=${error} hint="Optional when approving. To decline, write the reason here or in the next step; the customer reads it in the email.">
              <${TextArea} rows=${3} maxlength="1000" placeholder="Refunded in full; sorry the server never came up." value=${note} onChange=${(v) => { setNote(v); setError(''); }} disabled=${Boolean(busy)} />
            <//>
          </div>
        `}
        ${pending && !canDecide && html`<${Callout} tone="muted" compact>Owners, admins and billing staff decide refunds. You can read the queue.<//>`}
      </div>
    <//>
  `;
}

const SUBTITLE = 'What customers have asked to be refunded, and what was decided';

/** The oldest request still to decide, as the wait it has had so far. */
const waited = (request) => {
  const at = toDate(request?.created_at)?.getTime();
  return at == null ? null : Math.max(0, Math.round((Date.now() - at) / 1000));
};

export function StaffRefundsPage() {
  const { filters, update, reset } = useUrlFilters(FILTERS);
  const status = STATUSES.some((s) => s.value === filters.status) ? filters.status : 'pending';
  const { q, offset, open: openId } = filters;
  const { me, reads, waiting } = useInvoiceReader();
  const { confirm: confirmDialog, modal: confirmModal } = useStaffConfirm();
  const { data, error, loading, reload } = useLoad(() => {
    if (!reads) return Promise.resolve(null);
    const params = new URLSearchParams({ limit: String(PAGE), offset: String(offset), with_total: 'true' });
    if (q) params.set('q', q);
    return staffApi.get(`staff/refund-requests?status=${encodeURIComponent(status)}&${params}`);
  }, [status, q, offset, reads]);
  // The figures above the table are the whole queue, whatever the search: the oldest request still to decide, and each status counted.
  const head = useLoad(() => {
    if (!reads) return Promise.resolve(null);
    return staffApi.get('staff/refund-requests?status=pending&limit=1&with_total=true');
  }, [reads]);
  const rows = data?.items || [];
  const listed = rows.find((r) => String(r.id) === String(openId));
  // A link to a request that is not on this page (another status, another page) reads that one request.
  const single = useLoad(() => {
    if (!reads) return Promise.resolve(null);
    if (!openId || listed || !data) return Promise.resolve(null);
    return staffApi.get(`staff/refund-requests/${encodeURIComponent(openId)}`);
  }, [openId, reads, Boolean(listed), Boolean(data)]);
  const updatedAt = useUpdatedAt(data);
  // The Views menu reads the same cache entry and fills in when it lands; the page does not wait for it.
  useSavedViews('refunds');
  // Deciding the last request on a later page empties it; the requests left are on the pages before.
  useEffect(() => {
    if (data && !(data.items || []).length && offset > 0 && data.total > 0) update({ offset: Math.floor((data.total - 1) / PAGE) * PAGE });
  }, [data]);

  if (me && !reads) {
    return html`
      <${StaffPage} icon="coins" title="Refunds" subtitle=${SUBTITLE}>
        <${Callout} tone="info" icon="lock" compact>${INVOICES_ROLES_NOTE}<//>
      <//>
    `;
  }

  const counts = data?.counts || {};
  const total = data?.total ?? (data ? rows.length : undefined);
  const bucket = STATUSES.find((s) => s.value === status) || STATUSES[0];
  // The queue opens on what needs deciding; any other bucket, or a search, is a filter on it.
  const narrowed = Boolean(q) || (status !== 'pending' && status !== 'all');
  // An older API answers no `can_decide` with the queue; the role says it then.
  const canDecide = data?.can_decide ?? can(me, 'billing');
  const everyCount = head.data?.counts || {};
  const oldest = waited(head.data?.items?.[0]);
  const toDecide = head.data ? (head.data.pending ?? everyCount.pending ?? 0) : undefined;
  const request = listed || (single.data && String(single.data.id) === String(openId) ? single.data : null);
  const close = () => update({ open: '', offset });
  const done = () => { close(); reload(); head.reload(); };
  const reloadAll = () => { reload(); head.reload(); };

  return html`
    <${StaffPage} icon="coins" title="Refunds" subtitle=${SUBTITLE} onRefresh=${reloadAll} updatedAt=${updatedAt} refreshing=${loading && Boolean(data)}>
      ${(error || head.error) && html`<${LoadError} message=${error || head.error} onRetry=${reloadAll} />`}
      <${StaffGate} ready=${!loading && !waiting} wait=${html`<${StaffWait} tiles=${5} rows=${4} />`}>
      <${StatStrip} cols=${5}>
        <${Stat} icon="coins" tone="warn" quiet=${toDecide === 0} label="To decide" value=${toDecide} sub=${toDecide === 0 ? 'The queue is clear' : 'Waiting for an answer'} loading=${head.loading && !head.data}
          href="/staff/refunds" active=${status === 'pending' && !q} />
        <${Stat} icon="clock" tone="warn" quiet=${!oldest} label="Oldest wait" value=${oldest != null ? duration(oldest) : (head.data ? '—' : undefined)} sub=${head.data?.items?.[0]?.created_at ? `Since ${dateOnly(head.data.items[0].created_at)}` : 'Nothing is waiting'} loading=${head.loading && !head.data}
          href=${oldest != null ? `/staff/refunds?open=${head.data.items[0].id}` : undefined} />
        <${Stat} icon="alert-triangle" tone="danger" quiet=${!everyCount.failed} label="Failed" value=${everyCount.failed ?? (head.data ? 0 : undefined)} sub="The gateway refused it" loading=${head.loading && !head.data}
          href="/staff/refunds?status=failed" active=${status === 'failed'} />
        <${Stat} icon="check-circle" tone="accent" label="Approved" value=${everyCount.approved ?? (head.data ? 0 : undefined)} sub="All time" loading=${head.loading && !head.data}
          href="/staff/refunds?status=approved" active=${status === 'approved'} />
        <${Stat} icon="x-circle" tone="muted" label="Declined" value=${everyCount.rejected ?? (head.data ? 0 : undefined)} sub="All time" loading=${head.loading && !head.data}
          href="/staff/refunds?status=rejected" active=${status === 'rejected'} />
      <//>

      <${Panel} flush=${true}>
        <${Toolbar}
          active=${[q && { key: 'q', label: `“${q}”`, onRemove: () => update({ q: '' }) }]}
          onReset=${narrowed ? reset : undefined}
          count=${(loading || waiting) && !data ? undefined : total}
          countLabel=${total === 1 ? 'request' : 'requests'}
        >
          <${SearchField} value=${q} onChange=${(text) => update({ q: text })} debounce=${300} shortcut size="sm" placeholder="Invoice number, customer or hostname" ariaLabel="Search refund requests" />
          <${Segmented}
            ariaLabel="Refund status"
            value=${status}
            onChange=${(next) => update({ status: next })}
            options=${STATUSES.map((s) => ({ value: s.value, label: s.label, count: counts[s.value] ?? (s.value === 'pending' ? data?.pending : undefined) }))}
          />
          <div class="mcsh-staff-toolbar__picks">
            <${ViewsMenu} entity="refunds" filters=${filters} defaults=${FILTERS} presets=${PRESETS} onApply=${(patch) => update(patch)} />
          </div>
        <//>
        <${DataTable}
          loading=${loading || waiting}
          rows=${rows}
          keyboard=${true}
          stack=${true}
          onRow=${(r) => update({ open: r.id, offset })}
          emptyIcon=${status === 'pending' && !q ? 'check-circle' : 'coins'}
          emptyTitle=${narrowed ? 'No refund requests match these filters' : bucket.empty}
          emptyBody=${narrowed ? (q ? 'Clear the search or pick another status to widen the view.' : `${bucket.empty}. ${bucket.emptyBody}`) : bucket.emptyBody}
          emptyAction=${narrowed && html`<${Button} size="sm" variant="outline" onClick=${reset}>Clear filters<//>`}
          footer=${data && (data.total > PAGE || offset > 0) ? html`<${Pagination} offset=${offset} limit=${PAGE} total=${data.total} count=${rows.length} onPageChange=${(next) => update({ offset: next })} />` : undefined}
          columns=${[
            { key: 'request', label: 'Request', fill: true, render: (r) => html`
              <${RowTitle}>${money(r.amount, r.currency)} on ${invoiceName(r)}<//>
              <${RowSub} title=${[reasonWord(r), r.service_hostname].filter(Boolean).join(' · ')}>${[reasonWord(r), r.service_hostname].filter(Boolean).join(' · ')}<//>
            ` },
            { key: 'customer', label: 'Customer', shrink: true, render: (r) => html`<${CustomerLink} customer=${customerOf(r)} compact=${true} />` },
            { key: 'status', label: 'Status', shrink: true, render: (r) => html`<${StatusPill} status=${r.status} />` },
            { key: 'window', label: 'Window', hideBelow: 'lg', shrink: true, render: (r) => {
              const e = r.eligibility || {};
              return e.in_window == null ? html`<span class="mcsh-quiet">—</span>` : html`<span class=${e.in_window ? '' : 'mcsh-staff-late'} title=${e.hours_since_payment != null ? `${e.hours_since_payment}h after payment` : undefined}>${e.in_window ? 'Inside' : 'Outside'}</span>`;
            } },
            { key: 'created_at', label: 'Asked', align: 'right', shrink: true, render: (r) => html`<span title=${when(r.created_at)}>${ago(r.created_at)}</span>` },
          ]}
        />
      <//>
      <//>
      ${request && html`<${RefundDrawer} key=${request.id} request=${request} canDecide=${Boolean(canDecide)} me=${me} onClose=${close} onDone=${done} confirmDialog=${confirmDialog} />`}
      ${openId && !request && !single.loading && single.error && html`<${LoadError} message=${`Could not open request #${openId} · ${single.error}`} onRetry=${single.reload} />`}
      ${confirmModal}
    <//>
  `;
}
