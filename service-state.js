/**
 * What state a service is in, and what the customer can do about it.
 *
 * The list, the navbar and `/services/:id` all used to answer this separately
 * and disagree. A service awaiting payment appeared on `/servers` as "Address
 * not set / pending", and clicking it opened "Server Not Found", which said the
 * server did not exist or was not theirs. Both were untrue: it exists, it is
 * theirs, and it is waiting for an invoice nobody told them about.
 *
 * So there is one reading of a service here, and the three surfaces render it.
 * Every branch has to end with something the customer can act on, because a
 * state with no path forward is the bug this module exists to fix.
 */
import { isStandaloneService } from './priority-support.js';
import { isServerAddonService } from './server-addons.js';

/**
 * The English copy, in one table.
 *
 * It is both the fallback and the source the locale file is generated from,
 * so the sentence a customer reads when a translation is missing cannot drift
 * from the one the translators were given. `{{name}}` is interpolated by the
 * i18n layer, in the resolved string and in the fallback alike.
 */
export const SERVICE_STATE_COPY = {
  payInvoiceNumbered: 'Pay invoice #{{invoiceId}}',
  payInvoice: 'View invoices',
  contactSupport: 'Contact support',
  viewSubscription: 'View subscription',
  factPlan: 'Plan',
  factPrice: 'Price',
  factInvoice: 'Invoice',
  orderAnother: 'Order a new server',
  thisServer: 'Your server',
  backToServers: 'Back to your servers',

  terminatedLabel: 'Terminated',
  terminatedHeadline: 'This server has been terminated',
  terminatedDetail:
    'It is no longer running and its files have been removed. Ordering again '
    + 'sets up a new server. It does not restore this one.',

  deletingLabel: 'Deleting…',
  deletingHeadline: 'This server is being deleted',
  deletingDetail:
    'You can no longer open or start it, and we are removing its files. '
    + 'That usually takes a few minutes. Then it disappears from your server list.',

  endingOnLabel: 'Ends {{date}}',
  endingHeadline: 'Scheduled to end on {{date}}',
  endingDetail:
    'It keeps running until then, and nothing else needs doing. Back up anything '
    + 'you want to keep before that date, because files are removed when it ends. '
    + 'Support can cancel the cancellation if you change your mind.',

  suspendedLabel: 'Suspended',
  suspendedPaymentHeadline: 'Suspended: payment overdue',
  // What happens to an unpaid server is section 10 of the Terms of Service
  // (data/legal.js), not chosen here: it moves to the free plan with its world.
  // tests/test_service_states.py holds the two together.
  suspendedPaymentDetail:
    'Your files are still here. Paying the open invoice brings the server back, '
    + 'usually within a few minutes. If it stays unpaid, the server moves to the '
    + 'free plan and keeps its world. We email you the date first.',
  suspendedHeadline: 'This server is suspended',
  suspendedReason: 'Reason given: {{reason}}',
  suspendedDetail:
    'It is not running and cannot be started from here. Support can tell you why '
    + 'and what is needed to lift it.',

  failedLabel: 'Setup failed',
  failedHeadline: 'Setup did not finish',
  failedDetail:
    'Something went wrong while building this server. You have not lost the order. '
    + 'Support can try again or build it on a different machine.',
  failedSetupHeadline: 'We could not set up this server',
  failedSetupDetail:
    'Something went wrong on our side, and you have not lost the order. '
    + 'Our team has been told. You can contact support about it.',

  awaitingPaymentLabel: 'Awaiting payment',
  awaitingPaymentHeadline: 'Waiting for payment',
  awaitingPaymentDetailNumbered:
    'Setup starts as soon as invoice #{{invoiceId}} is paid. Nothing is running '
    + 'yet, so there is no address to connect to.',
  awaitingPaymentDetail:
    'Setup starts as soon as the invoice for this order is paid. Nothing is '
    + 'running yet, so there is no address to connect to.',

  queuedLabel: 'Queued',
  queuedHeadline: 'Queued to be set up',
  queuedDetail:
    'We have your payment, and your server is in the build queue. Building usually '
    + 'starts within a few minutes, and this page updates by itself.',

  provisioningLabel: 'Setting up',
  provisioningHeadline: 'Building your server',
  provisioningDetail:
    'Files are being installed. This usually takes a few minutes, and the address '
    + 'appears here as soon as it is ready.',

  finishingLabel: 'Finishing setup',
  finishingHeadline: 'Almost ready',
  finishingDetail:
    'This service is active but its control panel is not up yet. It normally '
    + 'appears within a minute or two; tell support if it does not.',
  finishingLateLabel: 'Still setting up',
  finishingLateHeadline: 'Taking longer than usual',
  finishingLateDetail: 'We are still setting up your server, and you do not need to do anything.',

  activeLabel: 'Active',
  activeHeadline: 'This server is active',
};

/** `{{name}}` substitution for the no-translator path. */
function interpolate(text, vars) {
  if (!vars) return text;
  return String(text).replace(/\{\{\s*([A-Za-z0-9_]+)\s*\}\}/g, (whole, key) => (
    Object.prototype.hasOwnProperty.call(vars, key) ? String(vars[key]) : whole
  ));
}

const GONE = new Set(['terminated', 'cancelled', 'canceled']);

/**
 * Over, as opposed to on its way out.
 *
 * `pending_termination` is not in here on purpose: that server still exists
 * until the terminate job has removed it, so it stays on the list, shown as
 * being deleted, rather than vanishing before it has gone.
 */
export function isEndedService(service) {
  return GONE.has(lower(service?.status));
}

/**
 * The status a service takes once its termination is decided and the
 * terminate job is queued: an immediate cancel, a refund, or the end-of-term
 * sweeper reaching its date. It is not "scheduled to end" (that service stays
 * `active` with the date in `config`). The API refuses every way into the
 * server from here (`409 server_deleting`), so nothing may offer one.
 */
export const DELETING_STATUS = 'pending_termination';

export function isBeingDeleted(service) {
  return lower(service?.status) === DELETING_STATUS;
}

/**
 * Products that are services but not servers. A floating IP, a mailbox plan
 * or an SMTP relay is billed like a server and comes back from the same
 * endpoint, but it has no console, no power buttons and no join address, and
 * listing it between the servers (as "31.77.216.66 · Almost ready") is what
 * made a customer read their new address as a broken server. Rows with no
 * module name at all are kept: those are older container rows, not products.
 */
const NON_SERVER_MODULES = new Set(['ip', 'mail', 'smtp_relay', 'dns', 'domain', 'storage', 'ssl', 'shield', 'addon']);

export function serviceModule(service) {
  return lower(
    service?.module_name
    || service?.product?.metadata?.module_name
    || service?.product?.metadata_?.module_name
    || '',
  );
}

/**
 * A product sold on its own, such as Priority Support, has no module name and
 * no server behind it, so the module list cannot recognise it. Its product
 * says what it is.
 * A server add-on (extra CPU, automatic backups, Server Management) is a
 * service of the `addon` module that belongs to a server; it is never one.
 */
export function isServerService(service) {
  return !NON_SERVER_MODULES.has(serviceModule(service)) && !isStandaloneService(service) && !isServerAddonService(service);
}

function lower(value) {
  return String(value || '').toLowerCase();
}

export function serviceUuid(service) {
  return (
    service?.server_uuid
    || service?.config?.server_uuid
    || service?.resource?.uuid
    || service?.uuid
    || null
  );
}

/** The customer's row for the server a panel URL names, if it is listed. */
export function serviceForServer(items, uuid) {
  if (!uuid) return null;
  return (items || []).find((row) => String(serviceUuid(row) || '') === String(uuid)) || null;
}

/**
 * A server the customer hosts elsewhere, proxied through a join address here.
 *
 * It has no container and so no uuid, which is what every other reading of
 * "active but nothing to open" keys on; its panel is the external-server page.
 */
export function isExternalServer(service) {
  return (
    lower(service?.module_name) === 'external_server'
    || lower(service?.resource?.type) === 'external_server'
    || lower(service?.product?.metadata?.product_kind) === 'external_server'
  );
}

/** The date a scheduled cancellation takes effect, if one is scheduled. */
export function terminationDate(service) {
  const raw = service?.termination_date
    || (service?.config && service.config.termination_date)
    || null;
  if (!raw) return null;
  const when = new Date(raw);
  return Number.isNaN(when.getTime()) ? null : when;
}

function formatDate(date) {
  try {
    return date.toLocaleDateString(undefined, {
      year: 'numeric', month: 'long', day: 'numeric',
    });
  } catch {
    return date.toISOString().slice(0, 10);
  }
}

/**
 * Whether a suspension is about money.
 *
 * The customer can settle an overdue invoice alone: paying it brings the server
 * back. Anything else needs a person. Telling the two apart is what lets the
 * page say something more useful than "contact support".
 */
function suspendedForPayment(service) {
  if (service?.awaiting_payment || service?.open_invoice_id) return true;
  const reason = lower(service?.suspension_reason);
  return /overdue|unpaid|non[- ]?payment|payment|invoice|billing/.test(reason);
}

/**
 * How long after an order "Almost ready" is still true. Past it the page says
 * that setup is taking longer than usual.
 */
export const SETUP_USUAL_MS = 5 * 60 * 1000;

/**
 * What the API says about an order whose server does not exist yet:
 * `provision: { state: 'pending' | 'retrying' | 'failed', since }`, where
 * `since` is when the order was placed. `failed` means we have stopped trying
 * and our team has been told. A row with no block reads as no news, so it
 * keeps "Almost ready".
 */
function provisionProgress(service, now) {
  const block = service?.provision;
  if (!block || typeof block !== 'object') return { failed: false, late: false };
  const since = Date.parse(block.since);
  return {
    failed: lower(block.state) === 'failed',
    late: Number.isFinite(since) && Number(now) - since > SETUP_USUAL_MS,
  };
}

/**
 * One state, resolved from the billing row rather than the container: a
 * service that has not been paid for has no container to ask.
 *
 * `t` is optional so this can be reasoned about in tests without a locale.
 * `now` is the current time in milliseconds. It is an argument so the same
 * row and the same time always give the same state.
 */
export function serviceState(service, t, now = Date.now()) {
  // Namespaced explicitly: the list binds `account` and the navbar binds
  // `navigation`, and this has to read the same in both.
  const say = (key, vars) => {
    const fallback = SERVICE_STATE_COPY[key];
    if (typeof t !== 'function') return interpolate(fallback, vars);
    return t(`account:serviceState.${key}`, { defaultValue: fallback, ...(vars || {}) });
  };

  const status = lower(service?.status);
  const uuid = serviceUuid(service);
  const invoiceId = service?.open_invoice_id;
  const pay = {
    key: 'pay',
    kind: 'primary',
    href: invoiceId ? `/account/invoices/${invoiceId}` : '/account/invoices',
    label: invoiceId ? say('payInvoiceNumbered', { invoiceId }) : say('payInvoice'),
  };
  const support = {
    key: 'support', kind: 'ghost', href: '/support', label: say('contactSupport'),
  };
  /**
   * The subscription behind this service, which is where its plan, its
   * invoices and its cancellation live.
   *
   * This is the second action nearly everywhere. "Contact support" is not a
   * next step for somebody whose invoice is unpaid; it is what you offer when
   * there is nothing they can do themselves. Support stays on the states where
   * it is the remedy.
   */
  const subscription = service?.id != null && String(service.id) !== ''
    ? {
      key: 'subscription',
      kind: 'ghost',
      href: `/account/subscriptions/${service.id}`,
      label: say('viewSubscription'),
    }
    : support;
  const order = {
    key: 'order', kind: 'primary', href: '/products', label: say('orderAnother'),
  };

  if (GONE.has(status)) {
    return {
      key: 'terminated',
      tone: 'muted',
      label: say('terminatedLabel'),
      headline: say('terminatedHeadline'),
      detail: say('terminatedDetail'),
      actions: [order, subscription],
      canOpenPanel: false,
      showsAddress: false,
    };
  }

  if (status === DELETING_STATUS) {
    return {
      key: 'deleting',
      tone: 'muted',
      label: say('deletingLabel'),
      headline: say('deletingHeadline'),
      detail: say('deletingDetail'),
      actions: [subscription, support],
      canOpenPanel: false,
      showsAddress: false,
    };
  }

  if (status === 'suspended') {
    // An overdue invoice is self-service; anything else needs a human. Telling
    // the two apart is the difference between a useful sentence and a shrug.
    if (suspendedForPayment(service)) {
      return {
        key: 'suspended_payment',
        tone: 'danger',
        label: say('suspendedLabel'),
        headline: say('suspendedPaymentHeadline'),
        detail: say('suspendedPaymentDetail'),
        actions: [pay, subscription],
        canOpenPanel: false,
        showsAddress: true,
      };
    }
    return {
      key: 'suspended_other',
      tone: 'danger',
      label: say('suspendedLabel'),
      headline: say('suspendedHeadline'),
      detail: service?.suspension_reason
        ? say('suspendedReason', { reason: service.suspension_reason })
        : say('suspendedDetail'),
      actions: [support, subscription],
      canOpenPanel: false,
      showsAddress: true,
    };
  }

  if (status === 'failed') {
    return {
      key: 'failed',
      tone: 'danger',
      label: say('failedLabel'),
      headline: say('failedHeadline'),
      detail: say('failedDetail'),
      actions: [support, subscription],
      canOpenPanel: false,
      showsAddress: false,
    };
  }

  if (status === 'pending') {
    if (service?.awaiting_payment || invoiceId) {
      return {
        key: 'awaiting_payment',
        tone: 'warn',
        label: say('awaitingPaymentLabel'),
        headline: say('awaitingPaymentHeadline'),
        detail: invoiceId
          ? say('awaitingPaymentDetailNumbered', { invoiceId })
          : say('awaitingPaymentDetail'),
        actions: [pay, subscription],
        canOpenPanel: false,
        showsAddress: false,
      };
    }
    return {
      key: 'queued',
      tone: 'busy',
      label: say('queuedLabel'),
      headline: say('queuedHeadline'),
      detail: say('queuedDetail'),
      actions: [subscription, support],
      canOpenPanel: false,
      showsAddress: false,
    };
  }

  if (['provisioning', 'installing', 'installed'].includes(status)) {
    return {
      key: 'provisioning',
      tone: 'busy',
      label: say('provisioningLabel'),
      headline: say('provisioningHeadline'),
      detail: say('provisioningDetail'),
      actions: [subscription, support],
      canOpenPanel: !!uuid,
      showsAddress: false,
    };
  }

  // A cancellation for the end of the term leaves the service active with the
  // date in `config`, as the platform's own renewal check reads it: it runs,
  // and it is theirs, until then.
  const ends = status === 'active' ? terminationDate(service) : null;
  if (ends) {
    const date = formatDate(ends);
    return {
      key: 'ending',
      tone: 'warn',
      label: say('endingOnLabel', { date }),
      headline: say('endingHeadline', { date }),
      detail: say('endingDetail'),
      actions: [subscription, support],
      canOpenPanel: !!uuid,
      showsAddress: true,
    };
  }

  // Active. The container has a power state of its own and that is the panel's
  // business; the only thing worth saying here is when an active service has
  // nothing to open, which means setup finished without leaving a container.
  // An external server never has one, and its panel is its own page.
  if (!uuid && !isExternalServer(service)) {
    const progress = provisionProgress(service, now);
    if (progress.failed) {
      return {
        key: 'failed',
        tone: 'danger',
        label: say('failedLabel'),
        headline: say('failedSetupHeadline'),
        detail: say('failedSetupDetail'),
        actions: [support, subscription],
        canOpenPanel: false,
        showsAddress: false,
      };
    }
    // "Almost ready" is true for the first few minutes. After that it is not,
    // and the page says so without naming a time it cannot keep.
    return {
      key: 'active_no_panel',
      tone: 'busy',
      label: say(progress.late ? 'finishingLateLabel' : 'finishingLabel'),
      headline: say(progress.late ? 'finishingLateHeadline' : 'finishingHeadline'),
      detail: say(progress.late ? 'finishingLateDetail' : 'finishingDetail'),
      actions: [support, subscription],
      canOpenPanel: false,
      showsAddress: false,
    };
  }

  return {
    key: 'active',
    tone: 'ok',
    label: say('activeLabel'),
    headline: say('activeHeadline'),
    detail: '',
    actions: [],
    canOpenPanel: true,
    showsAddress: true,
  };
}

/** Whether the panel can be opened, so a link never points at a dead end. */
/**
 * What to call a service. `resource.label` is the live server name from the
 * panel, so a rename shows up here at once; `hostname` is the name typed at
 * order time and only changes when the backend copies the rename across.
 */
export function serviceName(service) {
  return (
    service?.resource?.label
    || service?.name
    || service?.hostname
    || service?.product_name
    || ''
  );
}

export function canOpenPanel(service) {
  return serviceState(service).canOpenPanel;
}

/**
 * The line under a server's name: its address, or why it has not got one.
 *
 * Shared so the list and the navbar cannot answer differently. "Address not
 * set" is kept for one case only: a running server that has no hostname yet,
 * because there it is the whole truth. Everywhere else it was standing in for
 * a reason the customer needed.
 */
export function addressLine(service, address, t, now = Date.now()) {
  const state = serviceState(service, t, now);
  if (address && state.showsAddress) return { text: address, note: false };
  if (state.key === 'active') {
    return {
      text: typeof t === 'function'
        ? t('account:servers.addressNotSet', { defaultValue: 'Address not set' })
        : 'Address not set',
      note: false,
    };
  }
  return { text: state.headline, note: true };
}

/**
 * Where a row should link.
 *
 * Anything without a panel goes to its status page rather than to a container
 * URL that cannot resolve and answers "does not exist or you do not have
 * permission to view it".
 */
export function serviceHref(service) {
  const uuid = serviceUuid(service);
  if (isExternalServer(service) && service?.id != null && String(service.id) !== '') {
    return `/external-servers/${service.id}`;
  }
  if (serviceState(service).canOpenPanel && uuid) return `/servers/${uuid}`;
  if (service?.id != null && String(service.id) !== '') return `/services/${service.id}`;
  return '/servers';
}

/**
 * Its own classes rather than the power-state ones. Those are the container's
 * colours and already mean something else: `is-suspended` is grey there and
 * `is-stopped` is red. That is the wrong way round for a billing state, where
 * suspended is the problem and terminated only means it is over.
 */
const TONE_CLASS = {
  ok: 'is-running',
  busy: 'is-busy',
  warn: 'is-pending',
  danger: 'is-danger',
  muted: 'is-gone',
};

export function toneClass(tone) {
  return TONE_CLASS[tone] || 'is-stopped';
}

/**
 * Where a state sits in a list that shows every service the customer has ever
 * had. Running first, then anything that still wants attention, then what is
 * winding down, and finally what is over. A support ticket can be about any of
 * them, but a customer with twelve ended servers should not have to scroll past
 * all of them to find the live one.
 */
const PICKER_RANK = {
  active: 0,
  active_no_panel: 0,
  awaiting_payment: 1,
  queued: 1,
  provisioning: 1,
  suspended_payment: 2,
  suspended_other: 2,
  failed: 3,
  ending: 4,
  deleting: 4,
  terminated: 5,
};

/**
 * Services in picker order, each carrying its resolved state so the caller can
 * label it without resolving twice. Ties fall back to the display title so the
 * order is stable between polls.
 */
export function servicesForPicker(items, t, title, now = Date.now()) {
  const name = typeof title === 'function' ? title : (s) => String(serviceName(s) || s?.id || '');
  return (items || [])
    .map((service) => ({ service, state: serviceState(service, t, now) }))
    .sort((a, b) => {
      const ra = PICKER_RANK[a.state.key] ?? 3;
      const rb = PICKER_RANK[b.state.key] ?? 3;
      if (ra !== rb) return ra - rb;
      return name(a.service).localeCompare(name(b.service), undefined, { sensitivity: 'base' });
    });
}
