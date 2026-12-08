/**
 * Community chat moderation: the mirror of Discord and the website in one list,
 * the reports readers send, the people the chat is closed to, the chat's
 * settings and the brand's own filter words.
 *
 * Tier 1 hides messages, mutes customers for up to a week and works the
 * reports; Tier 2 also restores and deletes in Discord; Tier 3 mutes for
 * longer, bans, blocks and pauses web posting; an admin changes the settings
 * and the filter words. The API refuses the same actions, so the role checks
 * here only decide what is offered. docs/architecture/COMMUNITY_CHAT.md is the
 * contract; the Minehost console has the same page on its own kit.
 *
 * The page works like the other lists. The header says when the open tab's
 * list last arrived (the Messages tab follows the chat every 15 seconds while
 * it sits idle), `j`, `k` and Enter walk the rows of a table that opens
 * something, and a tile with nothing behind it is quiet. An action above the
 * member's tier stays in its menu, dimmed, with the role it needs.
 */
import { h } from '../vendor/preact.mjs';
import { useCallback, useEffect, useRef, useState } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { staffApi } from '../staff-api.js';
import { showToast } from '../components/toast.js';
import { Select } from '../components/select.js';
import { SkeletonRows } from '../components/skeleton.js';
import { can, needsRole, supportTier, useMe } from '../lib/staff-view.js';
import { plainChatText, renderChatMarkup } from '../lib/chat-markup.js';
import {
  Button,
  Callout,
  Checkbox,
  DataTable,
  Drawer,
  EmptyState,
  Facts,
  Field,
  IconButton,
  Link,
  LoadError,
  Menu,
  Panel,
  PickField,
  ReasonField,
  RowSub,
  RowTitle,
  SearchField,
  Segmented,
  StaffGate,
  StaffPage,
  StaffWait,
  Stat,
  StatStrip,
  StatusPill,
  Tabs,
  TextArea,
  TextInput,
  Toggle,
  Toolbar,
  ago,
  countText,
  customerHref,
  dateOnly,
  describe,
  toDate,
  useLoad,
  usePoll,
  useStaffConfirm,
  useTab,
  useUrlFilters,
  when,
} from '../components/staff-ui.js';

const html = htm.bind(h);

const BASE = 'staff/community/chat';
const PAGE = 50;
const REPORT_PAGE = 25;
const REFRESH_MS = 15000;
/** The tiles and the tab's count: once a minute, and at once after a moderation action or a Refresh. */
const SUMMARY_MS = 60000;
const DEFAULT_PAUSE = 'Chat from the website is paused. You can still read along.';

const TABS = [
  { key: 'messages', label: 'Messages', icon: 'message-square' },
  { key: 'reports', label: 'Reports', icon: 'flag' },
  { key: 'restrictions', label: 'Muted and banned', icon: 'volume-x' },
  { key: 'settings', label: 'Settings', icon: 'sliders' },
  { key: 'filter', label: 'Filter', icon: 'filter' },
];

//: Each reason as a count reads it ("Scam ×2") and as the reader picked it.
const REASONS = {
  spam: ['Spam', 'Spam or advertising'],
  scam: ['Scam', 'Scam or phishing'],
  harassment: ['Harassment', 'Harassment or bullying'],
  hate: ['Hate speech', 'Hate speech'],
  sexual: ['Sexual content', 'Sexual content'],
  other: ['Something else', 'Something else'],
};

const REPORT_STATUS = { open: 'Open', dismissed: 'Dismissed', actioned: 'Acted on' };

//: Tiers 1 and 2 mute for up to 7 days; the API answers 403 above that.
const MUTES = [
  { value: '15', label: '15 minutes' },
  { value: '60', label: '1 hour' },
  { value: '1440', label: '24 hours' },
  { value: '10080', label: '7 days' },
  { value: '43200', label: '30 days', tier: 3 },
  { value: '525600', label: '1 year', tier: 3 },
];

const LENGTHS = [
  { value: '1', label: '1 day' },
  { value: '7', label: '7 days' },
  { value: '30', label: '30 days' },
  { value: 'none', label: 'No end' },
];

const STATE_PILL = {
  visible: { status: 'active', label: 'Visible' },
  hidden: { status: 'held', label: 'Hidden' },
  deleted: { status: 'removed', label: 'Deleted' },
};

const KIND_PILL = {
  muted: { status: 'muted', label: 'Muted' },
  banned: { status: 'banned', label: 'Banned' },
  blocked: { status: 'locked', label: 'Blocked in the mirror' },
};

const STATE_OPTIONS = [
  { value: 'all', label: 'All states' },
  { value: 'visible', label: 'Visible' },
  { value: 'hidden', label: 'Hidden' },
  { value: 'deleted', label: 'Deleted' },
];

const SOURCE_OPTIONS = [
  { value: 'all', label: 'All' },
  { value: 'discord', label: 'Discord' },
  { value: 'web', label: 'Website' },
];

const ATTACHMENT_WORDS = { image: 'Image', video: 'Video', audio: 'Audio', sticker: 'Sticker' };

const DELETED_BY = { author: 'By its author', staff: 'By staff', discord: 'In Discord' };

// --- words ----------------------------------------------------------------------

const num = (value) => {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
};

const list = (value) => (Array.isArray(value) ? value : []);

/** Tells the page a tab's list has arrived, so its header can say when. */
function useArrived(data, onLoaded) {
  useEffect(() => { if (data != null) onLoaded?.(); }, [data]);
}

function plural(n, one, many = `${one}s`) {
  return `${countText(num(n))} ${num(n) === 1 ? one : many}`;
}

function clip(text, n) {
  const chars = Array.from(String(text ?? ''));
  return chars.length > n ? `${chars.slice(0, n - 1).join('').trimEnd()}…` : chars.join('');
}

function nameOf(m) {
  return String(m?.author_name || m?.customer?.handle || m?.customer?.email || (m?.discord_user_id ? `Discord ${m.discord_user_id}` : '') || 'Unknown author');
}

function channelOf(m) {
  return m?.channel_name ? `#${m.channel_name}` : '—';
}

function filesText(m) {
  return list(m?.attachments).map((a) => `${ATTACHMENT_WORDS[a?.kind] || 'File'}: ${a?.name || 'unnamed'}`).join(' · ');
}

function excerptOf(m) {
  return plainChatText(m?.body, m?.mentions || {}) || filesText(m);
}

function reasonLabel(key) {
  return REASONS[key]?.[1] || String(key || 'Something else').replace(/_/g, ' ');
}

/** "Scam ×2 · Spam ×2", the most reported first; `full` uses the reader's own labels. */
function reasonsText(reasons, full = false) {
  return Object.entries(reasons && typeof reasons === 'object' ? reasons : {})
    .map(([key, n]) => [key, num(n)])
    .filter(([, n]) => n > 0)
    .sort((a, b) => b[1] - a[1])
    .map(([key, n]) => {
      const word = REASONS[key]?.[full ? 1 : 0] || key.replace(/_/g, ' ');
      return n > 1 ? `${word} ×${countText(n)}` : word;
    })
    .join(' · ');
}

/** The API's sentence; a validation list names the field each message is about. */
function reason(err) {
  const detail = err?.detail;
  if (detail && typeof detail === 'object' && !Array.isArray(detail) && detail.message) return String(detail.message);
  if (Array.isArray(detail)) {
    const parts = detail.map((item) => {
      if (typeof item === 'string') return item;
      const where = list(item?.loc).filter((p) => typeof p === 'string' && p !== 'body' && p !== 'query');
      const field = where[where.length - 1];
      const text = item?.msg || '';
      return field && text ? `${field.replace(/_/g, ' ')}: ${text}` : text;
    }).filter(Boolean);
    if (parts.length) return parts.join('; ');
  }
  return describe(err);
}

function mutedUntil(value) {
  const until = toDate(value);
  return until && until > new Date() ? until : null;
}

function isWeb(m) {
  return m?.author_kind === 'customer';
}

function hiddenByReports(m) {
  return m?.state === 'hidden' && m?.hidden?.source === 'reports';
}

/** Who a message or a restriction row is about, for the actions on a person. */
function personOf(x, fromMessage) {
  if (fromMessage) {
    return {
      name: nameOf(x),
      customerId: x?.customer?.id ?? null,
      discordId: x?.discord_user_id || null,
      until: x?.author_restriction?.muted_until || null,
    };
  }
  return {
    name: String(x?.name || x?.customer?.handle || x?.customer?.email || (x?.discord_user_id ? `Discord ${x.discord_user_id}` : '') || 'Unknown person'),
    customerId: x?.customer?.id ?? null,
    discordId: x?.discord_user_id || null,
    until: x?.kind === 'muted' ? x?.until : null,
  };
}

function restrictionText(m) {
  const r = m?.author_restriction || {};
  const parts = [];
  if (r.banned) parts.push('Banned from chat');
  if (r.blocked) parts.push('Blocked in the mirror');
  if (mutedUntil(r.muted_until)) parts.push(`Muted until ${when(r.muted_until)}`);
  return parts.join(' · ') || 'None';
}

// --- what can be done -----------------------------------------------------------

/**
 * A message's actions in the contract's order: the website, the author, the
 * links out, then Delete in Discord after a separator, the one that cannot be
 * undone. `full` adds what only the drawer offers. `need` is the support tier
 * an action takes (1 when absent): below it the action stays in the menu,
 * dimmed, with the role it needs.
 */
function messageMoves(m, full) {
  if (!m) return [];
  const out = [];
  const web = isWeb(m);
  const live = m.state !== 'deleted';
  const r = m.author_restriction || {};
  const byReports = hiddenByReports(m);
  const customerId = m.customer?.id;
  if (m.state === 'visible' || byReports) out.push({ key: 'hide', label: 'Hide from the website…', icon: 'eye-off', primary: true });
  if (m.state === 'hidden') out.push({ key: 'restore', label: 'Restore to the website…', icon: 'eye', primary: !byReports, need: 2 });
  if (num(m.report_count) > 0) out.push({ key: 'dismiss', label: 'Dismiss reports…', icon: 'check', need: byReports ? 2 : 1 });
  if (web && customerId) {
    if (!r.banned) out.push({ key: 'mute', label: 'Mute author…', icon: 'volume-x' });
    if (full && mutedUntil(r.muted_until)) out.push({ key: 'unmute', label: 'Lift mute…', icon: 'rotate-ccw', need: 3 });
    if (!r.banned) out.push({ key: 'ban', label: 'Ban from chat…', icon: 'ban', need: 3 });
    if (full && r.banned) out.push({ key: 'unban', label: 'Unban…', icon: 'rotate-ccw', need: 3 });
  }
  if (!web && m.discord_user_id) {
    if (!r.blocked) out.push({ key: 'block', label: 'Block in the mirror…', icon: 'ban', need: 3 });
    else if (full) out.push({ key: 'unblock', label: 'Unblock…', icon: 'rotate-ccw', need: 3 });
  }
  if (m.jump_url && live) out.push({ key: 'discord', label: 'Open in Discord', icon: 'external-link', href: m.jump_url, external: true });
  if (web && customerId) out.push({ key: 'customer', label: 'Open customer', icon: 'user', href: customerHref(customerId) });
  if (m.jump_url && live) out.push({ key: 'delete', label: 'Delete in Discord…', icon: 'trash', danger: true, need: 2 });
  return out;
}

/** The role a support tier asks for, as `needsRole` words it. */
const TIER_LEVEL = { 2: 'tier2', 3: 'support' };

/** Why a member at `tier` cannot do a move, or nothing when they can. */
function moveReason(mv, tier) {
  const need = mv.need || 1;
  return tier >= need ? undefined : needsRole(TIER_LEVEL[need]);
}

/** Moves as `Menu` items: links stay links, a move above the tier is dimmed, and a separator goes before the danger. */
function menuItems(moves, run, tier) {
  const items = [];
  for (const mv of moves) {
    if (mv.danger && items.length) items.push({ separator: true });
    const why = mv.href ? undefined : moveReason(mv, tier);
    items.push(mv.href
      ? { label: mv.label, icon: mv.icon, href: mv.href, external: mv.external }
      : { label: mv.label, icon: mv.icon, danger: mv.danger, onClick: why ? undefined : () => run(mv.key), disabled: Boolean(why), hint: why });
  }
  return items;
}

/** The message a confirm is about, quoted as one line of plain text. */
function Quote({ m }) {
  if (!m) return null;
  const where = [m.channel_name ? `in #${m.channel_name}` : '', when(m.created_at)].filter(Boolean).join(', ');
  return html`
    <div class="mcsh-staff-cell">
      <${RowSub}>${nameOf(m)} ${where}<//>
      <blockquote class="mcsh-staff-quote" title=${excerptOf(m)}>${clip(excerptOf(m), 280) || 'No text'}</blockquote>
    </div>
  `;
}

function MuteFields({ holder, tier, who, m }) {
  const [minutes, setMinutes] = useState(holder.minutes);
  const running = mutedUntil(who.until);
  return html`
    <div class="mcsh-stack">
      <${Quote} m=${m} />
      <p>They cannot post in the chat or the forum until the mute runs out. They can still read.</p>
      ${running && html`<p class="mcsh-quiet mcsh-sm">Already muted until ${when(who.until)}. ${tier >= 3 ? 'This mute replaces it.' : 'A longer mute already running stays as it is.'}</p>`}
      <${PickField} id="chat-mute-for" label="For" value=${String(minutes)} options=${MUTES.filter((c) => !c.tier || tier >= c.tier)} onChange=${(v) => { setMinutes(Number(v)); holder.minutes = Number(v); }} />
      <${ReasonField} holder=${holder} label="Reason (optional)" placeholder="Only staff see this" />
    </div>
  `;
}

/** A ban's or a block's length and switches, written into `holder`; the reason is the confirm's own box. */
function BanFields({ holder, kind, m }) {
  const [length, setLength] = useState(holder.length);
  const [networks, setNetworks] = useState(holder.include_addresses);
  const [recent, setRecent] = useState(holder.hide_recent);
  return html`
    <div class="mcsh-stack">
      <${Quote} m=${m} />
      <p>${kind === 'ban'
        ? 'They can read the chat but cannot post from the website until the ban ends. They see the reason when they try.'
        : 'Their Discord messages stop showing on the website until the block ends. They can still talk in Discord.'}</p>
      <${PickField} id=${`chat-${kind}-for`} label="For" value=${length} options=${LENGTHS} onChange=${(v) => { setLength(v); holder.length = v; }} />
      ${kind === 'ban' && html`
        <${Checkbox}
          checked=${networks}
          onChange=${(on) => { setNetworks(on); holder.include_addresses = on; }}
          label="Also close the chat to the networks this account posted from"
          description="A new account on the same network cannot post either."
        />`}
      <${Checkbox}
        checked=${recent}
        onChange=${(on) => { setRecent(on); holder.hide_recent = on; }}
        label="Hide their messages from the last 24 hours"
      />
    </div>
  `;
}

/**
 * Every action on a message or a person: the confirm that names it, the call,
 * the toast and the reload. `run(key, message)` and `runPerson(key, person)`.
 */
function useChatActions({ confirm, tier, onDone }) {
  const [busy, setBusy] = useState('');
  const call = async (tag, request, success, failure) => {
    setBusy(tag);
    try {
      const out = await request();
      const done = typeof success === 'function' ? success(out) : success;
      if (Array.isArray(done)) showToast(done[0], done[1]);
      else if (done) showToast(done, 'success');
      onDone?.();
      return out;
    } catch (err) {
      showToast(`${failure} · ${reason(err)}`, 'error');
      return undefined;
    } finally {
      setBusy('');
    }
  };

  const runPerson = async (key, who, m = null) => {
    const name = clip(who.name, 60);
    const cid = who.customerId;
    const did = who.discordId;
    if (key === 'mute' && cid) {
      const holder = { value: '', minutes: 60 };
      const ok = await confirm({ title: `Mute ${name}?`, body: html`<${MuteFields} holder=${holder} tier=${tier} who=${who} m=${m} />`, confirmLabel: 'Mute author', danger: true, icon: 'volume-x' });
      if (!ok) return;
      call(`mute-${cid}`, () => staffApi.post(`${BASE}/customers/${cid}/mute`, { minutes: holder.minutes, reason: holder.value.trim() || null }),
        (out) => (out?.kept_longer_mute ? `${name} was already muted for longer, until ${when(out.muted_until)}` : `${name} muted until ${when(out?.muted_until)}`),
        `Could not mute ${name}`);
    } else if (key === 'unmute' && cid) {
      const ok = await confirm({ title: `Lift the mute on ${name}?`, body: html`<p>They can post in the chat and the forum again at once. Otherwise the mute runs until ${when(who.until)}.</p>`, confirmLabel: 'Lift mute', icon: 'rotate-ccw' });
      if (!ok) return;
      call(`unmute-${cid}`, () => staffApi.post(`${BASE}/customers/${cid}/mute`, { minutes: 0 }), `Mute on ${name} lifted`, `Could not lift the mute on ${name}`);
    } else if ((key === 'ban' && cid) || (key === 'block' && did)) {
      const ban = key === 'ban';
      const holder = { length: '7', include_addresses: false, hide_recent: false };
      const why = await confirm({
        title: ban ? `Ban ${name} from chat?` : `Block ${name} in the mirror?`,
        body: html`<${BanFields} holder=${holder} kind=${key} m=${m} />`,
        confirmLabel: ban ? 'Ban from chat' : 'Block in the mirror',
        danger: true,
        icon: 'ban',
        reason: { label: 'Reason', placeholder: ban ? 'They see this when they try to post' : 'Only staff see this', hint: 'At least 3 characters.' },
      });
      if (!why) return;
      if (Array.from(why).length < 3) {
        showToast(`Could not ${ban ? 'ban' : 'block'} ${name} · Give a reason of at least 3 characters`, 'error');
        return;
      }
      const days = holder.length === 'none' ? null : Number(holder.length);
      if (ban) {
        call(`ban-${cid}`, () => staffApi.post(`${BASE}/customers/${cid}/ban`, { reason: why, days, include_addresses: holder.include_addresses, hide_recent: holder.hide_recent }),
          (out) => {
            let text = `${name} banned from chat`;
            if (num(out?.addresses) > 0) text += ` with ${plural(out.addresses, 'network')}`;
            if (num(out?.hidden) > 0) text += `. ${plural(out.hidden, 'message')} hidden`;
            return text;
          },
          `Could not ban ${name}`);
      } else {
        call(`block-${did}`, () => staffApi.post(`${BASE}/discord-authors/${encodeURIComponent(did)}/block`, { reason: why, days, name: clip(who.name, 120), hide_recent: holder.hide_recent }),
          (out) => `${name} blocked in the mirror${num(out?.hidden) > 0 ? `. ${plural(out.hidden, 'message')} hidden` : ''}`,
          `Could not block ${name}`);
      }
    } else if (key === 'unban' && cid) {
      const ok = await confirm({ title: `Unban ${name}?`, body: html`<p>They can post from the website again, and so can the networks the ban covered.</p>`, confirmLabel: 'Unban', icon: 'rotate-ccw' });
      if (!ok) return;
      call(`unban-${cid}`, () => staffApi.post(`${BASE}/customers/${cid}/unban`, {}), `${name} unbanned from chat`, `Could not unban ${name}`);
    } else if (key === 'unblock' && did) {
      const ok = await confirm({ title: `Unblock ${name} in the mirror?`, body: html`<p>We mirror their Discord messages on the website again, from their next one.</p>`, confirmLabel: 'Unblock', icon: 'rotate-ccw' });
      if (!ok) return;
      call(`unblock-${did}`, () => staffApi.post(`${BASE}/discord-authors/${encodeURIComponent(did)}/unblock`, {}), `${name} unblocked in the mirror`, `Could not unblock ${name}`);
    }
  };

  const run = async (key, m) => {
    if (!m) return;
    if (['mute', 'unmute', 'ban', 'unban', 'block', 'unblock'].includes(key)) {
      runPerson(key, personOf(m, true), m);
      return;
    }
    const name = clip(nameOf(m), 60);
    const byReports = hiddenByReports(m);
    const path = `${BASE}/messages/${encodeURIComponent(m.id)}`;
    if (key === 'hide') {
      const holder = { value: '' };
      const ok = await confirm({
        title: `Hide ${name}'s message from the website?`,
        icon: 'eye-off',
        body: html`
          <div class="mcsh-stack">
            <${Quote} m=${m} />
            <p>${byReports
              ? 'Reports already took it off the website. Hiding it as staff keeps it off and closes its reports as acted on.'
              : 'It leaves the website at once and stays in Discord. Its open reports close as acted on.'}${tier < 2 ? ' Tier 2 support can restore it.' : ''}</p>
            <${ReasonField} holder=${holder} label="Reason (optional)" placeholder="Only staff see this" />
          </div>`,
        confirmLabel: 'Hide from the website',
        danger: true,
      });
      if (!ok) return;
      call(`hide-${m.id}`, () => staffApi.post(`${path}/hide`, { reason: holder.value.trim() || null, delete_in_discord: false }),
        `${name}'s message hidden from the website`, `Could not hide ${name}'s message`);
    } else if (key === 'delete') {
      const holder = { value: '' };
      const ok = await confirm({
        title: `Delete ${name}'s message in Discord?`,
        icon: 'trash',
        body: html`
          <div class="mcsh-stack">
            <${Quote} m=${m} />
            <p>We delete it in Discord and take it off the website. It cannot be undone.</p>
            ${!isWeb(m) && html`<p class="mcsh-quiet mcsh-sm">The bot needs Manage Messages to delete a Discord member's message. Without it, the message is only hidden from the website.</p>`}
            <${ReasonField} holder=${holder} label="Reason (optional)" placeholder="Only staff see this" />
          </div>`,
        confirmLabel: 'Delete in Discord',
        danger: true,
      });
      if (!ok) return;
      call(`delete-${m.id}`, () => staffApi.post(`${path}/hide`, { reason: holder.value.trim() || null, delete_in_discord: true }),
        (out) => {
          if (out?.discord === 'failed') return ['Hidden from the website. Discord did not delete it: give the bot Manage Messages.', 'warning'];
          if (out?.discord === 'deleted') return `${name}'s message deleted in Discord`;
          return `${name}'s message hidden from the website. Discord had no copy to delete.`;
        },
        `Could not delete ${name}'s message in Discord`);
    } else if (key === 'restore') {
      const ok = await confirm({
        title: `Restore ${name}'s message to the website?`,
        icon: 'eye',
        body: html`
          <div class="mcsh-stack">
            <${Quote} m=${m} />
            <p>${byReports
              ? 'It goes back on the website, its open reports are dismissed and reports never hide it again.'
              : 'It goes back on the website as it was. Reports never hide it again.'}</p>
          </div>`,
        confirmLabel: 'Restore to the website',
      });
      if (!ok) return;
      call(`restore-${m.id}`, () => staffApi.post(`${path}/restore`, {}), `${name}'s message restored to the website`, `Could not restore ${name}'s message`);
    } else if (key === 'dismiss') {
      const open = num(m.report_count);
      const holder = { value: '' };
      const ok = await confirm({
        title: `Dismiss the reports on ${name}'s message?`,
        icon: 'check',
        body: html`
          <div class="mcsh-stack">
            <${Quote} m=${m} />
            <p>${byReports
              ? 'Reports hid it, so dismissing them also puts it back on the website.'
              : `It stays as it is and ${open === 1 ? 'its open report closes' : `its ${countText(open)} open reports close`}.`}</p>
            <${ReasonField} holder=${holder} label="Note (optional)" placeholder="Only staff see this" />
          </div>`,
        confirmLabel: 'Dismiss reports',
      });
      if (!ok) return;
      call(`dismiss-${m.id}`, () => staffApi.post(`${path}/reports/dismiss`, { note: holder.value.trim() || null }),
        (out) => `${plural(out?.dismissed ?? open, 'report')} dismissed on ${name}'s message${out?.restored ? '. It is back on the website' : ''}`,
        `Could not dismiss the reports on ${name}'s message`);
    }
  };

  return { busy, run, runPerson };
}

// --- cells ------------------------------------------------------------------------

function MessageCell({ m }) {
  const name = nameOf(m);
  const text = excerptOf(m);
  return html`
    <span class="mcsh-staff-cell">
      <span class="mcsh-staff-inline">
        <${RowTitle} title=${name}>${name}<//>
        ${m.author_badge === 'staff' && html`<${StatusPill} status="live" label="Staff" size="sm" />`}
        ${isWeb(m) && html`<${StatusPill} status="info" label="Website" size="sm" dot=${false} />`}
      </span>
      <${RowSub} title=${text}>${text || 'No text'}<//>
    </span>
  `;
}

function StatePill({ m }) {
  const pill = STATE_PILL[m?.state] || STATE_PILL.visible;
  return html`<${StatusPill} status=${pill.status} label=${pill.label} size="sm" />`;
}

function StateCell({ m }) {
  const open = num(m.report_count);
  return html`
    <span class="mcsh-staff-cell">
      <${StatePill} m=${m} />
      ${open > 0 && html`<${RowSub} class="mcsh-staff-late">${plural(open, 'report')}<//>`}
    </span>
  `;
}

/** A channel in a cell: Discord allows 100 characters, so the cell keeps 28 and the tooltip has the rest. */
function ChannelText({ m }) {
  const name = channelOf(m);
  return html`<span class="mcsh-staff-nowrap" title=${name}>${clip(name, 28)}</span>`;
}

function Ago({ value }) {
  return html`<span class="mcsh-staff-nowrap" title=${when(value)}>${ago(value)}</span>`;
}

// --- messages ---------------------------------------------------------------------

function messageQuery(filters, extra = {}) {
  const p = new URLSearchParams();
  if (filters.q) p.set('q', filters.q);
  if (filters.channel) p.set('channel_id', filters.channel);
  if (filters.source !== 'all') p.set('source', filters.source);
  if (filters.state !== 'all') p.set('state', filters.state);
  if (extra.before) p.set('before_id', String(extra.before));
  p.set('limit', String(extra.limit || PAGE));
  return p.toString();
}

/** The newest `want` messages, in pages of up to 100, so a refresh keeps what "Load older" added. */
async function fetchWindow(filters, want) {
  const items = [];
  const seen = new Set();
  let more = true;
  let before = null;
  let channels = null;
  while (items.length < want && more) {
    const out = await staffApi.get(`${BASE}/messages?${messageQuery(filters, { before, limit: Math.min(100, want - items.length) })}`);
    const page = list(out?.items);
    if (!channels && Array.isArray(out?.channels)) channels = out.channels;
    for (const m of page) {
      if (m && !seen.has(m.id)) { seen.add(m.id); items.push(m); }
    }
    more = Boolean(out?.has_more) && page.length > 0;
    before = page.length ? page[page.length - 1].id : before;
  }
  return { items, more, channels };
}

const MESSAGE_FILTERS = { q: '', channel: '', source: 'all', state: 'all' };

function MessagesTab({ tier, version, actions, onOpen, onTick, onLoaded }) {
  const { filters: raw, update, reset, isFiltered } = useUrlFilters(MESSAGE_FILTERS);
  const filters = {
    q: Array.from(String(raw.q || '')).length >= 2 ? String(raw.q).slice(0, 100) : '',
    channel: /^\d{1,32}$/.test(raw.channel || '') ? raw.channel : '',
    source: SOURCE_OPTIONS.some((o) => o.value === raw.source) ? raw.source : 'all',
    state: STATE_OPTIONS.some((o) => o.value === raw.state) ? raw.state : 'all',
  };
  const key = JSON.stringify(filters);
  const [text, setText] = useState(filters.q);
  useEffect(() => setText(filters.q), [filters.q]);
  const [shown, setShown] = useState({ key: '', rows: [], more: false });
  const [channels, setChannels] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [older, setOlder] = useState(false);
  const [tick, setTick] = useState(0);
  const shownRef = useRef(shown);
  shownRef.current = shown;

  useEffect(() => {
    let live = true;
    const now = shownRef.current;
    const want = now.key === key ? Math.max(PAGE, now.rows.length) : PAGE;
    setLoading(true);
    setError('');
    fetchWindow(filters, want)
      .then((out) => {
        if (!live) return;
        setShown({ key, rows: out.items, more: out.more });
        if (out.channels) setChannels(out.channels);
        onLoaded?.();
      })
      .catch((err) => { if (live) setError(reason(err)); })
      .finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, [key, version, tick]);

  const filtered = Boolean(filters.q || filters.channel) || filters.source !== 'all' || filters.state !== 'all';
  const rows = shown.key === key ? shown.rows : [];

  // The first page with no filter follows the chat; an open dialog or drawer
  // holds it still, since a refresh under one moves its focus.
  const idle = useRef(false);
  idle.current = !filtered && shown.key === key && rows.length <= PAGE && !loading && !older && !actions.busy;
  const tickRef = useRef(onTick);
  tickRef.current = onTick;
  useEffect(() => {
    const id = setInterval(() => {
      if (!idle.current || document.hidden) return;
      if (document.querySelector('[role="dialog"]')) return;
      setTick((n) => n + 1);
      tickRef.current?.();
    }, REFRESH_MS);
    return () => clearInterval(id);
  }, []);

  const loadOlder = async () => {
    const last = rows[rows.length - 1];
    if (!last) return;
    setOlder(true);
    try {
      const out = await staffApi.get(`${BASE}/messages?${messageQuery(filters, { before: last.id, limit: PAGE })}`);
      setShown((cur) => {
        if (cur.key !== key) return cur;
        const seen = new Set(cur.rows.map((m) => m.id));
        return { key, rows: [...cur.rows, ...list(out?.items).filter((m) => m && !seen.has(m.id))], more: Boolean(out?.has_more) };
      });
    } catch (err) {
      showToast(`Could not load older messages · ${reason(err)}`, 'error');
    } finally {
      setOlder(false);
    }
  };

  const search = (value) => {
    const needle = String(value || '').trim();
    if (needle && Array.from(needle).length < 2) {
      showToast('Could not search the messages · Type at least 2 characters', 'error');
      return;
    }
    update({ q: Array.from(needle).slice(0, 100).join('') });
  };

  const channelOptions = [{ value: '', label: 'All channels' }, ...list(channels).map((c) => ({ value: String(c.channel_id), label: `#${clip(c.name || c.channel_id, 40)}` }))];
  if (filters.channel && !channelOptions.some((o) => o.value === filters.channel)) channelOptions.push({ value: filters.channel, label: channels ? 'Unknown channel' : 'This channel' });
  const chips = [
    filters.q && { key: 'q', label: `“${clip(filters.q, 30)}”`, onRemove: () => update({ q: '' }) },
    filters.channel && { key: 'channel', label: channelOptions.find((o) => o.value === filters.channel)?.label || 'Channel', onRemove: () => update({ channel: '' }) },
    filters.state !== 'all' && { key: 'state', label: STATE_OPTIONS.find((o) => o.value === filters.state)?.label, onRemove: () => update({ state: 'all' }) },
  ].filter(Boolean);

  return html`
    <${Panel} flush=${true}>
      <${Toolbar}
        active=${chips}
        onReset=${isFiltered ? reset : undefined}
        count=${shown.key === key ? rows.length : undefined}
        countLabel=${rows.length === 1 ? 'message' : 'messages'}
      >
        <${SearchField} size="sm" maxlength=${100} value=${text} onChange=${setText} onSubmit=${search} ariaLabel="Search the messages" placeholder="Text or author" />
        <div class="mcsh-staff-toolbar__picks">
          <${Segmented} ariaLabel="Where it was sent from" value=${filters.source} onChange=${(v) => update({ source: v })} options=${SOURCE_OPTIONS} />
          <${Select} value=${filters.channel} options=${channelOptions} onChange=${(v) => update({ channel: v })} aria-label="Channel" class="mcsh-staff-pick" />
          <${Select} value=${filters.state} options=${STATE_OPTIONS} onChange=${(v) => update({ state: v })} aria-label="State" class="mcsh-staff-pick" />
        </div>
      <//>
      ${error && html`<${LoadError} message=${`Could not load the messages · ${error}`} onRetry=${() => setTick((n) => n + 1)} />`}
      <${DataTable}
        loading=${loading}
        rows=${rows}
        rowKey=${(m) => m.id}
        onRow=${(m) => onOpen(m.id)}
        keyboard=${true}
        stack=${true}
        emptyIcon="message-square"
        emptyTitle=${filtered ? 'No messages match these filters' : 'No messages yet'}
        emptyBody=${filtered ? 'Try another channel, state or search.' : 'Messages from Discord and the website show here as they arrive.'}
        emptyAction=${filtered && html`<${Button} size="sm" onClick=${reset}>Clear filters<//>`}
        columns=${[
          { key: 'message', label: 'Message', fill: true, render: (m) => html`<${MessageCell} m=${m} />` },
          { key: 'channel', label: 'Channel', hideBelow: 'md', class: 'mcsh-staff-nowrap', render: (m) => html`<${ChannelText} m=${m} />` },
          { key: 'status', label: 'Status', class: 'mcsh-staff-nowrap', render: (m) => html`<${StateCell} m=${m} />` },
          { key: 'when', label: 'When', class: 'mcsh-staff-nowrap', render: (m) => html`<${Ago} value=${m.created_at} />` },
          { key: 'actions', label: '', interactive: true, shrink: true, render: (m) => {
            const moves = messageMoves(m, false);
            return moves.length ? html`<${Menu} ariaLabel=${`Actions for ${clip(nameOf(m), 40)}'s message`} disabled=${Boolean(actions.busy)} items=${menuItems(moves, (k) => actions.run(k, m), tier)} />` : null;
          } },
        ]}
        footer=${rows.length > 0 && shown.more && html`
          <${Button} size="sm" icon="chevron-down" loading=${older} disabled=${loading} onClick=${loadOlder}>Load older<//>`}
      />
    <//>
  `;
}

// --- one message ------------------------------------------------------------------

function StateNotice({ m, tier }) {
  if (m.state === 'deleted') {
    const by = m.deleted_by === 'author' ? 'Its author deleted it.' : m.deleted_by === 'staff' ? 'Staff deleted it in Discord.' : 'It was deleted in Discord.';
    return html`<${Callout} tone="info" icon="trash" compact=${true}>${by} Staff still see it here; the website does not show it, and it cannot come back.<//>`;
  }
  if (hiddenByReports(m)) {
    return html`<${Callout} tone="warn" icon="flag" compact=${true}>Reports took it off the website until staff look. ${tier >= 2 ? 'Restore it, or hide it to keep it off.' : 'Hide it to keep it off; Tier 2 support can restore it.'}<//>`;
  }
  if (m.state === 'hidden') {
    const by = m.hidden?.by?.name ? `${m.hidden.by.name} hid it` : 'Staff hid it';
    return html`<${Callout} tone="warn" icon="eye-off" compact=${true}>${by} from the website. It is still in Discord.<//>`;
  }
  return null;
}

function ReplyLine({ reply, onOpen }) {
  if (!reply) return null;
  if (reply.missing || !reply.id) return html`<p class="mcsh-quiet mcsh-sm">A reply to a message that is no longer here</p>`;
  const excerpt = plainChatText(reply.excerpt);
  return html`
    <div class="mcsh-staff-cell">
      <${RowSub}>Replying to <${Button} variant="quiet" size="sm" onClick=${() => onOpen(reply.id)}>${reply.author_name || 'a message'}<//><//>
      ${excerpt && html`<blockquote class="mcsh-staff-quote">${clip(excerpt, 280)}</blockquote>`}
    </div>
  `;
}

function hiddenText(hidden) {
  if (!hidden) return '';
  const by = hidden.source === 'reports' ? 'By reports' : hidden.by?.name ? `By ${hidden.by.name}` : 'By staff';
  return hidden.at ? `${by}, ${when(hidden.at)}` : by;
}

function MessageDetail({ m, tier, onOpen }) {
  const web = isWeb(m);
  const name = nameOf(m);
  const files = list(m.attachments);
  const reports = list(m.reports);
  const recent = list(m.recent_by_author);
  const open = reports.filter((r) => r?.status === 'open').length;
  const body = String(m.body ?? '').trim();
  const facts = [
    { label: 'Author', value: html`<span class="mcsh-staff-inline">${name}${m.author_badge === 'staff' && html`<${StatusPill} status="live" label="Staff" size="sm" />`}</span>` },
    { label: 'Source', value: web ? 'Website' : 'Discord' },
    { label: 'Channel', value: channelOf(m) },
    { label: 'Sent', value: when(m.created_at) },
    m.edited_at && { label: 'Edited', value: when(m.edited_at) },
    { label: 'State', value: html`<${StatePill} m=${m} />` },
    m.hidden && { label: 'Hidden', value: hiddenText(m.hidden) },
    m.hidden?.reason && { label: 'Why', value: m.hidden.reason },
    m.deleted_at && { label: 'Deleted', value: `${DELETED_BY[m.deleted_by] || 'Deleted'}, ${when(m.deleted_at)}` },
    web && m.customer?.id && { label: 'Customer', value: html`<${Link} href=${customerHref(m.customer.id)} class="mcsh-staff-link">${m.customer.email || m.customer.handle || `Customer ${m.customer.id}`}<//>` },
    !web && m.discord_user_id && { label: 'Discord user ID', value: m.discord_user_id, mono: true, copy: true },
    web && num(m.same_address_accounts) > 0 && { label: 'Same network', value: `${plural(m.same_address_accounts, 'other account')} posted from this network in the last 30 days` },
    { label: 'Restrictions', value: restrictionText(m) },
  ].filter(Boolean);
  return html`
    <div class="mcsh-stack">
      <${StateNotice} m=${m} tier=${tier} />
      <${ReplyLine} reply=${m.reply} onOpen=${onOpen} />
      ${body
        ? html`<div class="mcsh-staff-chat-text">${renderChatMarkup(m.body, { prefix: 'mcsh-cchat-md', mentions: m.mentions || {} })}</div>`
        : !files.length && html`<p class="mcsh-quiet mcsh-sm">No text</p>`}
      ${files.length > 0 && html`
        <div class="mcsh-staff-tags">
          ${files.map((a, i) => html`<span key=${i} class="mcsh-staff-tag" title=${a?.name || ''}>${ATTACHMENT_WORDS[a?.kind] || 'File'}: ${a?.name || 'unnamed'}</span>`)}
        </div>`}
      <${Facts} items=${facts} cols=${2} />
      <${Panel} icon="flag" title="Reports" subtitle=${reports.length ? `${plural(open, 'open report')}${reports.length > open ? `, ${countText(reports.length - open)} closed` : ''}` : 'Nobody has reported it'} flush=${true}>
        ${reports.length > 0 && html`
          <${DataTable}
            rows=${reports}
            rowKey=${(r) => r.id}
            stack=${false}
            columns=${[
              { key: 'reason', label: 'Reason', fill: true, render: (r) => html`
                <span class="mcsh-staff-cell">
                  <${RowTitle}>${reasonLabel(r.reason)}<//>
                  ${r.note && html`<${RowSub} title=${r.note}>${r.note}<//>`}
                </span>` },
              { key: 'reporter', label: 'Reporter', hideBelow: 'md', render: (r) => (r.reporter?.id
                ? html`<${Link} href=${customerHref(r.reporter.id)} class="mcsh-staff-link">${r.reporter.handle || `Customer ${r.reporter.id}`}<//>`
                : '—') },
              { key: 'when', label: 'When', class: 'mcsh-staff-nowrap', render: (r) => html`<${Ago} value=${r.created_at} />` },
              { key: 'status', label: 'Status', render: (r) => html`<${StatusPill} status=${r.status} label=${REPORT_STATUS[r.status]} size="sm" />` },
            ]}
          />`}
      <//>
      <${Panel} icon="history" title="Their recent messages" subtitle=${recent.length ? `The last ${plural(recent.length, 'message')}, newest first` : 'Nothing else from them'} flush=${true}>
        ${recent.length > 0 && html`
          <${DataTable}
            rows=${recent}
            rowKey=${(x) => x.id}
            onRow=${(x) => onOpen(x.id)}
            stack=${false}
            columns=${[
              { key: 'message', label: 'Message', fill: true, render: (x) => html`<${RowSub} title=${excerptOf(x)}>${excerptOf(x) || 'No text'}<//>` },
              { key: 'channel', label: 'Channel', hideBelow: 'md', class: 'mcsh-staff-nowrap', render: (x) => html`<${ChannelText} m=${x} />` },
              { key: 'state', label: 'State', render: (x) => html`<${StatePill} m=${x} />` },
              { key: 'when', label: 'When', class: 'mcsh-staff-nowrap', render: (x) => html`<${Ago} value=${x.created_at} />` },
            ]}
          />`}
      <//>
    </div>
  `;
}

function MessageDrawer({ id, tier, version, actions, onOpen, onClose }) {
  const load = useLoad(() => staffApi.get(`${BASE}/messages/${encodeURIComponent(id)}`), [id, version]);
  const m = load.data && String(load.data.id) === String(id) ? load.data : null;
  const moves = messageMoves(m, true);
  const primary = moves.find((mv) => mv.primary);
  const rest = moves.filter((mv) => mv !== primary);
  const footer = m && moves.length ? html`
    <span class="mcsh-staff-inline">
      ${primary && html`<${Button} variant="accent" icon=${primary.icon} disabled=${Boolean(actions.busy)} disabledReason=${moveReason(primary, tier)} onClick=${() => actions.run(primary.key, m)}>${primary.label}<//>`}
      ${rest.length > 0 && html`<${Menu} label="More actions" disabled=${Boolean(actions.busy)} items=${menuItems(rest, (k) => actions.run(k, m), tier)} />`}
    </span>` : null;
  return html`
    <${Drawer}
      size="lg"
      icon="message-square"
      title=${m ? `Message from ${clip(nameOf(m), 60)}` : 'Message'}
      subtitle=${m ? `${channelOf(m)} · ${when(m.created_at)}` : undefined}
      busy=${Boolean(actions.busy)}
      onClose=${onClose}
      footer=${footer}
    >
      ${m
        ? html`<${MessageDetail} m=${m} tier=${tier} onOpen=${onOpen} />`
        : load.error
          ? html`<${LoadError} message=${`Could not load the message · ${load.error}`} onRetry=${load.reload} />`
          : html`<${SkeletonRows} rows=${5} panel=${false} />`}
    <//>
  `;
}

// --- reports ----------------------------------------------------------------------

function GroupPill({ g }) {
  if (num(g.open_count) <= 0) return html`<${StatusPill} status="resolved" label="Resolved" size="sm" />`;
  return hiddenByReports(g.message)
    ? html`<${StatusPill} status="held" label="Hidden by reports" size="sm" />`
    : html`<${StatusPill} status="open" label="Open" size="sm" />`;
}

function reportMoves(g) {
  const m = g?.message;
  if (!m) return [];
  if (num(g.open_count) <= 0) return [{ key: 'open', label: 'Open message', icon: 'message-square' }];
  const moves = messageMoves(m, false).filter((mv) => ['hide', 'restore', 'dismiss', 'mute', 'ban', 'block'].includes(mv.key));
  return [...moves, { key: 'open', label: 'Open message', icon: 'message-square' }];
}

function ReportsTab({ tier, version, actions, onOpen, onLoaded }) {
  const { filters, update } = useUrlFilters({ status: 'open', page: 1 });
  const status = ['open', 'resolved', 'all'].includes(filters.status) ? filters.status : 'open';
  const page = Math.max(1, Number(filters.page) || 1);
  const load = useLoad(() => staffApi.get(`${BASE}/reports?status=${status}&page=${page}&page_size=${REPORT_PAGE}`), [status, page, version]);
  const data = load.data && load.data.status === status ? load.data : null;
  useArrived(data, onLoaded);
  const rows = list(data?.items).filter((g) => g?.message);
  const total = num(data?.total);
  const size = num(data?.page_size) || REPORT_PAGE;
  const empty = status === 'open'
    ? { title: 'Nothing is waiting for a look', body: 'Reports land here when a reader flags a message in the chat.' }
    : status === 'resolved' ? { title: 'No resolved reports' } : { title: 'Nobody has reported a message yet' };
  return html`
    <${Panel} flush=${true}>
      <${Toolbar} count=${data ? total : undefined} countLabel=${total === 1 ? 'message' : 'messages'}>
        <${Segmented} ariaLabel="Which reports" value=${status} onChange=${(v) => update({ status: v })}
          options=${[{ value: 'open', label: 'Open' }, { value: 'resolved', label: 'Resolved' }, { value: 'all', label: 'All' }]} />
      <//>
      ${load.error && html`<${LoadError} message=${`Could not load the reports · ${load.error}`} onRetry=${load.reload} />`}
      <${DataTable}
        loading=${load.loading && !data}
        rows=${rows}
        rowKey=${(g) => g.message.id}
        onRow=${(g) => onOpen(g.message.id)}
        keyboard=${true}
        stack=${true}
        emptyIcon=${status === 'open' ? 'check-circle' : 'flag'}
        emptyTitle=${empty.title}
        emptyBody=${empty.body}
        pagination=${data && total > size ? { offset: (page - 1) * size, limit: size, total, onPageChange: (offset) => update({ page: Math.floor(offset / size) + 1 }) } : undefined}
        columns=${[
          { key: 'message', label: 'Message', fill: true, render: (g) => html`<${MessageCell} m=${g.message} />` },
          { key: 'reasons', label: 'Reasons', hideBelow: 'md', render: (g) => html`<${RowSub} title=${reasonsText(g.reasons, true)}>${reasonsText(g.reasons) || '—'}<//>` },
          { key: 'open', label: 'Open', align: 'num', render: (g) => countText(num(g.open_count)) },
          { key: 'first', label: 'First reported', hideBelow: 'lg', class: 'mcsh-staff-nowrap', render: (g) => html`<${Ago} value=${g.first_reported_at} />` },
          { key: 'status', label: 'Status', class: 'mcsh-staff-nowrap', render: (g) => html`<${GroupPill} g=${g} />` },
          { key: 'actions', label: '', interactive: true, shrink: true, render: (g) => html`
            <${Menu} ariaLabel=${`Actions for the reports on ${clip(nameOf(g.message), 40)}'s message`} disabled=${Boolean(actions.busy)}
              items=${menuItems(reportMoves(g), (k) => (k === 'open' ? onOpen(g.message.id) : actions.run(k, g.message)), tier)} />` },
        ]}
      />
    <//>
  `;
}

// --- muted and banned -------------------------------------------------------------

const LIFT = {
  muted: { key: 'unmute', label: 'Lift mute…' },
  banned: { key: 'unban', label: 'Unban…' },
  blocked: { key: 'unblock', label: 'Unblock…' },
};

function RestrictionsTab({ tier, version, actions, summary, onLoaded }) {
  const { filters, update } = useUrlFilters({ kind: 'all', who: '' });
  const kind = ['all', 'muted', 'banned', 'blocked'].includes(filters.kind) ? filters.kind : 'all';
  const needle = String(filters.who || '').slice(0, 100);
  const [text, setText] = useState(needle);
  useEffect(() => setText(needle), [needle]);
  const load = useLoad(() => staffApi.get(`${BASE}/restrictions?kind=${kind}${needle ? `&q=${encodeURIComponent(needle)}` : ''}`), [kind, needle, version]);
  useArrived(load.data, onLoaded);
  const rows = list(load.data?.items);
  const n = (key) => (summary && summary[key] != null ? num(summary[key]) : undefined);
  const all = summary ? num(summary.muted) + num(summary.banned) + num(summary.blocked) : undefined;
  const columns = [
    { key: 'who', label: 'Who', fill: true, render: (x) => {
      const who = personOf(x, false).name;
      return html`
        <span class="mcsh-staff-cell">
          <${RowTitle} href=${x.customer?.id ? customerHref(x.customer.id) : undefined} title=${who}>${who}<//>
          ${x.customer?.id
            ? (x.customer.email && x.customer.email !== who) && html`<${RowSub}>${x.customer.email}<//>`
            : x.discord_user_id && html`<${RowSub} mono=${true} title=${`Discord user ID ${x.discord_user_id}`}>Discord ${x.discord_user_id}<//>`}
        </span>`;
    } },
    { key: 'what', label: 'What', render: (x) => {
      const pill = KIND_PILL[x.kind] || { status: x.kind, label: x.kind };
      return html`
        <span class="mcsh-staff-cell">
          <${StatusPill} status=${pill.status} label=${pill.label} size="sm" />
          ${num(x.addresses) > 0 && html`<${RowSub}>${plural(x.addresses, 'network')}<//>`}
        </span>`;
    } },
    { key: 'why', label: 'Why', hideBelow: 'md', render: (x) => (x.reason ? html`<span class="mcsh-staff-nowrap" title=${x.reason}>${clip(x.reason, 40)}</span>` : '—') },
    { key: 'since', label: 'Since', hideBelow: 'lg', class: 'mcsh-staff-nowrap', render: (x) => (x.since ? html`<${Ago} value=${x.since} />` : '—') },
    { key: 'until', label: 'Until', class: 'mcsh-staff-nowrap', render: (x) => (x.until ? html`<span title=${when(x.until)}>${dateOnly(x.until)}</span>` : 'No end') },
    { key: 'by', label: 'By', hideBelow: 'lg', render: (x) => (x.by?.name ? html`<span class="mcsh-staff-nowrap" title=${x.by.name}>${clip(x.by.name, 22)}</span>` : '—') },
  ];
  columns.push({ key: 'actions', label: '', interactive: true, shrink: true, render: (x) => {
    const lift = LIFT[x.kind];
    const who = personOf(x, false);
    if (!lift || !(x.kind === 'blocked' ? who.discordId : who.customerId)) return null;
    const item = tier >= 3
      ? { label: lift.label, icon: 'rotate-ccw', onClick: () => actions.runPerson(lift.key, who) }
      : { label: lift.label, icon: 'rotate-ccw', disabled: true, hint: needsRole('support') };
    return html`<${Menu} ariaLabel=${`Actions for ${clip(who.name, 40)}`} disabled=${Boolean(actions.busy)} items=${[item]} />`;
  } });
  const empty = needle ? 'Nobody matches this search' : { all: 'Nobody is muted, banned or blocked', muted: 'Nobody is muted', banned: 'Nobody is banned', blocked: 'Nobody is blocked in the mirror' }[kind];
  return html`
    <div class="mcsh-stack">
      <${Panel} flush=${true}>
        <${Toolbar}
          count=${load.data ? rows.length : undefined}
          countLabel=${rows.length === 1 ? 'person' : 'people'}
          active=${needle ? [{ key: 'who', label: `“${clip(needle, 30)}”`, onRemove: () => update({ who: '' }) }] : []}
        >
          <${SearchField} size="sm" maxlength=${100} value=${text} onChange=${setText} onSubmit=${(v) => update({ who: String(v || '').trim() })} ariaLabel="Search who the chat is closed to" placeholder="Name, email or Discord user ID" />
          <${Segmented}
            ariaLabel="Which restrictions"
            value=${kind}
            onChange=${(v) => update({ kind: v })}
            options=${[{ value: 'all', label: 'All', count: all }, { value: 'muted', label: 'Muted', count: n('muted') }, { value: 'banned', label: 'Banned', count: n('banned') }, { value: 'blocked', label: 'Blocked', count: n('blocked') }]}
          />
        <//>
        ${load.error && html`<${LoadError} message=${`Could not load who is muted and banned · ${load.error}`} onRetry=${load.reload} />`}
        <${DataTable}
          loading=${load.loading && !load.data}
          rows=${rows}
          rowKey=${(x) => `${x.kind}:${x.ban_id ?? x.customer?.id ?? x.discord_user_id ?? x.name}`}
          stack=${true}
          emptyIcon="volume-x"
          emptyTitle=${empty}
          emptyBody=${needle ? 'Names, email addresses and Discord user IDs are matched.' : 'A mute, a ban or a block from a message shows here until it ends.'}
          rowHref=${(x) => (x.customer?.id ? customerHref(x.customer.id) : undefined)}
          columns=${columns}
        />
      <//>
    </div>
  `;
}

// --- settings ---------------------------------------------------------------------

const LIMIT_FIELDS = [
  { key: 'slowmode_seconds', kind: 'int', min: 3, max: 3600, label: 'Slow mode, in seconds', hint: 'One message from the website per account this often, unless its channel has its own below.' },
  { key: 'min_account_age_minutes', kind: 'int', min: 0, max: 43200, label: 'New account wait, in minutes', hint: 'A new account waits this long before its first message or report. 0 lets it post at once.' },
  { key: 'require_verified_email', kind: 'bool', label: 'Require a verified email', hint: 'Only accounts with a verified email address post or report.' },
];

const LINK_FIELDS = [
  { key: 'links', kind: 'pick', fallback: 'trusted', label: 'Links in messages from the website', options: [
    { value: 'any', label: 'Any site' },
    { value: 'trusted', label: 'Our own sites and the trusted sites' },
    { value: 'none', label: 'No links' },
  ] },
  { key: 'trusted_domains', kind: 'sites', max: 50, label: 'Trusted sites', hint: 'Up to 50. A site allows its subdomains too.' },
];

const REPORT_FIELDS = [
  { key: 'report_hide_threshold', kind: 'int', min: 0, max: 20, label: 'Hide a message after this many reports', hint: 'When this many different customers report a message, it leaves the website until staff look. 0 never hides.' },
];

const MIRROR_FIELDS = [
  { key: 'hide_bot_commands', kind: 'bool', label: 'Hide bot commands', hint: 'A Discord message that starts with / or ! and a word, such as /verify 1234, does not show on the website.' },
  { key: 'delete_filtered', kind: 'bool', label: 'Delete refused messages in Discord', hint: 'The bot also deletes in Discord what the filter keeps off the website. It needs Manage Messages.' },
];

const RULE_FIELDS = [
  { key: 'rules', kind: 'text', max: 1000, label: 'Rules', hint: 'Shown above the message box on the website.' },
];

function toDraft(field, value) {
  if (field.kind === 'int') return value == null ? '' : String(value);
  if (field.kind === 'bool') return Boolean(value);
  if (field.kind === 'pick') return value == null || value === '' ? field.fallback : String(value);
  if (field.kind === 'sites') return list(value).map(String);
  return value == null ? '' : String(value);
}

function fromDraft(field, draft) {
  if (field.kind === 'int') return Number(String(draft).trim());
  if (field.kind === 'text') return String(draft).trim();
  return draft;
}

function sameValue(field, draft, value) {
  const was = toDraft(field, value);
  if (field.kind === 'sites') return JSON.stringify(draft) === JSON.stringify(was);
  if (field.kind === 'int') return String(draft).trim() === was;
  return draft === was;
}

function problem(field, draft) {
  if (field.kind === 'int') {
    const text = String(draft).trim();
    const n = Number(text);
    return /^\d+$/.test(text) && n >= field.min && n <= field.max ? '' : `Enter a whole number from ${countText(field.min)} to ${countText(field.max)}.`;
  }
  if (field.kind === 'sites') return draft.length > field.max ? `Keep it to ${field.max} sites.` : '';
  if (field.kind === 'text') return Array.from(String(draft)).length > field.max ? `Keep it to ${countText(field.max)} characters.` : '';
  return '';
}

/** A hostname from whatever was pasted: no scheme, path, port or leading wildcard. */
function hostOf(raw) {
  const text = String(raw || '').trim().toLowerCase()
    .replace(/^[a-z][a-z0-9+.-]*:\/\//, '')
    .replace(/[/?#].*$/, '')
    .replace(/:\d+$/, '')
    .replace(/^\*\./, '')
    .replace(/^www\./, '')
    .replace(/\.$/, '');
  return /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,62}$/.test(text) ? text : '';
}

function TrustedSites({ id, sites, max, disabled, onChange }) {
  const [entry, setEntry] = useState('');
  const [error, setError] = useState('');
  const add = () => {
    const host = hostOf(entry);
    if (!host) { setError('Type a site such as example.com.'); return; }
    if (sites.includes(host)) { setEntry(''); setError(''); return; }
    if (sites.length >= max) { setError(`Keep it to ${max} sites.`); return; }
    onChange([...sites, host]);
    setEntry('');
    setError('');
  };
  return html`
    <div class="mcsh-stack">
      ${sites.length
        ? html`
          <div class="mcsh-staff-tags">
            ${sites.map((site) => html`
              <span key=${site} class="mcsh-staff-tag" title=${site}>
                ${site}
                ${!disabled && html`<${IconButton} icon="x" size="sm" label=${`Remove ${site}`} onClick=${() => onChange(sites.filter((s) => s !== site))} />`}
              </span>`)}
          </div>`
        : html`<p class="mcsh-quiet mcsh-sm">No trusted sites. Our own sites are always allowed.</p>`}
      ${!disabled && html`
        <span class="mcsh-staff-inline">
          <${TextInput} id=${id} size="sm" maxlength=${253} placeholder="example.com" aria-label="A site to trust" value=${entry}
            onChange=${(v) => { setEntry(v); setError(''); }}
            onKeyDown=${(e) => { if (e.key === 'Enter') { e.preventDefault(); add(); } }} />
          <${Button} size="sm" icon="plus" disabled=${!entry.trim()} onClick=${add}>Add site<//>
        </span>`}
      ${error && html`<p class="mcsh-hint mcsh-staff-late">${error}</p>`}
    </div>
  `;
}

function SettingField({ field, value, error, disabled, onChange }) {
  const id = `chat-${field.key}`;
  if (field.kind === 'bool') return html`<${Toggle} id=${id} checked=${value} disabled=${disabled} onChange=${onChange} label=${field.label} description=${field.hint} />`;
  if (field.kind === 'pick') return html`<${PickField} id=${id} label=${field.label} value=${value} options=${field.options} disabled=${disabled} onChange=${onChange} />`;
  if (field.kind === 'sites') {
    return html`
      <${Field} label=${field.label} hint=${field.hint} error=${error} id=${`${id}-entry`}>
        <${TrustedSites} id=${`${id}-entry`} sites=${value} max=${field.max} disabled=${disabled} onChange=${onChange} />
      <//>`;
  }
  if (field.kind === 'text') {
    return html`
      <${Field} label=${field.label} hint=${`${field.hint} ${countText(Array.from(value).length)} of ${countText(field.max)} characters.`} error=${error} id=${id}>
        <${TextArea} id=${id} rows=${4} maxlength=${field.max} value=${value} disabled=${disabled} onChange=${onChange} />
      <//>`;
  }
  return html`
    <${Field} label=${field.label} hint=${field.hint} error=${error} id=${id}>
      <${TextInput} id=${id} type="number" min=${field.min} max=${field.max} step="1" value=${value} disabled=${disabled} invalid=${Boolean(error)} onChange=${onChange} />
    <//>
  `;
}

/** One panel of settings, saved on its own: only its changed keys go to the API. */
function SettingsCard({ icon, title, subtitle, noun, fields, values, admin, onSaved }) {
  const initial = () => Object.fromEntries(fields.map((f) => [f.key, toDraft(f, values[f.key])]));
  const [draft, setDraft] = useState(initial);
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState('');
  const changed = fields.filter((f) => !sameValue(f, draft[f.key], values[f.key]));
  const invalid = changed.some((f) => problem(f, draft[f.key]));
  const set = (key, value) => {
    setDraft((d) => ({ ...d, [key]: value }));
    setFailure('');
  };
  const save = async (e) => {
    e?.preventDefault();
    if (!admin || !changed.length || invalid || saving) return;
    setSaving(true);
    setFailure('');
    try {
      const out = await staffApi.put(`${BASE}/settings`, Object.fromEntries(changed.map((f) => [f.key, fromDraft(f, draft[f.key])])));
      showToast(`Chat ${noun} saved`, 'success');
      onSaved(out);
    } catch (err) {
      setFailure(`Could not save the chat ${noun} · ${reason(err)}`);
    } finally {
      setSaving(false);
    }
  };
  const footer = admin
    ? changed.length > 0 && html`
      <span class="mcsh-staff-inline">
        <${Button} size="sm" variant="quiet" disabled=${saving} onClick=${() => { setDraft(initial()); setFailure(''); }}>Discard changes<//>
        <${Button} size="sm" variant="accent" icon="check" loading=${saving} disabled=${invalid} onClick=${save}>Save ${noun}<//>
      </span>`
    : html`<${Button} size="sm" variant="accent" icon="check" disabledReason=${needsRole('admin')}>Save ${noun}<//>`;
  return html`
    <${Panel} icon=${icon} title=${title} subtitle=${subtitle} footer=${footer}>
      <form class="mcsh-stack" onSubmit=${save}>
        ${fields.map((f) => html`
          <${SettingField}
            key=${f.key}
            field=${f}
            value=${draft[f.key]}
            error=${changed.includes(f) ? problem(f, draft[f.key]) : ''}
            disabled=${!admin || saving}
            onChange=${(v) => set(f.key, v)}
          />`)}
        ${failure && html`<${Callout} tone="danger" compact=${true}>${failure}<//>`}
      </form>
    <//>
  `;
}

function PostingPanel({ policy, tier, confirm, onChanged }) {
  const paused = policy?.posting === 'paused';
  const [busy, setBusy] = useState(false);
  const send = async (body, success, failure) => {
    setBusy(true);
    try {
      await staffApi.post(`${BASE}/pause`, body);
      showToast(success, 'success');
      onChanged();
    } catch (err) {
      showToast(`${failure} · ${reason(err)}`, 'error');
    } finally {
      setBusy(false);
    }
  };
  const pause = async () => {
    const holder = { value: '' };
    const ok = await confirm({
      title: 'Pause web chat?',
      icon: 'pause',
      body: html`
        <div class="mcsh-stack">
          <p>Nobody can post from the website until you resume it. Everyone can still read, and Discord carries on as usual.</p>
          <${ReasonField} holder=${holder} label="What customers see (optional)" placeholder=${DEFAULT_PAUSE} hint="Leave it empty for the usual sentence. Up to 200 characters." />
        </div>`,
      confirmLabel: 'Pause web chat',
      danger: true,
    });
    if (ok) send({ paused: true, notice: holder.value.trim().slice(0, 200) || null }, 'Web chat paused', 'Could not pause web chat');
  };
  const resume = async () => {
    const ok = await confirm({ title: 'Resume web chat?', icon: 'play', body: html`<p>Customers can post from the website again at once.</p>`, confirmLabel: 'Resume web chat' });
    if (ok) send({ paused: false }, 'Web chat resumed', 'Could not resume web chat');
  };
  const why = tier >= 3 ? undefined : needsRole('support');
  const action = paused
    ? html`<${Button} size="sm" variant="accent" icon="play" loading=${busy} disabledReason=${why} onClick=${resume}>Resume web chat<//>`
    : html`<${Button} size="sm" variant="danger" icon="pause" loading=${busy} disabledReason=${why} onClick=${pause}>Pause web chat…<//>`;
  return html`
    <${Panel} icon="pause" title="Posting" subtitle="Pause web chat during a raid or an incident" action=${action}>
      <div class="mcsh-stack">
        <${Facts} items=${[
          { label: 'Web chat', value: html`<${StatusPill} status=${paused ? 'paused' : 'active'} label=${paused ? 'Paused' : 'Open'} size="sm" />` },
          paused && { label: 'Customers see', value: policy?.pause_notice || DEFAULT_PAUSE },
        ].filter(Boolean)} />
        <p class="mcsh-quiet mcsh-sm">While paused, nobody can post from the website. Reading and Discord carry on.</p>
      </div>
    <//>
  `;
}

function SlowModeField({ c, fallback, admin, busy, onSave }) {
  const own = c.slowmode_override;
  const was = own == null ? '' : String(own);
  const [value, setValue] = useState(was);
  const text = String(value).trim();
  const dirty = text !== was;
  const valid = text === '' || (/^\d+$/.test(text) && Number(text) >= 3 && Number(text) <= 3600);
  if (!admin) return own == null ? html`<span class="mcsh-quiet">Default</span>` : `${countText(own)} s`;
  return html`
    <span class="mcsh-staff-inline">
      <${TextInput}
        size="sm"
        type="number"
        min="3"
        max="3600"
        step="1"
        placeholder=${fallback == null ? 'Default' : String(fallback)}
        aria-label=${`Slow mode for #${c.name}, in seconds. Empty uses the default.`}
        invalid=${!valid}
        value=${value}
        disabled=${busy}
        onChange=${setValue}
        onKeyDown=${(e) => { if (e.key === 'Enter' && dirty && valid) { e.preventDefault(); onSave(text === '' ? null : Number(text)); } }}
      />
      ${dirty && html`<${IconButton} icon="check" label=${`Save the slow mode for #${c.name}`} disabled=${busy || !valid} onClick=${() => onSave(text === '' ? null : Number(text))} />`}
    </span>
  `;
}

function ChannelsPanel({ channels, fallback, admin, onChanged }) {
  const [busy, setBusy] = useState('');
  const put = async (c, body, success) => {
    setBusy(c.channel_id);
    try {
      await staffApi.put(`${BASE}/channels/${encodeURIComponent(c.channel_id)}`, body);
      showToast(success, 'success');
      onChanged();
    } catch (err) {
      showToast(`Could not change #${clip(c.name, 60)} · ${reason(err)}`, 'error');
    } finally {
      setBusy('');
    }
  };
  return html`
    <${Panel} icon="message-circle" title="Channels" subtitle="The Discord channels the bot can see" flush=${true}>
      <${DataTable}
        rows=${channels}
        rowKey=${(c) => c.channel_id}
        stack=${true}
        emptyIcon="message-circle"
        emptyTitle="The bot sees no channels yet"
        emptyBody="Channels appear once the bot has read your Discord server."
        columns=${[
          { key: 'channel', label: 'Channel', fill: true, render: (c) => html`
            <span class="mcsh-staff-cell">
              <${RowTitle} title=${`#${c.name}`}>#${c.name}<//>
              ${c.topic && html`<${RowSub} title=${c.topic}>${c.topic}<//>`}
              ${!c.is_public && html`<${RowSub}>Private in Discord, so the website never shows it.<//>`}
            </span>` },
          { key: 'discord', label: 'In Discord', hideBelow: 'md', render: (c) => html`<${StatusPill} status=${c.is_public ? 'public' : 'private'} label=${c.is_public ? 'Public' : 'Private'} size="sm" />` },
          { key: 'shown', label: 'On the website', interactive: true, render: (c) => html`
            <${Toggle}
              checked=${Boolean(c.shown)}
              aria-label=${`Show #${clip(c.name, 60)} on the website`}
              onText="Shown"
              offText="Hidden"
              disabled=${!admin || Boolean(busy)}
              title=${admin ? undefined : needsRole('admin')}
              onChange=${(on) => put(c, { shown: on }, on ? `#${clip(c.name, 60)} shown on the website` : `#${clip(c.name, 60)} hidden from the website`)}
            />` },
          { key: 'slow', label: 'Slow mode', interactive: true, render: (c) => html`
            <${SlowModeField}
              key=${`${c.channel_id}:${c.slowmode_override}`}
              c=${c}
              fallback=${fallback}
              admin=${admin}
              busy=${busy === c.channel_id}
              onSave=${(seconds) => put(c, { slowmode_seconds: seconds }, seconds == null ? `#${clip(c.name, 60)} slow mode back to the default` : `#${clip(c.name, 60)} slow mode set to ${countText(seconds)} seconds`)}
            />` },
        ]}
      />
    <//>
  `;
}

function SettingsTab({ me, tier, confirm, version, onChanged, onLoaded }) {
  const admin = can(me, 'admin');
  const load = useLoad(() => staffApi.get(`${BASE}/settings`), [version]);
  useArrived(load.data, onLoaded);
  const [saved, setSaved] = useState(null);
  useEffect(() => setSaved(null), [load.data]);
  const data = saved || load.data;
  if (!data) {
    return load.error
      ? html`<${LoadError} message=${`Could not load the chat settings · ${load.error}`} onRetry=${load.reload} />`
      : html`<${SkeletonRows} rows=${6} />`;
  }
  const policy = data.policy && typeof data.policy === 'object' ? data.policy : {};
  const values = { ...policy, delete_filtered: data.delete_filtered };
  const onSaved = (out) => {
    if (out && typeof out === 'object' && out.policy) setSaved(out);
    else load.reload();
  };
  const card = (props) => html`
    <${SettingsCard}
      key=${JSON.stringify(props.fields.map((f) => values[f.key] ?? null))}
      values=${values}
      admin=${admin}
      onSaved=${onSaved}
      ...${props}
    />`;
  return html`
    <div class="mcsh-stack">
      ${load.error && html`<${LoadError} message=${`Could not reload the chat settings · ${load.error}`} onRetry=${load.reload} />`}
      <div class="mcsh-staff-grid mcsh-staff-grid--pair">
        <${PostingPanel} policy=${policy} tier=${tier} confirm=${confirm} onChanged=${onChanged} />
        ${card({ icon: 'clock', title: 'Limits', subtitle: 'How often and how soon customers post from the website', noun: 'limits', fields: LIMIT_FIELDS })}
        ${card({ icon: 'globe', title: 'Links', subtitle: 'Which links a message from the website may carry', noun: 'link settings', fields: LINK_FIELDS })}
        ${card({ icon: 'flag', title: 'Reports', subtitle: "When readers' reports take a message off the website", noun: 'report settings', fields: REPORT_FIELDS })}
        ${card({ icon: 'refresh-cw', title: 'Mirror', subtitle: 'What the bot copies from Discord', noun: 'mirror settings', fields: MIRROR_FIELDS })}
        ${card({ icon: 'book-open', title: 'Rules', subtitle: 'What customers read before they post', noun: 'rules', fields: RULE_FIELDS })}
      </div>
      <${ChannelsPanel} channels=${list(data.channels)} fallback=${policy.slowmode_seconds ?? null} admin=${admin} onChanged=${load.reload} />
    </div>
  `;
}

// --- the filter -------------------------------------------------------------------

const TERM_PILL = {
  mask: { status: 'held', label: 'Asterisks' },
  block: { status: 'rejected', label: 'Refused' },
};

const TERM_OPTIONS = [
  { value: 'mask', label: 'Asterisks' },
  { value: 'block', label: 'Refuse it' },
];

const VERDICTS = {
  allow: { status: 'active', label: 'Allowed', text: 'The chat shows it as written.' },
  mask: { status: 'held', label: 'Asterisks', text: 'The chat shows it like this.' },
  block: { status: 'rejected', label: 'Refused', text: 'The chat refuses it, so nobody sees it.' },
};

const CAUGHT_OPTIONS = [
  { value: 'all', label: 'Any outcome' },
  { value: 'block', label: 'Refused' },
  { value: 'mask', label: 'Asterisks' },
];

function TermPill({ action }) {
  const pill = TERM_PILL[action] || TERM_PILL.mask;
  return html`<${StatusPill} status=${pill.status} label=${pill.label} size="sm" />`;
}

function quoted(text) {
  return `“${clip(text, 60)}”`;
}

/** The brand's own words, as the API stores them: lower case, spacing collapsed. */
function WordsPanel({ admin, confirm, version, onLoaded }) {
  const load = useLoad(() => staffApi.get(`${BASE}/terms`), [version]);
  useArrived(load.data, onLoaded);
  const rows = list(load.data?.items);
  const max = num(load.data?.max) || 500;
  const [term, setTerm] = useState('');
  const [action, setAction] = useState('mask');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState('');

  const add = async (e) => {
    e?.preventDefault();
    const word = term.trim().replace(/\s+/g, ' ').toLowerCase();
    if (!word || busy) return;
    if (Array.from(word).length < 2) {
      showToast(`Could not add ${quoted(word)} · A word needs at least 2 characters.`, 'error');
      return;
    }
    const known = rows.some((r) => r?.term === word);
    setBusy('add');
    try {
      await staffApi.post(`${BASE}/terms`, { term: word, action, note: note.trim() || null });
      showToast(known ? `${quoted(word)} updated in the filter` : `${quoted(word)} added to the filter`, 'success');
      setTerm('');
      setNote('');
      load.reload();
    } catch (err) {
      showToast(`Could not add ${quoted(word)} · ${reason(err)}`, 'error');
    } finally {
      setBusy('');
    }
  };

  const remove = async (row) => {
    const word = quoted(row.term);
    const ok = await confirm({
      title: `Remove ${word} from the filter?`,
      icon: 'trash',
      body: html`<p>${row.action === 'block' ? 'Messages with it are no longer refused.' : 'It no longer shows with asterisks.'} Coritan's lists still apply.</p>`,
      confirmLabel: 'Remove word',
      danger: true,
    });
    if (!ok) return;
    setBusy(`remove-${row.id}`);
    try {
      await staffApi.delete(`${BASE}/terms/${encodeURIComponent(row.id)}`);
      showToast(`${word} removed from the filter`, 'success');
      load.reload();
    } catch (err) {
      showToast(`Could not remove ${word} · ${reason(err)}`, 'error');
    } finally {
      setBusy('');
    }
  };

  const columns = [
    { key: 'term', label: 'Word', fill: true, render: (r) => html`
      <span class="mcsh-staff-cell">
        <${RowTitle} title=${r.term}>${r.term}<//>
        ${r.note && html`<${RowSub} title=${r.note}>${r.note}<//>`}
      </span>` },
    { key: 'action', label: 'What it does', render: (r) => html`<${TermPill} action=${r.action} />` },
    { key: 'added', label: 'Added', hideBelow: 'lg', class: 'mcsh-staff-nowrap', render: (r) => html`<${Ago} value=${r.created_at} />` },
  ];
  columns.push({ key: 'remove', label: '', interactive: true, shrink: true, render: (r) => html`
    <${Menu} ariaLabel=${`Actions for ${quoted(r.term)}`} disabled=${Boolean(busy)}
      items=${[admin
        ? { label: 'Remove word…', icon: 'trash', danger: true, onClick: () => remove(r) }
        : { label: 'Remove word…', icon: 'trash', danger: true, disabled: true, hint: needsRole('admin') }]} />` });

  return html`
    <${Panel}
      icon="filter"
      title="Blocked words"
      subtitle="Our own words on top of Coritan's lists"
      action=${load.data && html`<span class="mcsh-quiet mcsh-sm mcsh-staff-nowrap">${countText(rows.length)} of ${countText(max)}</span>`}
      flush=${true}
    >
      <form class="mcsh-staff-chat-addword" onSubmit=${add}>
        <${TextInput} size="sm" maxlength=${120} placeholder="free nitro" aria-label="Word or phrase to filter" value=${term} disabled=${busy === 'add' || !admin} onChange=${setTerm} />
        <${Select} value=${action} options=${TERM_OPTIONS} onChange=${setAction} disabled=${busy === 'add' || !admin} aria-label="What it does" class="mcsh-staff-pick" />
        <${TextInput} size="sm" maxlength=${300} placeholder="Note for staff (optional)" aria-label="Note for staff" value=${note} disabled=${busy === 'add' || !admin} onChange=${setNote} />
        <${Button} type="submit" size="sm" variant="accent" icon="plus" loading=${busy === 'add'} disabled=${Boolean(busy) || !term.trim()} disabledReason=${admin ? undefined : needsRole('admin')}>Add word<//>
      </form>
      ${load.error && html`<${LoadError} message=${`Could not load the blocked words · ${load.error}`} onRetry=${load.reload} />`}
      <${DataTable}
        loading=${load.loading && !load.data}
        rows=${rows}
        rowKey=${(r) => r.id}
        stack=${false}
        emptyIcon="filter"
        emptyTitle="No blocked words yet"
        emptyBody=${admin ? "Add one above. Coritan's lists apply either way." : "Coritan's lists apply either way."}
        columns=${columns}
      />
    <//>
  `;
}

function TryPanel() {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [out, setOut] = useState(null);
  const run = async (e) => {
    e?.preventDefault();
    const phrase = text.trim();
    if (!phrase || busy) return;
    setBusy(true);
    try {
      const res = await staffApi.post(`${BASE}/terms/test`, { text: phrase });
      setOut(res && typeof res === 'object' ? res : null);
    } catch (err) {
      showToast(`Could not try the phrase · ${reason(err)}`, 'error');
    } finally {
      setBusy(false);
    }
  };
  const verdict = out ? VERDICTS[out.action] || VERDICTS.allow : null;
  const terms = list(out?.terms).map(String);
  return html`
    <${Panel} icon="search" title="Try a phrase" subtitle="What the filter does to a message, without sending it">
      <form class="mcsh-stack" onSubmit=${run}>
        <${Field} label="Phrase" id="chat-filter-try">
          <${TextArea} id="chat-filter-try" rows=${3} maxlength=${2000} placeholder="get free nitro at discord-gift.example.com" value=${text} onChange=${setText} />
        <//>
        <span class="mcsh-staff-inline">
          <${Button} type="submit" size="sm" icon="search" loading=${busy} disabled=${!text.trim()}>Try the phrase<//>
        </span>
      </form>
      ${verdict && html`
        <div class="mcsh-stack" aria-live="polite">
          <span class="mcsh-staff-inline">
            <${StatusPill} status=${verdict.status} label=${verdict.label} size="sm" />
            <span>${verdict.text}</span>
          </span>
          ${out.action !== 'block' && out.result != null && html`<div class="mcsh-staff-chat-text">${renderChatMarkup(String(out.result), { prefix: 'mcsh-cchat-md', mentions: {} })}</div>`}
          <p class="mcsh-quiet mcsh-sm">${terms.length ? `Matched ${terms.map((t) => quoted(t)).join(', ')}` : 'No word matched.'}</p>
        </div>`}
    <//>
  `;
}

function caughtName(e) {
  return String(e?.author_name || e?.customer?.handle || e?.customer?.email || 'Unknown author');
}

function CaughtPanel({ version, onLoaded }) {
  const { filters, update } = useUrlFilters({ filter_source: 'all', filter_action: 'all' });
  const source = SOURCE_OPTIONS.some((o) => o.value === filters.filter_source) ? filters.filter_source : 'all';
  const action = CAUGHT_OPTIONS.some((o) => o.value === filters.filter_action) ? filters.filter_action : 'all';
  const key = `${source}:${action}`;
  const [shown, setShown] = useState({ key: '', rows: [], more: false });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [older, setOlder] = useState(false);
  const [tick, setTick] = useState(0);
  const query = (before) => {
    const p = new URLSearchParams({ source, action, limit: String(PAGE) });
    if (before) p.set('before_id', String(before));
    return `${BASE}/filtered?${p}`;
  };

  useEffect(() => {
    let live = true;
    setLoading(true);
    setError('');
    staffApi.get(query(null))
      .then((out) => {
        if (!live) return;
        setShown({ key, rows: list(out?.items).filter(Boolean), more: Boolean(out?.has_more) });
        onLoaded?.();
      })
      .catch((err) => { if (live) setError(reason(err)); })
      .finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, [key, version, tick]);

  const rows = shown.key === key ? shown.rows : [];
  const loadOlder = async () => {
    const last = rows[rows.length - 1];
    if (!last) return;
    setOlder(true);
    try {
      const out = await staffApi.get(query(last.id));
      setShown((cur) => {
        if (cur.key !== key) return cur;
        const seen = new Set(cur.rows.map((e) => e.id));
        return { key, rows: [...cur.rows, ...list(out?.items).filter((e) => e && !seen.has(e.id))], more: Boolean(out?.has_more) };
      });
    } catch (err) {
      showToast(`Could not load older entries · ${reason(err)}`, 'error');
    } finally {
      setOlder(false);
    }
  };
  const filtered = source !== 'all' || action !== 'all';

  return html`
    <${Panel} icon="shield" title="Caught by the filter" subtitle="What the filter refused or masked in the chat, newest first" flush=${true}>
      <${Toolbar} count=${shown.key === key ? rows.length : undefined} countLabel=${rows.length === 1 ? 'message' : 'messages'}>
        <${Segmented} ariaLabel="Where it was sent from" value=${source} onChange=${(v) => update({ filter_source: v })} options=${SOURCE_OPTIONS} />
        <${Select} value=${action} options=${CAUGHT_OPTIONS} onChange=${(v) => update({ filter_action: v })} aria-label="What the filter did" class="mcsh-staff-pick" />
      <//>
      ${error && html`<${LoadError} message=${`Could not load what the filter caught · ${error}`} onRetry=${() => setTick((n) => n + 1)} />`}
      <${DataTable}
        loading=${loading}
        rows=${rows}
        rowKey=${(e) => e.id}
        stack=${true}
        emptyIcon="shield"
        emptyTitle=${filtered ? 'Nothing caught matches these filters' : 'The filter has not caught anything'}
        emptyBody=${filtered ? 'Try another source or outcome.' : 'Messages it refuses or masks in the chat show here. A refused message never reached anyone.'}
        columns=${[
          { key: 'message', label: 'Message', fill: true, render: (e) => {
            const name = caughtName(e);
            const text = String(e.excerpt || '');
            return html`
              <span class="mcsh-staff-cell">
                <span class="mcsh-staff-inline">
                  ${e.customer?.id
                    ? html`<${RowTitle} href=${customerHref(e.customer.id)} title=${name}>${name}<//>`
                    : html`<${RowTitle} title=${name}>${name}<//>`}
                  ${e.source === 'web' && html`<${StatusPill} status="info" label="Website" size="sm" dot=${false} />`}
                </span>
                <${RowSub} title=${text}>${text || 'No text'}<//>
              </span>`;
          } },
          { key: 'words', label: 'Words', hideBelow: 'md', render: (e) => {
            const words = list(e.terms).map(String).join(' · ');
            return words ? html`<${RowSub} title=${words}>${words}<//>` : '—';
          } },
          { key: 'channel', label: 'Channel', hideBelow: 'lg', class: 'mcsh-staff-nowrap', render: (e) => html`<${ChannelText} m=${e} />` },
          { key: 'action', label: 'Outcome', render: (e) => html`<${TermPill} action=${e.action} />` },
          { key: 'when', label: 'When', class: 'mcsh-staff-nowrap', render: (e) => html`<${Ago} value=${e.created_at} />` },
        ]}
        footer=${rows.length > 0 && shown.more && html`
          <${Button} size="sm" icon="chevron-down" loading=${older} disabled=${loading} onClick=${loadOlder}>Load older<//>`}
      />
    <//>
  `;
}

function FilterTab({ me, confirm, version, onLoaded }) {
  const admin = can(me, 'admin');
  // The same read as `WordsPanel`'s (the cache shares an answer between two identical loaders), so the
  // panels beneath it are drawn once, after the words, and nothing waits on a second request.
  const terms = useLoad(() => staffApi.get(`${BASE}/terms`), [version]);
  return html`
    <div class="mcsh-stack">
      <${StaffGate} ready=${!terms.loading} wait=${html`<${StaffWait} rows=${5} toolbar=${false} />`}>
        <div class="mcsh-staff-grid mcsh-staff-grid--pair">
          <${WordsPanel} admin=${admin} confirm=${confirm} version=${version} onLoaded=${onLoaded} />
          <${TryPanel} />
        </div>
        <${CaughtPanel} version=${version} onLoaded=${onLoaded} />
      <//>
    </div>
  `;
}

// --- the page ---------------------------------------------------------------------

function ChatOff() {
  return html`<${Panel}><${EmptyState} icon="message-circle" title="Community chat is off for this brand" body="An admin turns it on in the brand's Discord settings on coritan.com." /><//>`;
}

export function StaffChatPage() {
  const me = useMe();
  const tier = supportTier(me);
  const allowed = Boolean(me) && tier >= 1;
  const [tab, setTab] = useTab(TABS, 'messages');
  const { filters: drawer, update: setDrawer } = useUrlFilters({ message: '' });
  const messageId = /^\d{1,20}$/.test(String(drawer.message || '')) ? String(drawer.message) : '';
  const [version, setVersion] = useState(0);
  const refresh = () => setVersion((n) => n + 1);
  // When the open tab's list last arrived; a tab that has not loaded yet says nothing.
  const [updatedAt, setUpdatedAt] = useState(null);
  const arrived = useCallback(() => setUpdatedAt(new Date()), []);
  useEffect(() => { setUpdatedAt(null); }, [tab]);
  // The summary keeps its own clock: the message list follows the chat every 15 seconds, and the counts above it
  // do not need to. `version` moves when a moderation action lands or the member presses Refresh, and the
  // summary is read again then.
  const summary = usePoll(() => staffApi.get(`${BASE}/summary`), { interval: SUMMARY_MS, enabled: allowed, key: 'chat:summary' });
  const [summaryBusy, setSummaryBusy] = useState(false);
  const summaryVersion = useRef(version);
  useEffect(() => {
    if (summaryVersion.current === version) return undefined;
    summaryVersion.current = version;
    let live = true;
    setSummaryBusy(true);
    summary.reload().finally(() => { if (live) setSummaryBusy(false); });
    return () => { live = false; };
  }, [version]);
  const { confirm, modal: confirmModal } = useStaffConfirm();
  const actions = useChatActions({ confirm, tier, onDone: refresh });
  const s = summary.data;
  const off = s?.enabled === false;
  const openReports = num(s?.open_reports);
  const tabs = TABS.map((t) => (t.key === 'reports' && openReports > 0 ? { ...t, count: openReports } : t));
  const open = (id) => setDrawer({ message: String(id) });

  let body;
  if (!me) {
    body = html`<${SkeletonRows} rows=${6} />`;
  } else if (!allowed) {
    body = html`<${Callout} tone="info" icon="lock" compact=${true}>Tier 1 support and up moderate community chat. An admin can change your role.<//>`;
  } else {
    body = html`
      <${Tabs} tabs=${tabs} value=${tab} onChange=${setTab} ariaLabel="Chat" />
      ${summary.error && html`<${LoadError} message=${`Could not load the chat summary · ${summary.error}`} onRetry=${summary.reload} />`}
      ${s?.posting === 'paused' && tab !== 'settings' && html`
        <${Callout} tone="warn" icon="pause" compact=${true} actions=${html`<${Button} size="sm" onClick=${() => setTab('settings')}>Open settings<//>`}>
          Web chat is paused. Customers can read but cannot post from the website.
        <//>`}
      ${tab === 'messages' && (off ? html`<${ChatOff} />` : html`
        <${StatStrip} cols=${4}>
          <${Stat} icon="message-square" label="Messages" value=${s ? countText(s.messages_24h) : undefined} loading=${!s} quiet=${Boolean(s) && !num(s.messages_24h)} sub="In the last 24 hours" />
          <${Stat} icon="globe" label="From the website" value=${s ? countText(s.web_messages_24h) : undefined} loading=${!s} quiet=${Boolean(s) && !num(s.web_messages_24h)} sub="In the last 24 hours" />
          <${Stat} icon="eye-off" tone="warn" label="Hidden" value=${s ? countText(s.hidden_24h) : undefined} loading=${!s} quiet=${Boolean(s) && !num(s.hidden_24h)} sub="In the last 24 hours" />
          <${Stat} icon="flag" tone="warn" label="Open reports" value=${s ? countText(s.open_reports) : undefined} loading=${!s} quiet=${Boolean(s) && openReports === 0} sub="Waiting for a look" href="/staff/chat?tab=reports" />
        <//>
        <${MessagesTab} tier=${tier} version=${version} actions=${actions} onOpen=${open} onLoaded=${arrived} />`)}
      ${tab === 'reports' && (off ? html`<${ChatOff} />` : html`<${ReportsTab} tier=${tier} version=${version} actions=${actions} onOpen=${open} onLoaded=${arrived} />`)}
      ${tab === 'restrictions' && (off ? html`<${ChatOff} />` : html`<${RestrictionsTab} tier=${tier} version=${version} actions=${actions} summary=${s} onLoaded=${arrived} />`)}
      ${tab === 'settings' && html`
        ${off && html`<${Callout} tone="warn" compact=${true}>Community chat is off for this brand. An admin turns it on in the brand's Discord settings on coritan.com; these settings apply once it is on.<//>`}
        <${SettingsTab} me=${me} tier=${tier} confirm=${confirm} version=${version} onChanged=${refresh} onLoaded=${arrived} />`}
      ${tab === 'filter' && html`<${FilterTab} me=${me} confirm=${confirm} version=${version} onLoaded=${arrived} />`}
      ${messageId && html`<${MessageDrawer} id=${messageId} tier=${tier} version=${version} actions=${actions} onOpen=${open} onClose=${() => setDrawer({ message: '' })} />`}
    `;
  }

  return html`
    <${StaffPage}
      icon="message-circle"
      title="Chat"
      subtitle="The community chat from Discord and the website"
      onRefresh=${allowed ? refresh : undefined}
      refreshing=${allowed && summaryBusy && Boolean(s)}
      updatedAt=${updatedAt}
    >
      ${body}
      ${confirmModal}
    <//>
  `;
}
