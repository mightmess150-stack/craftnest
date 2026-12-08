/**
 * The Community tab: the listing the public directory renders.
 *
 * Same fields and the same `publish_refusal` checks as the panel listing
 * composer, laid out as dashboard cards (header, stacked surfaces, a live
 * preview) rather than a forum Write / Preview editor.
 */
import { h } from '../../vendor/preact.mjs';
import { useEffect, useMemo, useState } from '../../vendor/hooks.mjs';
import htm from '../../vendor/htm.mjs';
import { communityApi, communityPathPrefix, onCommunityWake } from '../../lib/community-api.js';
import { showToast } from '../../components/toast.js';
import { CopyRow } from '../../components/community-ui.js';
import {
  categoryIcon,
  ServerCard,
} from '../../components/community-ui.js';
import { Icon } from '../../lib/icons.js';
import { useT } from '../../lib/i18n.js';
import { useBranding } from '../../lib/branding.js';
import { fmtAge, fmtWhen } from '../../lib/format.js';
import { serverUuidOf } from '../../lib/server-ref.js';
import { useServices } from '../../lib/use-services.js';
import { peek, publish, useResource } from '../../lib/panel-resource.js';
const html = htm.bind(h);
// Not a hook: useT returns a translate function bound to the namespace, resolved
// at call time, so one binding serves every component and helper in this file.
const t = useT('community');

const MAX_ICON = 90000;
const MAX_BANNER = 350000;
const MAX_DESCRIPTION = 8000;
const MAX_GALLERY = 4;

/** The server's own rules, so nothing is learned from a failed save.
 *
 * Mirrors `sanitize_listing_payload` in app/services/org_public_server_list.py.
 * Anything this refuses the API refuses too; the point is to say so beside the
 * field rather than as a toast after a round trip.
 */
export function validateListing(form, limits = {}) {
  const maxTags = limits.max_tags || 5;
  const errors = {};

  const name = (form.display_name || '').trim();
  if (!name) errors.display_name = t('listingTab.aDisplayNameIsRequired');
  else if (name.length > 120) errors.display_name = t('listingTab.nameTooLong', { count: name.length });

  const slug = (form.slug || '').trim() || slugify(form.display_name);
  if (!slug) errors.slug = t('listingTab.aUrlNeedsAtLeast');
  else if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug) || slug.length < 2 || slug.length > 80) {
    errors.slug = t('listingTab.use280LowercaseLetters');
  }

  if ((form.tagline || '').trim().length > 200) errors.tagline = t('listingTab.taglinesStopAt200Characters');

  const description = (form.description || '').trim();
  if (description.length > MAX_DESCRIPTION) {
    errors.description = t('listingTab.descriptionTooLong', { count: description.length.toLocaleString(), max: MAX_DESCRIPTION.toLocaleString() });
  }

  const tags = listingTags(form);
  const allowed = (limits.allowed_tags || []).map(String);
  if (tags.length > maxTags) errors.tags = `At most ${maxTags} tags.`;
  else {
    const bad = tags.find((tag) => !/^[A-Za-z0-9][A-Za-z0-9 _./+-]{0,31}$/.test(tag));
    if (bad) errors.tags = `“${bad}” is not a valid tag. Use letters, numbers and simple punctuation, up to 32 characters.`;
    else if (allowed.length) {
      const known = new Set(allowed.map((tag) => tag.toLowerCase()));
      const unknown = tags.find((tag) => !known.has(tag.toLowerCase()));
      if (unknown) errors.tags = `“${unknown}” is not a listed tag.`;
    }
  }

  for (const [key, label] of [['website_url', t('listingTab.fieldWebsite')], ['discord_url', t('listingTab.fieldDiscord')]]) {
    const value = (form[key] || '').trim();
    if (value && !/^https?:\/\/\S+$/i.test(value)) errors[key] = `${label} must be an http(s) URL.`;
  }

  if ((form.seo_title || '').trim().length > 160) errors.seo_title = t('listingTab.stopsAt160Characters');
  if ((form.seo_description || '').trim().length > 320) errors.seo_description = t('listingTab.stopsAt320Characters');

  return errors;
}

/** What is standing between this listing and the directory.
 *
 * The same two checks as `publish_refusal`, in the same order, so the panel and
 * the API never disagree about why a listing is not public.
 */
export function publishBlockers({ form, joinAddress, requireGameproxy }) {
  const out = [];
  if (requireGameproxy && !joinAddress) {
    out.push({
      key: 'join',
      label: t('listingTab.aJoinAddress'),
      hint: t('listingTab.setOneUpInSettings'),
    });
  }
  if (!listingTags(form).length) {
    out.push({
      key: 'tags',
      label: t('listingTab.atLeastOneTag'),
      hint: t('listingTab.pickUpToFiveFrom'),
    });
  }
  return out;
}

async function fileToPngDataUri(file, { maxBytes, maxChars, label }) {
  if (!file || !String(file.type || '').includes('png')) {
    throw new Error(`${label} must be a PNG file`);
  }
  if (file.size > maxBytes) {
    throw new Error(`${label} must be ${Math.round(maxBytes / 1024)}KB or smaller`);
  }
  const buf = await file.arrayBuffer();
  const bytes = new Uint8Array(buf);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  const uri = `data:image/png;base64,${btoa(binary)}`;
  if (uri.length > maxChars) throw new Error(`${label} is too large after encoding`);
  return uri;
}

export function slugify(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
}

export function splitTags(value) {
  return String(value || '')
    .split(',')
    .map((tag) => tag.trim())
    .filter(Boolean);
}

export function listingTags(form) {
  if (Array.isArray(form?.tags)) {
    return form.tags.map((tag) => String(tag || '').trim()).filter(Boolean);
  }
  return splitTags(form?.tagsText);
}

export function editionFromTags(tags) {
  const found = (tags || []).find((tag) => /^(java|bedrock)$/i.test(String(tag)));
  return found || '';
}

const FIELD_LABEL_KEYS = {
  display_name: 'listingTab.fieldDisplayName',
  slug: 'listingTab.fieldUrlSlug',
  category: 'listingTab.fieldCategory',
  tagline: 'listingTab.fieldTagline',
  description: 'listingTab.fieldDescription',
  tags: 'listingTab.fieldTags',
  website_url: 'listingTab.fieldWebsite',
  discord_url: 'listingTab.fieldDiscord',
  seo_title: 'listingTab.fieldSearchTitle',
  seo_description: 'listingTab.fieldSearchDescription',
};

const emptyForm = {
  display_name: '',
  slug: '',
  tagline: '',
  description: '',
  category: '',
  tags: [],
  tagsText: '',
  website_url: '',
  discord_url: '',
  icon_data_uri: '',
  banner_data_uri: '',
  gallery: [],
  seo_title: '',
  seo_description: '',
  show_player_count: true,
  published: false,
};

/** The editor's fields as the saved listing holds them, with the service's own name as the fallback. */
function formFrom(data, service, serviceId) {
  const L = data?.listing;
  return {
    display_name: L?.display_name || service?.hostname || service?.name || '',
    slug: L?.slug || slugify(service?.hostname || service?.name || `server-${serviceId}`),
    tagline: L?.tagline || '',
    description: L?.description || '',
    category: L?.category || '',
    tags: Array.isArray(L?.tags) ? L.tags : [],
    tagsText: Array.isArray(L?.tags) ? L.tags.join(', ') : '',
    website_url: L?.website_url || '',
    discord_url: L?.discord_url || '',
    icon_data_uri: L?.icon_data_uri || '',
    banner_data_uri: L?.banner_data_uri || '',
    gallery: Array.isArray(L?.gallery) ? L.gallery : [],
    seo_title: L?.seo_title || '',
    seo_description: L?.seo_description || '',
    show_player_count: L?.show_player_count !== false,
    published: Boolean(L?.published),
  };
}

/** The editor's two columns of cards, in their own sizes, while the listing is read. */
function EditorWait() {
  return html`
    <div class="mcsh-comm-form" aria-hidden="true">
      <div class="mcsh-comm-grid">
        <div class="mcsh-comm-col">
          ${['listing', 'images', 'preview'].map((card) => html`<div key=${card} class="mcsh-skel mcsh-comm-card-skel" data-card=${card}></div>`)}
        </div>
        <div class="mcsh-comm-col mcsh-comm-side">
          ${['publishing', 'tags', 'join', 'links'].map((card) => html`<div key=${card} class="mcsh-skel mcsh-comm-card-skel" data-card=${card}></div>`)}
        </div>
      </div>
    </div>
  `;
}

function FeatureOff() {
  return html`
    <div class="mcsh-comm">
      <div class="mcsh-comm-head">
        <div class="mcsh-comm-head-copy">
          <span class="mcsh-comm-mark"><${Icon} name="users" size=${20} /></span>
          <div>
            <h1 class="mcsh-h4">${t('listingTab.community')}</h1>
            <p class="mcsh-muted mcsh-sm">${t('listingTab.howThisServerAppearsIn')}</p>
          </div>
        </div>
      </div>
      <div class="mcsh-set-card">
        <p class="mcsh-set-hint" style="margin:0">
          ${t('listingTab.thePublicServerDirectoryIs')}
        </p>
      </div>
    </div>
  `;
}

function ListingToggle({ on, disabled, label, onToggle }) {
  return html`
    <div class="mcsh-set-vis">
      <div class="mcsh-set-vis-copy">
        <span>${label}</span>
      </div>
      <button
        type="button"
        class=${on ? 'mcsh-set-toggle mcsh-set-toggle--on' : 'mcsh-set-toggle'}
        disabled=${disabled}
        aria-pressed=${on}
        onClick=${() => !disabled && onToggle(!on)}
      >
        <span class="mcsh-set-toggle-knob"></span>
      </button>
    </div>
  `;
}

function Field({ label, hint, error, children }) {
  return html`
    <label class=${error ? 'mcsh-comm-field is-invalid' : 'mcsh-comm-field'}>
      <span class="mcsh-set-label">${label}</span>
      ${children}
      ${error
        ? html`<span class="mcsh-comm-error">${error}</span>`
        : hint
          ? html`<span class="mcsh-set-hint">${hint}</span>`
          : null}
    </label>
  `;
}

function UploadTile({ label, hint, preview, onChange, onClear, multiple = false }) {
  return html`
    <div class=${preview ? 'mcsh-comm-up is-filled' : 'mcsh-comm-up'}>
      <label class="mcsh-comm-up-hit">
        <input
          type="file"
          accept="image/png"
          multiple=${multiple || undefined}
          onChange=${onChange}
        />
        <span class="mcsh-comm-up-thumb">
          ${preview
            ? html`<img src=${preview} alt="" />`
            : html`<${Icon} name="upload" size=${22} />`}
        </span>
        <span class="mcsh-comm-up-copy">
          <strong>${label}</strong>
          <span>${hint}</span>
        </span>
      </label>
      ${preview && onClear
        ? html`
            <button type="button" class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm" onClick=${onClear}>
              ${t('listingTab.remove')}
            </button>
          `
        : null}
    </div>
  `;
}

export function CommunityTab({ service, server, uuid, onRefresh }) {
  const branding = useBranding();
  // Only to resolve this server's billing id, so it does not need polling.
  const { items: services } = useServices({ poll: false });
  // Known in the first render whenever the server or the services store has it,
  // so the editor reads its listing from the cache at once.
  const ownId = service?.id ?? server?.org_service_id ?? null;
  const matched = ownId || !services
    ? null
    : services.find((row) => {
      const sid = serverUuidOf(row);
      return sid && (sid === uuid || sid === server?.uuid || sid === server?.identifier);
    });
  // What this server's service was the last time it was found: a visit after
  // the first needs no wait for the services list to know it.
  const rememberKey = `${uuid}:community:service`;
  const serviceId = ownId ?? matched?.id ?? peek(rememberKey)?.data ?? null;
  useEffect(() => {
    if (serviceId) publish(rememberKey, serviceId);
  }, [rememberKey, serviceId]);
  const [saving, setSaving] = useState(false);
  // The saved listing is read through the panel's cache: a visit after the
  // first draws the editor at once and asks again in the background.
  const listingRes = useResource(
    `${uuid}:community:listing:${serviceId ?? 'none'}`,
    () => (serviceId ? communityApi.getListing(serviceId) : Promise.resolve(null)),
    { words: (err) => err?.message || t('listingTab.failedToLoadCommunityListing') },
  );
  const meta = listingRes.data;
  const setMeta = listingRes.setData;
  const loading = !meta && !listingRes.error;
  const [errors, setErrors] = useState({});
  // The fields start from the first answer for each service, in the same
  // render it lands in, and are the customer's own after that: a background
  // read never overwrites typing. (Seeding them in an effect drew the editor
  // once with empty fields, and the publish checklist changed height.)
  const [edited, setEdited] = useState({ serviceId: null, form: emptyForm });
  const form = edited.serviceId === serviceId && meta
    ? edited.form
    : (meta ? formFrom(meta, service, serviceId) : emptyForm);
  const setForm = (next) => setEdited((prev) => ({
    serviceId,
    form: typeof next === 'function'
      ? next(prev.serviceId === serviceId ? prev.form : form)
      : next,
  }));

  useEffect(() => {
    if (listingRes.error) showToast(listingRes.error, 'error');
  }, [listingRes.error]);

  useEffect(() => {
    if (!serviceId) return undefined;
    return onCommunityWake(() => {
      communityApi.getListing(serviceId).then((data) => {
        setMeta((prev) => (prev ? {
          ...prev,
          join_address: data.join_address,
          players_online: data.players_online,
          online_motd: data.online_motd,
          icon_fallback: data.icon_fallback,
          published: data.published,
          exists: data.exists,
        } : data));
      }).catch(() => {});
    });
  }, [serviceId]);

  function setField(key, value) {
    setForm((f) => ({ ...f, [key]: value }));
    setErrors((prev) => (prev[key] ? { ...prev, [key]: undefined } : prev));
  }

  const availableTags = meta?.tags || branding?.public_server_list?.tags || [];
  const prefix = meta?.path_prefix || communityPathPrefix(branding);
  const join = meta?.join_address;
  const requireGameproxy = meta?.require_gameproxy !== false;
  const maxTags = meta?.max_tags || 5;
  const tags = listingTags(form);
  const slug = (form.slug || '').trim() || slugify(form.display_name);
  const publicPath = `${prefix}/servers/${slug || '…'}`;
  const blockers = publishBlockers({ form, joinAddress: join, requireGameproxy });
  const descUsed = (form.description || '').length;

  /** The directory row this form describes, in the directory's own component. */
  const preview = useMemo(() => ({
    slug: slug || 'your-server',
    display_name: form.display_name || t('listingTab.yourServer'),
    tagline: form.tagline,
    description: form.description,
    category: editionFromTags(tags) || form.category,
    tags,
    icon: form.icon_data_uri || meta?.icon_fallback || null,
    show_player_count: form.show_player_count,
    players_online: meta?.players_online ?? 0,
    join_address: join,
    online_motd: meta?.online_motd,
    average_rating: null,
    total_ratings: 0,
    created_at: meta?.listing?.created_at,
    updated_at: meta?.listing?.updated_at,
  }), [form, meta, join, slug, tags]);

  async function save(e) {
    e?.preventDefault?.();
    if (!serviceId || saving) return;
    const found = validateListing(form, { max_tags: maxTags, allowed_tags: availableTags });
    setErrors(found);
    const bad = Object.keys(found).filter((key) => found[key]);
    if (bad.length) {
      const names = bad.map((key) => (FIELD_LABEL_KEYS[key] ? t(FIELD_LABEL_KEYS[key]) : key));
      showToast(
        `${names.join(' and ')} need${names.length === 1 ? 's' : ''} attention before saving`,
        'error',
      );
      return;
    }
    setSaving(true);
    try {
      const data = await communityApi.saveListing(serviceId, {
        display_name: form.display_name.trim(),
        slug,
        tagline: form.tagline.trim() || null,
        description: form.description.trim() || null,
        category: editionFromTags(tags) || form.category || '',
        tags,
        website_url: form.website_url.trim() || null,
        discord_url: form.discord_url.trim() || null,
        icon_data_uri: form.icon_data_uri || null,
        banner_data_uri: form.banner_data_uri || null,
        gallery: form.gallery || [],
        seo_title: form.seo_title.trim() || null,
        seo_description: form.seo_description.trim() || null,
        show_player_count: Boolean(form.show_player_count),
        published: Boolean(form.published),
      });
      setMeta(data);
      showToast(data?.published ? t('listingTab.listingPublished') : t('listingTab.listingSaved'));
      onRefresh?.();
    } catch (err) {
      showToast(err.message || t('listingTab.saveFailed'), 'error');
    } finally {
      setSaving(false);
    }
  }

  async function onImage(e, key, { maxBytes, label }) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const uri = await fileToPngDataUri(file, {
        maxBytes,
        maxChars: key === 'icon_data_uri' ? MAX_ICON : MAX_BANNER,
        label,
      });
      setField(key, uri);
    } catch (err) {
      showToast(err.message || `${label} upload failed`, 'error');
    }
  }

  async function onGallery(e) {
    const files = Array.from(e.target.files || []);
    e.target.value = '';
    if (!files.length) return;
    try {
      const next = [...(form.gallery || [])];
      for (const file of files) {
        if (next.length >= MAX_GALLERY) break;
        next.push(await fileToPngDataUri(file, {
          maxBytes: 280000,
          maxChars: MAX_BANNER,
          label: t('listingTab.galleryImage'),
        }));
      }
      setField('gallery', next.slice(0, MAX_GALLERY));
    } catch (err) {
      showToast(err.message || t('listingTab.galleryUploadFailed'), 'error');
    }
  }

  if (loading) {
    return html`
      <div class="mcsh-comm" aria-busy="true">
        <div class="mcsh-comm-head">
          <div class="mcsh-comm-head-copy">
            <span class="mcsh-comm-mark"><${Icon} name="users" size=${20} /></span>
            <div>
              <h1 class="mcsh-h4">${t('listingTab.community')}</h1>
              <p class="mcsh-muted mcsh-sm">
                ${t('listingTab.howThisServerAppearsIn2')}
                ${' '}<a class="mcsh-link" href=${`${prefix}/servers`} target="_blank" rel="noopener">${t('listingTab.publicDirectory')}</a>.
                ${' '}${t('listingTab.nothingShowsUntilPublish')}
              </p>
            </div>
          </div>
          <div class="mcsh-comm-head-actions">
            <span class="mcsh-skel mcsh-comm-actions-skel" aria-hidden="true"></span>
          </div>
        </div>
        <${EditorWait} />
      </div>
    `;
  }
  if (meta && meta.feature_enabled === false) return html`<${FeatureOff} />`;

  // Staff holding or hiding a listing leaves the owner's own switch alone,
  // so `published` alone would call a listing live that nobody can see.
  const moderation = meta?.moderation || null;
  const live = Boolean(meta?.published) && !moderation;
  const state = moderation === 'held'
    ? t('listingTab.heldForReview')
    : moderation === 'hidden'
      ? t('listingTab.hiddenByStaff')
      : live ? t('listingTab.live') : meta?.exists ? t('listingTab.draft') : t('listingTab.notCreated');

  return html`
    <div class="mcsh-comm">
      <div class="mcsh-comm-head">
        <div class="mcsh-comm-head-copy">
          <span class="mcsh-comm-mark"><${Icon} name="users" size=${20} /></span>
          <div>
            <h1 class="mcsh-h4">${t('listingTab.community')}</h1>
            <p class="mcsh-muted mcsh-sm">
              ${t('listingTab.howThisServerAppearsIn2')}
              ${' '}<a class="mcsh-link" href=${`${prefix}/servers`} target="_blank" rel="noopener">${t('listingTab.publicDirectory')}</a>.
              ${' '}${t('listingTab.nothingShowsUntilPublish')}
            </p>
          </div>
        </div>
        <div class="mcsh-comm-head-actions">
          <span class=${`mcsh-comm-state ${live ? 'is-live' : moderation ? 'is-held' : ''}`}>${state}</span>
          ${meta?.exists && meta?.listing?.updated_at && html`
            <span class="mcsh-comm-saved" title=${fmtWhen(meta.listing.updated_at)}>
              Saved ${fmtAge(meta.listing.updated_at)}
            </span>
          `}
          <button type="submit" form="mcsh-comm-form" class="mcsh-btn mcsh-btn-accent" disabled=${saving}>
            ${saving ? t('listingTab.saving') : form.published ? t('listingTab.savePublish') : t('listingTab.saveListing')}
          </button>
        </div>
      </div>

      ${moderation && html`
        <div class="mcsh-alert mcsh-alert--warn mcsh-comm-held" role="status">
          <${Icon} name="alert-triangle" size=${16} />
          <span>${moderation === 'held' ? t('listingTab.heldExplain') : t('listingTab.hiddenExplain')}</span>
        </div>
      `}

      <form id="mcsh-comm-form" class="mcsh-comm-form" noValidate onSubmit=${save}>
        <div class="mcsh-comm-grid">
          <div class="mcsh-comm-col">
            <section class="mcsh-set-card">
              <div class="mcsh-set-card-title">
                <${Icon} name="file-text" size=${16} />
                <h3>${t('listingTab.listing')}</h3>
              </div>
              <p class="mcsh-set-hint">${t('listingTab.theNameLineAndAbout')}</p>
              <${Field} label=${t('listingTab.displayName')} error=${errors.display_name}>
                <input
                  class="mcsh-set-input"
                  maxLength=${120}
                  value=${form.display_name}
                  placeholder=${t('listingTab.survivalWorld')}
                  onInput=${(e) => {
                    const v = e.target.value;
                    setErrors((prev) => (prev.display_name ? { ...prev, display_name: undefined } : prev));
                    setForm((f) => ({
                      ...f,
                      display_name: v,
                      slug: f.slug && f.slug !== slugify(f.display_name) ? f.slug : slugify(v),
                    }));
                  }}
                />
              <//>
              <${Field}
                label=${t('listingTab.tagline')}
                hint=${t('listingTab.oneLineUnderYourName')}
                error=${errors.tagline}
              >
                <input
                  class="mcsh-set-input"
                  maxLength=${200}
                  value=${form.tagline}
                  placeholder=${t('listingTab.aFriendlySurvivalServer')}
                  onInput=${(e) => setField('tagline', e.target.value)}
                />
              <//>
              <${Field}
                label=${`Description · ${descUsed.toLocaleString()} / ${MAX_DESCRIPTION.toLocaleString()}`}
                hint=${t('listingTab.theAboutBlockOnYour')}
                error=${errors.description}
              >
                <textarea
                  class="mcsh-set-input mcsh-comm-body"
                  rows="8"
                  maxlength="8000"
                  value=${form.description}
                  placeholder=${t('listingTab.whatIsThisWorldWho')}
                  onInput=${(e) => setField('description', e.target.value)}
                />
              <//>
            </section>

            <section class="mcsh-set-card">
              <div class="mcsh-set-card-title">
                <${Icon} name="upload" size=${16} />
                <h3>${t('listingTab.images')}</h3>
              </div>
              <p class="mcsh-set-hint">${t('listingTab.pngOnlyTheDirectoryShows')}</p>
              <div class="mcsh-comm-ups">
                <${UploadTile}
                  label=${t('listingTab.icon')}
                  hint="64 KB · square"
                  preview=${form.icon_data_uri}
                  onChange=${(e) => onImage(e, 'icon_data_uri', { maxBytes: 65536, label: 'Icon' })}
                  onClear=${() => setField('icon_data_uri', '')}
                />
                <${UploadTile}
                  label=${t('listingTab.banner')}
                  hint="280 KB · header"
                  preview=${form.banner_data_uri}
                  onChange=${(e) => onImage(e, 'banner_data_uri', { maxBytes: 280000, label: t('listingTab.banner') })}
                  onClear=${() => setField('banner_data_uri', '')}
                />
                <${UploadTile}
                  label=${t('listingTab.gallery')}
                  hint=${`${(form.gallery || []).length} of ${MAX_GALLERY}`}
                  preview=${(form.gallery || [])[0] || ''}
                  multiple=${true}
                  onChange=${onGallery}
                />
              </div>
              ${(form.gallery || []).length > 0 && html`
                <div class="mcsh-listing-thumbs">
                  ${form.gallery.map((g, i) => html`
                    <button
                      type="button"
                      key=${i}
                      class="mcsh-listing-thumb-drop"
                      title=${t('listingTab.remove')}
                      onClick=${() => setField('gallery', form.gallery.filter((_, j) => j !== i))}
                    >
                      <img src=${g} alt=${t('listingTab.galleryImageN', { n: i + 1 })} />
                    </button>
                  `)}
                </div>
              `}
            </section>

            <section class="mcsh-set-card mcsh-listing-preview">
              <div class="mcsh-set-card-title">
                <${Icon} name="eye" size=${16} />
                <h3>${t('listingTab.preview')}</h3>
              </div>
              <p class="mcsh-set-hint">${t('listingTab.theDirectoryRowRenderedBy')}</p>
              <div class="mcsh-listing-preview-card">
                <${ServerCard} server=${preview} prefix=${prefix} />
              </div>
              ${form.banner_data_uri && html`
                <div class="mcsh-listing-preview-page">
                  <img class="mcsh-listing-preview-banner" src=${form.banner_data_uri} alt="" />
                  <div class="mcsh-listing-preview-hero">
                    ${form.icon_data_uri && html`
                      <img src=${form.icon_data_uri} width="40" height="40" alt="" aria-hidden="true" />
                    `}
                    <div>
                      <strong>${form.display_name || t('listingTab.yourServer')}</strong>
                      ${form.tagline && html`<p>${form.tagline}</p>`}
                    </div>
                  </div>
                </div>
              `}
              <p class="mcsh-comm-path">
                <a class="mcsh-link" href=${publicPath} target="_blank" rel="noopener">${publicPath}</a>
              </p>
            </section>
          </div>

          <aside class="mcsh-comm-col mcsh-comm-side">
            <section class="mcsh-set-card">
              <div class="mcsh-set-card-title">
                <${Icon} name="eye" size=${16} />
                <h3>${t('listingTab.publishing')}</h3>
              </div>
              <ul class="mcsh-listing-checks">
                <li class="is-done">
                  <span aria-hidden="true">✓</span> ${t('listingTab.checklistDisplayName')}
                </li>
                ${['join', 'tags'].map((key) => {
                  const blocked = blockers.find((b) => b.key === key);
                  const label = key === 'join' ? t('listingTab.checklistJoinAddress') : t('listingTab.checklistOneTag');
                  return html`
                    <li key=${key} class=${blocked ? 'is-todo' : 'is-done'}>
                      <span aria-hidden="true">${blocked ? '·' : '✓'}</span>
                      ${blocked ? blocked.label : label}
                      ${blocked && html`<span class="mcsh-field-hint">${blocked.hint}</span>`}
                    </li>
                  `;
                })}
              </ul>
              <${ListingToggle}
                on=${form.published}
                disabled=${blockers.length > 0}
                label=${t('listingTab.showInThePublicDirectory')}
                onToggle=${(next) => setField('published', next)}
              />
              ${blockers.length > 0 && html`
                <p class="mcsh-set-hint" style="margin-top:0.75rem;margin-bottom:0">
                  ${t('listingTab.publishingWaitsForTheItems')}
                </p>
              `}
              ${live && html`
                <p class="mcsh-listing-live-link">
                  <a class="mcsh-link" href=${publicPath} target="_blank" rel="noopener">
                    ${t('listingTab.viewPublicPage')}
                  </a>
                </p>
              `}
            </section>

            <section class="mcsh-set-card">
              <div class="mcsh-set-card-title">
                <${Icon} name="tag" size=${16} />
                <h3>${t('listingTab.tags')}</h3>
              </div>
              <${Field}
                label=${t('listingTab.tags')}
                hint=${`${tags.length} of ${maxTags} · pick from the list. First three show on the card.`}
                error=${errors.tags}
              >
                <div class="mcsh-editor-tags" role="group" aria-label=${t('listingTab.listingTags')}>
                  ${availableTags.map((name) => {
                    const on = tags.includes(name);
                    const locked = !on && tags.length >= maxTags;
                    return html`
                      <button
                        type="button"
                        key=${name}
                        class=${`mcsh-editor-tag ${on ? 'is-shown is-on' : ''}`}
                        disabled=${locked}
                        aria-pressed=${on}
                        onClick=${() => {
                          if (on) setField('tags', tags.filter((item) => item !== name));
                          else if (!locked) setField('tags', [...tags, name]);
                        }}
                      ><span class="mcsh-inline-icon" aria-hidden="true">${categoryIcon('servers', name, 14)}</span> ${name}</button>
                    `;
                  })}
                </div>
              <//>
            </section>

            <section class="mcsh-set-card">
              <div class="mcsh-set-card-title">
                <${Icon} name="globe" size=${16} />
                <h3>${t('listingTab.howPlayersJoin')}</h3>
              </div>
              ${join
                ? html`<${CopyRow} label=${t('listingTab.joinAddress')} value=${join} />`
                : html`
                  <p class="mcsh-warn-text">
                    ${t('listingTab.noJoinAddressYetPublishing')}
                  </p>
                `}
              ${meta?.players_online != null && html`
                <p class="mcsh-comm-stat">
                  Players online now <strong>${meta.players_online}</strong>
                </p>
              `}
              ${meta?.online_motd && html`
                <p class="mcsh-listing-motd">
                  <span>MOTD</span>${meta.online_motd}
                </p>
              `}
              <${ListingToggle}
                on=${form.show_player_count}
                label=${t('listingTab.showThePlayerCountPublicly')}
                onToggle=${(next) => setField('show_player_count', next)}
              />
            </section>

            <section class="mcsh-set-card">
              <div class="mcsh-set-card-title">
                <${Icon} name="link" size=${16} />
                <h3>${t('listingTab.pageAndLinks')}</h3>
              </div>
              <p class="mcsh-editor-url">
                <span class="mcsh-muted">${t('listingTab.publicPage')}</span>
                <code>${publicPath}</code>
              </p>
              <${Field}
                label=${t('listingTab.urlSlug')}
                hint=${t('listingTab.leaveItToFollowThe')}
                error=${errors.slug}
              >
                <input
                  class="mcsh-set-input"
                  maxlength="80"
                  value=${form.slug}
                  placeholder=${slugify(form.display_name)}
                  onInput=${(e) => setField('slug', e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, ''))}
                />
              <//>
              <${Field} label="Website" error=${errors.website_url}>
                <input class="mcsh-set-input" type="url" maxlength="500" value=${form.website_url} placeholder="https://" onInput=${(e) => setField('website_url', e.target.value)} />
              <//>
              <${Field} label="Discord" error=${errors.discord_url}>
                <input class="mcsh-set-input" type="url" maxlength="500" value=${form.discord_url} placeholder="https://discord.gg/…" onInput=${(e) => setField('discord_url', e.target.value)} />
              <//>
              <${Field} label=${t('listingTab.searchTitle')} hint=${t('listingTab.defaultsToYourDisplayName')} error=${errors.seo_title}>
                <input class="mcsh-set-input" maxLength=${160} value=${form.seo_title} onInput=${(e) => setField('seo_title', e.target.value)} />
              <//>
              <${Field} label=${t('listingTab.searchDescription')} hint=${t('listingTab.defaultsToYourTagline')} error=${errors.seo_description}>
                <textarea class="mcsh-set-input" rows="3" maxLength=${320} value=${form.seo_description} onInput=${(e) => setField('seo_description', e.target.value)} />
              <//>
            </section>
          </aside>
        </div>
      </form>
    </div>
  `;
}
