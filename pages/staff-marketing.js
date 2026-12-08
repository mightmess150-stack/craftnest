/**
 * Marketing, for billing and above: the tools that bring people in and keep them.
 *
 * Campaign links and their results (billing), then, for admins, the referral
 * program and partner codes, the newsletter list and who asked not to be mailed,
 * the automatic email flows, review requests and Discord announcements. Each tab
 * is a component of its own; the tags, the server side conversions and the ad
 * spend stay under Settings › Marketing.
 */
import { h } from '../vendor/preact.mjs';
import htm from '../vendor/htm.mjs';
import { CampaignsTab } from '../components/staff-marketing-campaigns.js';
import { FlowsTab } from '../components/staff-marketing-flows.js';
import { ReferralsTab } from '../components/staff-marketing-referrals.js';
import { ReviewsTab } from '../components/staff-marketing-reviews.js';
import { SubscribersTab } from '../components/staff-marketing-subscribers.js';
import { can, useMe } from '../lib/staff-view.js';
import { EmptyState, StaffPage, Tabs, useTab } from '../components/staff-ui.js';

const html = htm.bind(h);

const TABS = [
  { key: 'campaigns', label: 'Campaigns', icon: 'link' },
  { key: 'referrals', label: 'Referrals', icon: 'gift', admin: true },
  { key: 'subscribers', label: 'Subscribers', icon: 'mail', admin: true },
  { key: 'flows', label: 'Email flows', icon: 'zap', admin: true },
  { key: 'reviews', label: 'Reviews and announcements', icon: 'star', admin: true },
];

/** The address words a tab keeps for itself (its period, filters and page). Switching tabs drops them, so one tab never reads another's. */
const TAB_WORDS = /^(show|find|page|range|from|to|currency|status|q|offset|lead_.*|list_.*|log_.*)$/;

function clearTabWords() {
  const url = new URL(window.location.href);
  for (const key of [...url.searchParams.keys()]) if (TAB_WORDS.test(key)) url.searchParams.delete(key);
  window.history.replaceState(window.history.state, '', url.pathname + url.search + url.hash);
}

export function StaffMarketingPage() {
  const me = useMe();
  const admin = !me || can(me, 'admin');
  const visible = TABS.filter((tab) => admin || !tab.admin);
  const [asked, setAsked] = useTab(TABS, 'campaigns');
  // A member below admin who follows a link to an admin tab lands on Campaigns, with Campaigns selected.
  const tab = visible.some((entry) => entry.key === asked) ? asked : 'campaigns';
  const setTab = (next) => {
    clearTabWords();
    setAsked(next);
  };

  if (me && !can(me, 'billing')) {
    return html`
      <${StaffPage} icon="trending-up" title="Marketing" subtitle="Campaign links, referrals, subscribers and automatic emails">
        <${EmptyState} icon="lock" title="Billing or higher" body="Marketing tools are for billing, admin and owner members. Ask one of them for what you need." />
      <//>
    `;
  }

  return html`
    <${StaffPage} icon="trending-up" title="Marketing" subtitle="Campaign links, referrals, subscribers and automatic emails">
      <${Tabs} tabs=${visible} value=${tab} onChange=${setTab} ariaLabel="Marketing" />
      ${tab === 'campaigns' && html`<${CampaignsTab} me=${me} />`}
      ${tab === 'referrals' && html`<${ReferralsTab} me=${me} />`}
      ${tab === 'subscribers' && html`<${SubscribersTab} me=${me} />`}
      ${tab === 'flows' && html`<${FlowsTab} me=${me} />`}
      ${tab === 'reviews' && html`<${ReviewsTab} me=${me} />`}
    <//>
  `;
}
