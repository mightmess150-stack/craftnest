/**
 * Support: an overview hub, a searchable ticket inbox, and a guided composer.
 *
 * These used to be one page where the ticket list, the thread and a toggled
 * create form fought over the same screen. They are separate routes now so a
 * ticket, a filtered list and a half-written request can each be linked to.
 */
import { h, Fragment } from '../vendor/preact.mjs';
import { useState, useEffect, useCallback, useMemo, useRef } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { api } from '../api.js';
import { navigate, prefetchRoute } from '../router.js';
import { EmptyState, ErrorState } from '../components/ui.js';
import { Select } from '../components/select.js';
import { showToast } from '../components/toast.js';
import { isLoggedIn } from '../auth.js';
import { markStale, useResource } from '../lib/panel-resource.js';
import { useGlide } from '../lib/panel-glide.js';
import { Icon } from '../lib/icons.js';
import { go } from '../lib/nav.js';
import { useBranding, brandName } from '../lib/branding.js';
import { useT } from '../lib/i18n.js';
import { DISCORD_URL } from '../components/layout.js';
import { createSupportSocket } from '../lib/support-ws.js';
import { useServices } from '../lib/use-services.js';
import { serviceName, servicesForPicker } from '../lib/service-state.js';
import { cheapestOffer, isPriorityTier, isStandaloneService, settlePriority, tierTargets } from '../lib/priority-support.js';
import { isServerAddonService, isTemplateText, managedRequestTemplate } from '../lib/server-addons.js';
import { rowPrice } from '../lib/pricing.js';
import { useDisplayCurrency } from '../lib/display-currency.js';
import { internalPath } from '../lib/internal-path.js';
import {
  clearDraft,
  draftKey,
  loadDraft,
  newClientRequestId,
  openSupportSync,
  saveDraft,
} from '../lib/support-sync.js';
import {
  SupportShell,
  SupportHero,
  SupportBody,
  SupportLoginWall,
  SupportTabs,
  SupportPathCards,
  NewTicketButton,
  TicketRow,
  TicketRowsSkeleton,
  SectionTitle,
} from '../components/support-parts.js';
import {
  PublicSupportPanel,
  SupportAccessNotice,
  DepartmentCards,
  GuidesPreview,
} from '../components/support-public.js';
import {
  OPEN_TICKETS,
  PRIORITIES,
  STATUS_FILTERS,
  accessMessage,
  availableDepartments,
  canOpenTickets,
  createTicket,
  departmentDescription,
  departmentName,
  fetchSupportMeta,
  fetchTickets,
  formatBytes,
  formatMinutes,
  hasLimitedAccess,
  needsYou,
  peekSupportMeta,
  priorityChoices,
  statusKey,
  unreadCount,
  uploadAttachment,
  useManagedServers,
  useSupportTier,
} from '../lib/support-data.js';

const html = htm.bind(h);
const t = useT('support');

const PAGE_SIZE = 20;

//: Only reached if the API refuses without saying why, which it should not.
const fallbackAccessMessage = () => t('hub.fallbackAccess');

/** Self-serve answers that beat waiting for a reply. */
const RESOURCES = [
  { titleKey: 'hub.resourceGuides', bodyKey: 'hub.resourceGuidesBody', href: '/community/guides', icon: 'book-open' },
  { titleKey: 'hub.resourceServers', bodyKey: 'hub.resourceServersBody', href: '/servers', icon: 'server' },
  { titleKey: 'hub.resourceInvoices', bodyKey: 'hub.resourceInvoicesBody', href: '/account/invoices', icon: 'receipt' },
];

function serviceTitle(s) {
  return serviceName(s) || t('hub.serverNumber', { id: s?.id || '' });
}

function useSupportMeta() {
  const [meta, setMeta] = useState(peekSupportMeta);
  useEffect(() => {
    let alive = true;
    fetchSupportMeta().then((m) => { if (alive) setMeta(m); });
    return () => { alive = false; };
  }, []);
  return meta;
}

/**
 * Inbox stays live across tabs: a ticket opened next door, a reply in another
 * window, or a staff message while this tab is in the background.
 */
function useSupportLive(enabled, onRefresh) {
  const refreshRef = useRef(onRefresh);
  refreshRef.current = onRefresh;

  useEffect(() => {
    if (!enabled) return undefined;
    const bump = () => { refreshRef.current?.(); };
    const sync = openSupportSync({
      onEvent: (ev) => {
        if (ev?.type === 'tickets-changed' || ev?.type === 'ticket-updated') bump();
      },
    });
    const sock = createSupportSocket({
      onMessage: (data) => {
        if (!data || typeof data !== 'object') return;
        if (data.type === 'inbox_event' || data.type === 'conversation_updated') bump();
      },
    });
    sock.subscribeInbox();
    const onWake = () => {
      if (document.visibilityState === 'hidden') return;
      bump();
    };
    document.addEventListener('visibilitychange', onWake);
    window.addEventListener('online', onWake);
    const poll = setInterval(() => {
      if (sock.healthy) return;
      bump();
    }, 20000);
    return () => {
      sync.close();
      sock.close();
      document.removeEventListener('visibilitychange', onWake);
      window.removeEventListener('online', onWake);
      clearInterval(poll);
    };
  }, [enabled]);
}

// ── Hub ─────────────────────────────────────────────────────────────────────

function heroActions({ loggedIn, ticketsOpen, meta }) {
  if (!loggedIn) {
    return html`
      <${Fragment}>
        <a class="mcsh-cta-primary" href=${DISCORD_URL} target="_blank" rel="noopener noreferrer">
          <img src="/assets/images/discord-80.webp" alt="" width="20" height="20" class="mcsh-invert" />
          ${t('hub.joinDiscord')}
        </a>
        <a class="mcsh-cta-glass" href="/login?next=/support" onClick=${go('/login?next=/support')}>
          ${t('hub.logIn')}
          <${Icon} name="arrow-right" size=${18} />
        </a>
      <//>
    `;
  }
  if (ticketsOpen) {
    return html`
      <${Fragment}>
        <a class="mcsh-cta-primary" href="/support/new" onClick=${go('/support/new')}>
          ${t('hub.openATicket')}
          <${Icon} name="arrow-right" size=${18} />
        </a>
        <a class="mcsh-cta-glass" href=${DISCORD_URL} target="_blank" rel="noopener noreferrer">
          <img src="/assets/images/discord-80.webp" alt="" width="20" height="20" class="mcsh-invert" />
          ${t('hub.joinDiscord')}
        </a>
      <//>
    `;
  }
  return html`
    <${Fragment}>
      <a class="mcsh-cta-primary" href=${DISCORD_URL} target="_blank" rel="noopener noreferrer">
        <img src="/assets/images/discord-80.webp" alt="" width="20" height="20" class="mcsh-invert" />
        ${t('hub.joinDiscord')}
      </a>
      <a class="mcsh-cta-glass" href="/community/guides" onClick=${go('/community/guides')}>
        ${t('hub.browseGuides')}
        <${Icon} name="arrow-right" size=${18} />
      </a>
    <//>
  `;
}

export function SupportHubPage() {
  const loggedIn = isLoggedIn();
  const branding = useBranding();
  const meta = useSupportMeta();
  const { tier, ready: tierReady } = useSupportTier({ enabled: loggedIn });
  // The dashboard reads the same list under the same key, so a customer who
  // came from there sees the tickets at once.
  const ticketsRead = useResource(
    loggedIn ? OPEN_TICKETS.key : 'support:tickets:none',
    loggedIn ? OPEN_TICKETS.load : () => Promise.resolve([]),
    { words: (err) => err?.message || t('hub.failedToLoadYourTickets') },
  );
  const tickets = ticketsRead.data || [];
  const loading = loggedIn && ticketsRead.data == null && !ticketsRead.error;
  const loadError = loggedIn && ticketsRead.data == null ? ticketsRead.error || null : null;
  useSupportLive(loggedIn, ticketsRead.reload);

  const unread = tickets.reduce((n, t) => n + unreadCount(t), 0);
  const waiting = tickets.filter((t) => statusKey(t.status) === 'awaiting_customer');
  const attention = tickets.filter(needsYou);
  const departments = meta?.departments || [];
  // Wait for the access answer before offering a composer: showing one and
  // taking it away a moment later is worse than a beat of skeleton.
  const settling = loggedIn && (loading || !meta || !tierReady);
  const ticketsOpen = canOpenTickets(meta);

  const paths = html`
    <${SupportPathCards}
      loggedIn=${loggedIn}
      canOpen=${settling ? true : ticketsOpen}
      showTickets=${!loggedIn}
    />
  `;

  return html`
    <${SupportShell} className="mcsh-fade-in">
      ${/* Signed out this is a stranger deciding how to get help, so it is
           the full pitch. Signed in it is somebody who already has a problem,
           and the same header as the inbox and the composer they are on their
           way to. */ ''}
      <${SupportHero}
        compact=${loggedIn}
        back=${loggedIn ? { href: '/account', label: t('hub.backToAccount') } : null}
        title=${loggedIn ? t('hub.support') : t('hub.needAHandWithYour')}
        highlight=${loggedIn ? '' : t('hub.serverQuestion')}
        lede=${loggedIn
          ? t('hub.ledeSignedIn', { brand: brandName(branding) })
          : t('hub.ledeSignedOut', { brand: brandName(branding) })}
        actions=${heroActions({ loggedIn, ticketsOpen: settling ? true : ticketsOpen, meta })}
      />
      <${SupportBody}>
        ${!loggedIn && paths}

        ${loggedIn && loadError && html`
          <${ErrorState}
            message=${loadError}
            onRetry=${ticketsRead.reload}
          />
        `}

        ${settling && html`<${TicketRowsSkeleton} rows=${3} />`}

        ${loggedIn && !settling && !loadError && !ticketsOpen && html`
          <${PublicSupportPanel} message=${accessMessage(meta) || fallbackAccessMessage()} />
        `}

        ${loggedIn && !settling && !loadError && attention.length > 0 && html`
          <section class="mcsh-sup-attention">
            <div class="mcsh-sup-attention-copy">
              <strong>${attention.length === 1 ? t('hub.oneTicketNeedsYou') : t('hub.ticketsNeedYou', { count: attention.length })}</strong>
              <p>
                ${waiting.length
                  ? t('hub.awaitingYourReplyStaff')
                  : t('hub.unreadRepliesAreWaiting')}
              </p>
            </div>
            <a
              class="mcsh-btn mcsh-btn-accent mcsh-btn--sm"
              href=${`/support/${attention[0].id}`}
              onClick=${(e) => { e.preventDefault(); navigate(`/support/${attention[0].id}`); }}
              onPointerEnter=${() => prefetchRoute(`/support/${attention[0].id}`)}
              onPointerDown=${() => prefetchRoute(`/support/${attention[0].id}`)}
            >${t('hub.openTicket')}</a>
          </section>
        `}

        ${!loggedIn && html`
          <section class="mcsh-sup-login-strip">
            <div>
              <strong>${t('hub.alreadyHaveATicket')}</strong>
              <p>${t('hub.logInToReadReplies')}</p>
            </div>
            <a class="mcsh-btn mcsh-btn-accent" href="/login?next=/support" onClick=${go('/login?next=/support')}>
              ${t('hub.logIn')}
            </a>
          </section>
        `}

        ${loggedIn && !settling && !loadError && ticketsOpen && html`
          <div class="mcsh-sup-hub-grid">
            <section>
              <${SectionTitle}
                actions=${html`
                  <a
                    class="mcsh-link"
                    href="/support/tickets"
                    onClick=${(e) => { e.preventDefault(); navigate('/support/tickets'); }}
                    onPointerEnter=${() => prefetchRoute('/support/tickets')}
                    onPointerDown=${() => prefetchRoute('/support/tickets')}
                  >${t('hub.allTickets')}</a>
                `}
              >${t('hub.openTickets')}<//>
              ${tickets.length > 0 && html`
                <p class="mcsh-muted mcsh-sup-stats">
                  ${t('hub.statsOpen', { count: tickets.length })}
                  ${' · '}
                  ${t('hub.statsAwaiting', { count: waiting.length })}
                  ${' · '}
                  ${unread === 1 ? t('hub.statsUnreadOne') : t('hub.statsUnread', { count: unread })}
                </p>
              `}
              <div class="mcsh-sup-list">
                ${!tickets.length && html`
                  <div class="mcsh-sup-empty">
                    <${EmptyState}
                      icon="life-buoy"
                      title=${t('hub.noOpenTickets')}
                      action=${html`<${NewTicketButton} label=${t('hub.startATicket')} meta=${meta} />`}
                    >${t('hub.whenSomethingIsWrong')}<//>
                  </div>
                `}
                ${tickets.slice(0, 5).map((t) => html`<${TicketRow} key=${t.id} conv=${t} />`)}
              </div>
              ${tickets.length > 0 && html`
                <p class="mcsh-muted mcsh-sup-list-foot">
                  ${t('hub.closedTicketsStayReadableIn')}
                  ${' '}
                  <a
                    class="mcsh-link"
                    href="/support/tickets?status=closed"
                    onClick=${(e) => { e.preventDefault(); navigate('/support/tickets?status=closed'); }}
                    onPointerEnter=${() => prefetchRoute('/support/tickets?status=closed')}
                    onPointerDown=${() => prefetchRoute('/support/tickets?status=closed')}
                  >${t('hub.yourTicketHistory')}</a>.
                </p>
              `}
            </section>

            <aside class="mcsh-sup-hub-side">
              <${DepartmentCards} departments=${departments} tier=${tier} signedIn=${loggedIn} />
              <section class="mcsh-sup-block">
                <${SectionTitle}>${t('hub.beforeYouWrite')}<//>
                <ul class="mcsh-sup-links">
                  ${RESOURCES.map((r) => html`
                    <li key=${r.href}>
                      <a
                        class="mcsh-sup-link"
                        href=${r.href}
                        onClick=${(e) => { e.preventDefault(); navigate(r.href); }}
                        onPointerEnter=${() => prefetchRoute(r.href)}
                        onPointerDown=${() => prefetchRoute(r.href)}
                      >
                        <span class="mcsh-sup-link-title">${t(r.titleKey)}</span>
                        <span class="mcsh-muted">${t(r.bodyKey)}</span>
                      </a>
                    </li>
                  `)}
                </ul>
              </section>
            </aside>
          </div>
        `}

        ${/* Below your tickets rather than above them: Discord, guides and
             status are the other ways in, and they are not what you came back
             to this page to read. */ ''}
        ${loggedIn && !settling && paths}

        ${!loggedIn && html`<${DepartmentCards} departments=${departments} tier=${tier} signedIn=${loggedIn} />`}
        ${(!loggedIn || (!settling && ticketsOpen)) && html`
          <${GuidesPreview} branding=${branding} />
        `}
      <//>
    <//>
  `;
}

// ── Inbox ───────────────────────────────────────────────────────────────────

function readInboxQuery() {
  const params = new URLSearchParams(window.location.search);
  const status = params.get('status');
  return {
    q: params.get('q') || '',
    status: status === null ? 'open' : status,
    priority: params.get('priority') || '',
  };
}

function writeInboxQuery({ q, status, priority }) {
  const params = new URLSearchParams();
  if (q) params.set('q', q);
  if (status !== 'open') params.set('status', status);
  if (priority) params.set('priority', priority);
  const qs = params.toString();
  navigate(`/support/tickets${qs ? `?${qs}` : ''}`, true);
}

export function SupportInboxPage() {
  const loggedIn = isLoggedIn();
  const initial = useMemo(readInboxQuery, []);
  const [q, setQ] = useState(initial.q);
  const [search, setSearch] = useState(initial.q);
  const [status, setStatus] = useState(initial.status);
  const [priority, setPriority] = useState(initial.priority);
  const [paging, setPaging] = useState(false);
  const meta = useSupportMeta();
  // A filter, a search and the first page of what they match are one key, so a
  // list that was open before draws at once. While the next filter's list is
  // on its way the last one stays up: the page changes once, when it lands.
  const key = `support:tickets:${status}:${priority}:${search}`;
  const pageOne = useResource(
    loggedIn ? key : 'support:tickets:none',
    loggedIn ? () => fetchTickets({ status, priority, q: search, page: 1, limit: PAGE_SIZE }) : () => Promise.resolve([]),
    { words: (err) => err?.message || t('hub.failedToLoadYourTickets') },
  );
  const lastRows = useRef(null);
  if (pageOne.data != null) lastRows.current = pageOne.data;
  const firstRows = pageOne.data ?? lastRows.current;
  const loading = loggedIn && firstRows == null && !pageOne.error;
  const loadError = loggedIn && firstRows == null ? pageOne.error || null : null;
  // Pages after the first, for the key they were read under.
  const [older, setOlder] = useState({ key, rows: [], page: 1, more: null });
  const olderHere = older.key === key ? older : { rows: [], page: 1, more: null };
  const tickets = useMemo(() => {
    const seen = new Set((firstRows || []).map((row) => row.id));
    return [...(firstRows || []), ...olderHere.rows.filter((row) => !seen.has(row.id))];
  }, [firstRows, olderHere.rows]);
  const page = olderHere.page;
  const more = olderHere.more ?? (firstRows ? firstRows.length >= PAGE_SIZE : false);
  // A search or a filter that shortens the list slides what is under it up.
  useGlide();

  const refreshInbox = useCallback(() => {
    setOlder({ key, rows: [], page: 1, more: null });
    pageOne.reload();
  }, [key, pageOne.reload]);
  useSupportLive(loggedIn, refreshInbox);

  // Typing should not fire a request per keystroke, nor wait for a button.
  useEffect(() => {
    const timer = setTimeout(() => setSearch(q), 300);
    return () => clearTimeout(timer);
  }, [q]);

  useEffect(() => {
    writeInboxQuery({ q: search, status, priority });
  }, [search, status, priority]);

  async function loadMore() {
    if (paging) return;
    setPaging(true);
    try {
      const next = page + 1;
      const rows = await fetchTickets({ status, priority, q: search, page: next, limit: PAGE_SIZE });
      setOlder((prev) => {
        const base = prev.key === key ? prev : { key, rows: [], page: 1, more: null };
        return { key, rows: [...base.rows, ...rows], page: next, more: rows.length >= PAGE_SIZE };
      });
    } catch (err) {
      showToast(err.message || t('inbox.couldNotLoadMoreTickets'), 'error');
    } finally {
      setPaging(false);
    }
  }

  if (!loggedIn) return html`<${SupportLoginWall} />`;

  const filtered = Boolean(search || priority || status !== 'open');

  return html`
    <${SupportShell} className="mcsh-fade-in">
      <${SupportHero}
        compact=${true}
        back=${{ href: '/support', label: t('inbox.backToSupport') }}
        title=${t('inbox.your')}
        highlight=${t('inbox.tickets')}
        lede=${t('inbox.lede')}
        actions=${html`<${NewTicketButton} meta=${meta} />`}
      />
      <${SupportBody}>
      <${SupportTabs} active="tickets" />

      <div class="mcsh-panel mcsh-sup-toolbar">
        <div class="mcsh-sup-search">
          <label class="mcsh-sr-only" for="sup-search">${t('inbox.searchTickets')}</label>
          <input
            maxlength="200"
            id="sup-search"
            type="search"
            class="mcsh-input"
            placeholder=${t('inbox.searchPlaceholder')}
            value=${q}
            onInput=${(e) => setQ(e.target.value)}
          />
        </div>
        <div class="mcsh-sup-toolbar-filters">
          <label class="mcsh-sr-only" for="sup-status">${t('inbox.status')}</label>
          <${Select}
            id="sup-status"
            value=${status}
            options=${STATUS_FILTERS.map((f) => ({ value: f.value, label: f.label }))}
            onChange=${setStatus}
            aria-label=${t('inbox.status')}
          />
          <label class="mcsh-sr-only" for="sup-priority">${t('inbox.priority')}</label>
          <${Select}
            id="sup-priority"
            value=${priority}
            options=${[
              { value: '', label: t('inbox.anyPriority') },
              ...PRIORITIES.map((p) => ({ value: p.value, label: p.label })),
            ]}
            onChange=${setPriority}
            aria-label=${t('inbox.priority')}
          />
        </div>
      </div>

      ${loadError && html`
        <${ErrorState}
          message=${loadError}
          onRetry=${pageOne.reload}
        />
      `}

      ${!loadError && loading && html`<${TicketRowsSkeleton} rows=${5} />`}

      ${!loadError && !loading && html`
        <${Fragment}>
          <div class="mcsh-sup-list">
            ${!tickets.length && html`
              <div class="mcsh-sup-empty">
                <${EmptyState}
                  icon="life-buoy"
                  title=${filtered ? t('inbox.nothingMatchesThat') : t('inbox.noTicketsYet')}
                  action=${filtered ? html`
                    <button
                      class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm"
                      type="button"
                      onClick=${() => { setQ(''); setSearch(''); setStatus('open'); setPriority(''); }}
                    >${t('inbox.clearFilters')}</button>
                  ` : html`<${NewTicketButton} label=${t('hub.startATicket')} meta=${meta} />`}
                >${filtered ? t('inbox.tryADifferentStatus') : t('inbox.openATicketAndAHuman')}<//>
              </div>
            `}
            ${tickets.map((t) => html`<${TicketRow} key=${t.id} conv=${t} />`)}
          </div>
          ${more && html`
            <div class="mcsh-sup-more">
              <button class="mcsh-btn mcsh-btn-ghost" type="button" disabled=${paging} onClick=${loadMore}>
                ${paging ? t('inbox.loading') : t('inbox.loadOlderTickets')}
              </button>
            </div>
          `}
        <//>
      `}
      <//>
    <//>
  `;
}

// ── New ticket ──────────────────────────────────────────────────────────────

function readComposerQuery() {
  const params = new URLSearchParams(window.location.search);
  return {
    serviceId: params.get('service') || '',
    department: params.get('department') || '',
    subject: params.get('subject') || '',
    from: internalPath(params.get('from')),
    template: params.get('template') || '',
  };
}

/** The title and the one line under it that open a step of the composer's card. */
function StepHead({ id, title, hint = '', optional = false }) {
  return html`
    <header class="mcsh-sup-step__head">
      <h2 class="mcsh-sup-step__title" id=${id}>
        ${title}${optional ? html` <span class="mcsh-sup-step__opt">${t('compose.optional')}</span>` : null}
      </h2>
      ${hint && html`<p class="mcsh-sup-step__hint">${hint}</p>`}
    </header>
  `;
}

/** The form's card and its side column at the size they will have, while the desks and limits are on their way. */
function ComposeSkeleton() {
  return html`
    <div class="mcsh-sup-compose" aria-hidden="true">
      <div class="mcsh-sup-skel mcsh-sup-skel--card"></div>
      <div class="mcsh-sup-skel mcsh-sup-skel--aside"></div>
    </div>
  `;
}

export function SupportNewPage() {
  const loggedIn = isLoggedIn();
  const prefill = useMemo(readComposerQuery, []);
  const meta = useSupportMeta();
  const { tier, ready: tierReady } = useSupportTier({ enabled: loggedIn });
  const { servers: managedServers, ready: managedReady } = useManagedServers({ enabled: loggedIn });
  useDisplayCurrency();
  const [template, setTemplate] = useState('');
  const written = useRef({ subject: '', body: '' });
  const [department, setDepartment] = useState(prefill.department);
  const [subject, setSubject] = useState(prefill.subject);
  const [body, setBody] = useState('');
  const [priority, setPriority] = useState('medium');
  const [serviceId, setServiceId] = useState(prefill.serviceId);
  const [files, setFiles] = useState([]);
  const [dragging, setDragging] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const fileRef = useRef(null);
  const requestIdRef = useRef(null);
  const composeDraftKey = draftKey('new');
  // The shared list with every service the customer has had, since a ticket
  // can be about a server that was deleted last week. It comes in
  // running-first order with each one's state as its hint. A picker does not
  // need the list kept live, only correct when it is filled in.
  const { items } = useServices({ poll: false });
  const services = items || [];
  const pickerServices = useMemo(
    () => servicesForPicker(services.filter((s) => !isStandaloneService(s) && !isServerAddonService(s)), undefined, serviceTitle),
    [services],
  );
  const priorityOptions = priorityChoices(tier, priority);
  const offerPrice = !isPriorityTier(tier) && tier?.offer ? cheapestOffer(tier.offer) : null;
  const targets = tierTargets(tier);

  useEffect(() => {
    const draft = loadDraft(composeDraftKey);
    if (!draft) return;
    if (!prefill.subject && draft.subject) setSubject(draft.subject);
    if (draft.body) setBody(draft.body);
    if (!prefill.department && draft.department) setDepartment(draft.department);
    if (draft.priority) setPriority(draft.priority);
    if (!prefill.serviceId && draft.serviceId) setServiceId(draft.serviceId);
    if (draft.requestId) requestIdRef.current = draft.requestId;
  }, [composeDraftKey, prefill.subject, prefill.department, prefill.serviceId]);

  useEffect(() => {
    saveDraft(composeDraftKey, {
      subject,
      body,
      department,
      priority,
      serviceId,
      requestId: requestIdRef.current,
    });
  }, [composeDraftKey, subject, body, department, priority, serviceId]);

  // Only desks this account may write to: offering one that will be refused
  // wastes the whole message someone just typed.
  const departments = availableDepartments(meta);
  const limits = meta?.attachments || { max_size_mb: 25, max_files: 5 };
  const maxFiles = Number(limits.max_files) || 5;
  const maxBytes = (Number(limits.max_size_mb) || 25) * 1024 * 1024;
  const chosen = departments.find((d) => d.slug === department) || null;
  const limited = hasLimitedAccess(meta);

  // The template writes the subject and body only over what is empty or what
  // an earlier template wrote, so a customer's own words are never replaced.
  function applyManagedTemplate(server) {
    const next = managedRequestTemplate(server, t);
    setTemplate('managed');
    setServiceId(next.serviceId);
    setSubject((now) => (isTemplateText(now, written.current.subject) ? next.subject : now));
    setBody((now) => (isTemplateText(now, written.current.body) ? next.body : now));
    written.current = { subject: next.subject, body: next.body };
  }

  function toggleManagedTemplate() {
    if (template === 'managed') {
      setTemplate('');
      setSubject((now) => (isTemplateText(now, written.current.subject) ? '' : now));
      setBody((now) => (isTemplateText(now, written.current.body) ? '' : now));
      written.current = { subject: '', body: '' };
      return;
    }
    const server = managedServers.find((row) => String(row.id) === String(serviceId)) || managedServers[0];
    if (server) applyManagedTemplate(server);
  }

  const templateAsked = useRef(false);
  useEffect(() => {
    if (templateAsked.current || !managedReady || prefill.template !== 'managed') return;
    templateAsked.current = true;
    const server = managedServers.find((row) => String(row.id) === String(prefill.serviceId)) || managedServers[0];
    if (server) applyManagedTemplate(server);
  }, [managedReady, managedServers]);

  // A draft can hold a priority this account no longer has. With no tier
  // (the read failed) the choice stands and the API decides.
  useEffect(() => {
    if (!tierReady || !tier) return;
    const allowed = settlePriority(priority, tier);
    if (allowed !== priority) setPriority(allowed);
  }, [tierReady, tier, priority]);

  // A prefilled link can point at a desk this account cannot use.
  useEffect(() => {
    if (!department || !meta) return;
    if (!departments.some((d) => d.slug === department)) setDepartment('');
  }, [meta, department, departments.length]);

  function addFiles(incoming) {
    const list = Array.from(incoming || []);
    if (!list.length) return;
    const tooBig = list.filter((f) => f.size > maxBytes);
    if (tooBig.length) {
      showToast(t('compose.fileOverLimit', { name: tooBig[0].name, size: limits.max_size_mb }), 'error');
    }
    const ok = list.filter((f) => f.size <= maxBytes);
    if (!ok.length) return;
    setFiles((prev) => {
      const next = [...prev, ...ok].slice(0, maxFiles);
      if (prev.length + ok.length > maxFiles) {
        showToast(t('compose.upToFilesPerTicket', { count: maxFiles }), 'error');
      }
      return next;
    });
  }

  async function submit(e) {
    e.preventDefault();
    if (!body.trim() || submitting) return;
    if (!requestIdRef.current) requestIdRef.current = newClientRequestId();
    const requestId = requestIdRef.current;
    saveDraft(composeDraftKey, {
      subject, body, department, priority, serviceId, requestId,
    });
    setSubmitting(true);
    try {
      const conv = await createTicket({
        subject, body, priority: settlePriority(priority, tier), department, serviceId, client_request_id: requestId,
      });
      // Attachments need a ticket to hang off, so they follow the create call.
      let failed = 0;
      for (const file of files) {
        try {
          await uploadAttachment(conv.id, file);
        } catch {
          failed += 1;
        }
      }
      if (failed) {
        showToast(failed === 1 ? t('compose.ticketOpenedButOneFileFailed') : t('compose.ticketOpenedButFilesFailed', { count: failed }), 'error');
      } else {
        showToast(t('compose.ticketOpened'));
      }
      clearDraft(composeDraftKey);
      requestIdRef.current = null;
      markStale('support:tickets');
      const sync = openSupportSync();
      sync.post({ type: 'tickets-changed', conversationId: conv.id });
      sync.close();
      navigate(`/support/${conv.id}`);
    } catch (err) {
      showToast(err.message || t('compose.couldNotOpenTheTicket'), 'error');
      setSubmitting(false);
    }
  }

  if (!loggedIn) return html`<${SupportLoginWall} />`;

  if (meta && !canOpenTickets(meta)) {
    return html`
      <${SupportShell} className="mcsh-fade-in">
        <${SupportHero}
          compact=${true}
          title=${t('compose.supportWithoutA')}
          highlight=${t('compose.ticket')}
          lede=${t('compose.cannotOpenLede')}
          actions=${html`
            <a class="mcsh-btn mcsh-btn-ghost" href="/support" onClick=${go('/support')}>${t('compose.backToSupport')}</a>
          `}
        />
        <${SupportBody}>
          <${PublicSupportPanel}
            heading=${null}
            message=${accessMessage(meta) || fallbackAccessMessage()}
          />
        <//>
      <//>
    `;
  }

  const leaveHref = prefill.from || '/support';
  const hero = html`
    <${SupportHero}
      compact=${true}
      back=${{ href: '/support', label: t('inbox.backToSupport') }}
      title=${t('compose.new')}
      highlight=${t('compose.ticket')}
      lede=${t('compose.lede')}
    />
  `;

  // The desks decide whether the form has a first step, so the form waits
  // for them: a step that arrives later pushes the whole form down.
  if (!meta || !tierReady || !managedReady) {
    return html`
      <${SupportShell} className="mcsh-fade-in">
        ${hero}
        <${SupportBody}><${ComposeSkeleton} /><//>
      <//>
    `;
  }

  const replyLine = targets.current
    ? t(isPriorityTier(tier) ? 'priority.tierReplyPriority' : 'priority.tierReply', { time: formatMinutes(targets.current) })
    : chosen?.sla_first_response_minutes
      ? t('compose.deskFirstReply', { name: departmentName(chosen), time: formatMinutes(chosen.sla_first_response_minutes) })
      : t('compose.weAnswerInOrder');

  return html`
    <${SupportShell} className="mcsh-fade-in">
      ${hero}
      <${SupportBody}>

      ${limited && html`
        <${SupportAccessNotice}
          compact=${true}
          message=${t('compose.limitedNotice')}
        />
      `}

      <div class="mcsh-sup-compose">
        <form class="mcsh-sup-card" onSubmit=${submit}>
          ${managedServers.length > 0 && html`
            <section class="mcsh-sup-template" aria-labelledby="sup-template-title">
              <div class="mcsh-sup-template__copy">
                <h2 class="mcsh-sup-step__title" id="sup-template-title">${t('compose.managed.title')}</h2>
                <p class="mcsh-sup-step__hint">${t('compose.managed.hint')}</p>
              </div>
              <div class="mcsh-sup-template__row">
                <button
                  type="button"
                  class=${`mcsh-btn mcsh-btn--sm ${template === 'managed' ? 'mcsh-btn-accent' : 'mcsh-btn-ghost'}`}
                  aria-pressed=${template === 'managed'}
                  onClick=${toggleManagedTemplate}
                >${t('compose.managed.label')}</button>
                ${template === 'managed' && managedServers.length > 1 && html`
                  <div class="mcsh-sup-template__pick">
                    <${Select}
                      id="sup-managed-server"
                      value=${String(serviceId)}
                      options=${managedServers.map((row) => ({ value: String(row.id), label: row.name }))}
                      onChange=${(value) => {
                        const server = managedServers.find((row) => String(row.id) === String(value));
                        if (server) applyManagedTemplate(server);
                      }}
                      aria-label=${t('compose.managed.server')}
                    />
                  </div>
                `}
              </div>
            </section>
          `}

          ${departments.length > 0 && html`
            <section class="mcsh-sup-step" aria-labelledby="sup-desk-title">
              <${StepHead} id="sup-desk-title" title=${t('compose.whoShouldSeeThis')} hint=${t('compose.pickingTheRightDesk')} />
              <div class="mcsh-sup-dept-grid" role="radiogroup" aria-labelledby="sup-desk-title">
                ${departments.map((d) => {
                  const on = department === d.slug;
                  const about = departmentDescription(d);
                  const eta = d.sla_first_response_minutes && !targets.current ? formatMinutes(d.sla_first_response_minutes) : '';
                  return html`
                    <label key=${d.slug} class=${`mcsh-sup-dept-card${on ? ' is-selected' : ''}`}>
                      <input
                        class="mcsh-sup-dept-input"
                        type="radio"
                        name="sup-department"
                        value=${d.slug}
                        checked=${on}
                        onChange=${() => setDepartment(d.slug)}
                      />
                      <span class="mcsh-sup-dept-mark" aria-hidden="true"><${Icon} name="check" size=${12} /></span>
                      <span class="mcsh-sup-dept-copy">
                        <span class="mcsh-sup-dept-card-name">${departmentName(d)}</span>
                        ${about && html`<span class="mcsh-sup-dept-desc">${about}</span>`}
                        ${eta && html`
                          <span class="mcsh-sup-dept-eta">
                            <${Icon} name="clock" size=${12} />${t('compose.firstReplyIn', { time: eta })}
                          </span>
                        `}
                      </span>
                    </label>
                  `;
                })}
              </div>
            </section>
          `}

          <section class="mcsh-sup-step" aria-labelledby="sup-details-title">
            <${StepHead} id="sup-details-title" title=${t('compose.details')} />
            <div class="mcsh-sup-form-grid">
              <div class="mcsh-sup-field mcsh-sup-form-full">
                <label class="mcsh-label mcsh-sup-label" for="sup-subject">${t('compose.subject')}</label>
                <input
                  id="sup-subject"
                  class="mcsh-input"
                  maxlength="300"
                  value=${subject}
                  onInput=${(e) => setSubject(e.target.value)}
                  placeholder=${t('compose.subjectPlaceholder')}
                />
              </div>
              <div class="mcsh-sup-field">
                <label class="mcsh-label mcsh-sup-label" for="sup-priority">${t('compose.priority')}</label>
                <${Select}
                  id="sup-priority"
                  value=${priority}
                  options=${priorityOptions.map((p) => ({ value: p.value, label: p.label }))}
                  onChange=${setPriority}
                  aria-label=${t('inbox.priority')}
                />
                <p class="mcsh-muted mcsh-sup-hint">
                  ${PRIORITIES.find((p) => p.value === priority)?.hint}
                </p>
              </div>
              <div class="mcsh-sup-field">
                <label class="mcsh-label mcsh-sup-label" for="sup-service">${t('compose.relatedService')} <span class="mcsh-muted">${t('compose.optional')}</span></label>
                <${Select}
                  id="sup-service"
                  value=${serviceId}
                  options=${[
                    { value: '', label: t('compose.none') },
                    ...pickerServices.map(({ service: s, state }) => ({
                      value: s.id,
                      label: `${serviceTitle(s)} (#${s.id})`,
                      hint: state.label,
                    })),
                  ]}
                  onChange=${setServiceId}
                  aria-label=${t('compose.relatedService')}
                />
                <p class="mcsh-muted mcsh-sup-hint">
                  ${t('compose.linkingAService')}
                </p>
              </div>
              ${offerPrice && html`
                <p class="mcsh-sup-upsell mcsh-sup-form-full">
                  <${Icon} name="zap" size=${14} />
                  <span>
                    ${t('priority.upsell', { price: t(`priority.price.${offerPrice.cycle}`, { price: rowPrice(offerPrice) }) })}
                    ${' '}
                    <a class="mcsh-link" href="/support/priority" onClick=${go('/support/priority')}>${t('priority.howItWorks')}</a>
                  </span>
                </p>
              `}
              <div class="mcsh-sup-field mcsh-sup-form-full">
                <div class="mcsh-sup-label-row">
                  <label class="mcsh-label" for="sup-body">${t('compose.whatIsHappening')}</label>
                  <span class="mcsh-sup-count">${body.length} / 10000</span>
                </div>
                <textarea dir="auto"
                  id="sup-body"
                  class="mcsh-textarea mcsh-sup-body"
                  rows="8"
                  required
                  maxlength="10000"
                  value=${body}
                  onInput=${(e) => setBody(e.target.value)}
                  placeholder=${t('compose.bodyPlaceholder')}
                ></textarea>
              </div>
            </div>
          </section>

          <section class="mcsh-sup-step" aria-labelledby="sup-files-title">
            <${StepHead} id="sup-files-title" title=${t('compose.attachments')} optional=${true} />
            <div
              class=${`mcsh-sup-drop${dragging ? ' is-dragging' : ''}`}
              onDragOver=${(e) => { e.preventDefault(); setDragging(true); }}
              onDragLeave=${() => setDragging(false)}
              onDrop=${(e) => { e.preventDefault(); setDragging(false); addFiles(e.dataTransfer?.files); }}
            >
              <span class="mcsh-sup-drop__icon" aria-hidden="true"><${Icon} name="upload" size=${18} /></span>
              <div class="mcsh-sup-drop__copy">
                <p class="mcsh-sup-drop__title">${t('compose.dropScreenshotsOrLogs')}</p>
                <p class="mcsh-sup-drop__limits">${t('compose.upToFilesEach', { count: maxFiles, size: limits.max_size_mb })}</p>
              </div>
              <button class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm" type="button" onClick=${() => fileRef.current?.click()}>
                ${t('compose.chooseFiles')}
              </button>
              <input
                ref=${fileRef}
                type="file"
                class="mcsh-sup-file-input"
                multiple
                tabindex="-1"
                aria-hidden="true"
                onChange=${(e) => { addFiles(e.target.files); e.target.value = ''; }}
              />
            </div>
            ${files.length > 0 && html`
              <ul class="mcsh-sup-file-list">
                ${files.map((f, i) => html`
                  <li key=${`${f.name}-${i}`} class="mcsh-sup-file">
                    <span class="mcsh-sup-file__icon" aria-hidden="true"><${Icon} name="file" size=${16} /></span>
                    <span class="mcsh-sup-file__name mcsh-truncate" title=${f.name}>${f.name}</span>
                    <span class="mcsh-sup-file__size">${formatBytes(f.size)}</span>
                    <button
                      type="button"
                      class="mcsh-sup-file__remove"
                      aria-label=${t('thread.removeFile', { name: f.name })}
                      title=${t('compose.remove')}
                      onClick=${() => setFiles((prev) => prev.filter((_, j) => j !== i))}
                    ><${Icon} name="x" size=${14} /></button>
                  </li>
                `)}
              </ul>
            `}
          </section>

          <div class="mcsh-sup-compose-actions">
            <p class="mcsh-sup-compose-note">${t('compose.draftNote')}</p>
            <div class="mcsh-sup-compose-buttons">
              <a class="mcsh-btn mcsh-btn-ghost" href=${leaveHref} onClick=${go(leaveHref)}>${t('compose.cancel')}</a>
              <button class="mcsh-btn mcsh-btn-accent" type="submit" disabled=${submitting || !body.trim()}>
                ${submitting ? t('compose.opening') : t('compose.openTicket')}
              </button>
            </div>
          </div>
        </form>

        <aside class="mcsh-sup-aside" aria-label=${t('parts.waysToGetHelp')}>
          <section class="mcsh-sup-aside-card" aria-labelledby="sup-expect-title">
            <h2 class="mcsh-sup-aside-title" id="sup-expect-title">${t('public.whatToExpect')}</h2>
            <ul class="mcsh-sup-aside-facts">
              <li><${Icon} name="clock" size=${16} /><span>${replyLine}</span></li>
              <li><${Icon} name="mail" size=${16} /><span>${t('public.repliesAlsoArriveByEmail')}</span></li>
            </ul>
          </section>
          <section class="mcsh-sup-aside-card" aria-labelledby="sup-before-title">
            <h2 class="mcsh-sup-aside-title" id="sup-before-title">${t('hub.beforeYouWrite')}</h2>
            <ul class="mcsh-sup-aside-links">
              ${RESOURCES.map((r) => html`
                <li key=${r.href}>
                  <a
                    class="mcsh-sup-aside-link"
                    href=${r.href}
                    onClick=${go(r.href)}
                    onPointerEnter=${() => prefetchRoute(r.href)}
                    onPointerDown=${() => prefetchRoute(r.href)}
                  >
                    <span class="mcsh-sup-aside-link__icon" aria-hidden="true"><${Icon} name=${r.icon} size=${16} /></span>
                    <span class="mcsh-sup-aside-link__copy">
                      <span class="mcsh-sup-aside-link__title">${t(r.titleKey)}</span>
                      <span class="mcsh-sup-aside-link__body">${t(r.bodyKey)}</span>
                    </span>
                    <${Icon} name="chevron-right" size=${16} class="mcsh-sup-aside-link__go" />
                  </a>
                </li>
              `)}
            </ul>
          </section>
        </aside>
      </div>
      <//>
    <//>
  `;
}

export { SupportThreadPage } from './support-thread.js';

/** Kept so older links and prefetch entries still resolve to something sane. */
export const SupportPage = SupportHubPage;
