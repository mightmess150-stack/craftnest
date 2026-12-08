











import'./lib/legacy-storage.js';
import{h,render,Fragment}from'./vendor/preact.mjs';
import htm from'./vendor/htm.mjs';
import{
Router,
currentRoute,
getCurrentPath,
isPanelRoute,
registerRoutes,
navigate,
prefetchRoute,
primeComponent,
readsCopy,
startCopyOnStorefrontRoute,
warmCurrentRoute,
}from'./router.js';
import{ToastContainer}from'./components/toast.js';
import{ConsentBanner}from'./components/consent-banner.js';
import{LeaveGuardHost}from'./components/leave-guard.js';
import{isLoggedIn,onAuthStorageChange}from'./auth.js';
import{isStaffLoggedIn,onStaffAuthStorageChange}from'./staff-auth.js';
import{ensureStylesheet}from'./lib/stylesheets.js';
import{loadBranding}from'./lib/branding.js';
import{initI18nChrome,initI18nRest,splitLocale,whenNamespacesReady}from'./lib/i18n.js';
import{loadNotices}from'./lib/notices.js';
import{ME}from'./lib/account-data.js';
import{warm}from'./lib/panel-resource.js';
import{clearAllDrafts}from'./lib/support-sync.js';
import{initTags}from'./lib/tags.js';
import{ensureLoaded as loadDisplayCurrency}from'./lib/display-currency.js';

const html=htm.bind(h);



document.documentElement.classList.add('mcsh-js-started');



initTags();




if(!/^\/staff(\/|$)/.test(location.pathname))loadDisplayCurrency();


if(/[?&](?:coupon|code)=/.test(location.search))import('./lib/coupon-link.js').then((link)=>link.captureCouponLink());


if(/[?&]ref=/.test(location.search)){
loadBranding().then((branding)=>{
if(branding?.referrals?.enabled===true)import('./lib/ref-link.js').then((link)=>link.captureRefLink({branding}));
});
}

onAuthStorageChange({
onLogout(){
clearAllDrafts();
location.reload();
},
onLogin(){
clearAllDrafts();
location.reload();
},
});

onStaffAuthStorageChange({
onLogout(){location.reload();},
onLogin(){location.reload();},
});


function primeCommunity(m){
primeComponent('community',m.CommunityHubPage);
primeComponent('community-servers',m.CommunityServersPage);
primeComponent('community-server',m.CommunityServerDetailPage);
}

function primeForum(m){
primeComponent('community-forum',m.ForumIndexPage);
primeComponent('community-forum-legacy',m.ForumLegacyRedirect);
primeComponent('community-forum-board',m.ForumBoardPage);
primeComponent('community-forum-thread',m.ForumThreadPage);
primeComponent('community-forum-new',m.ForumNewThreadPage);
primeComponent('community-forum-search',m.ForumSearchPage);
primeComponent('community-forum-latest',m.ForumLatestPage);
primeComponent('community-forum-tag',m.ForumTagPage);
primeComponent('community-forum-subscriptions',m.ForumSubscriptionsPage);
primeComponent('community-forum-moderation',m.ForumModerationPage);
}

function primeMembers(m){
primeComponent('community-members',m.CommunityMembersPage);
primeComponent('community-member',m.CommunityMemberProfilePage);
primeComponent('community-member-legacy',m.MemberLegacyRedirect);
primeComponent('community-profile-settings',m.CommunityProfileSettingsPage);
}

function primeCommunityGuides(m){
primeComponent('community-guides',m.CommunityGuidesDirectoryPage);
primeComponent('community-guide',m.CommunityGuideDetailPage);
primeComponent('community-guides-new',m.CommunityGuideNewPage);
primeComponent('community-guides-mine',m.CommunityGuidesMinePage);
primeComponent('community-guides-mod',m.CommunityGuidesModerationPage);
primeComponent('community-guides-edit',m.CommunityGuideEditPage);
}

function primeAccount(m){
primeComponent('account',m.AccountPage);
primeComponent('account-autopay',m.AutoPayPage);
primeComponent('account-autopay-detail',m.AutoPayDetailPage);
primeComponent('account-billing',m.BillingRedirect);
primeComponent('account-subscriptions',m.SubscriptionsRedirect);
}

function primeProfile(m){
primeComponent('account-profile',m.ProfilePage);
}

function primeSubscriptions(m){
primeComponent('account-subscription',m.SubscriptionDetailPage);
}

function primeInvoices(m){
primeComponent('account-invoices',m.InvoicesPage);
primeComponent('account-invoice',m.InvoiceDetailPage);
}

function primeSupport(m){
primeComponent('support',m.SupportHubPage);
primeComponent('support-tickets',m.SupportInboxPage);
primeComponent('support-new',m.SupportNewPage);
primeComponent('support-thread',m.SupportThreadPage);
}

const auth=(m)=>m;

registerRoutes([

{path:'/',module:'home',css:'home',ns:['home','products'],skeleton:'home',load:()=>import('./pages/home.js').then((m)=>m.HomePage)},
{path:'/products',module:'products',css:'products',ns:['home','products'],skeleton:'marketing',load:()=>import('./pages/products.js').then((m)=>m.ProductsPage)},
{path:'/email',module:'email',ns:['account'],skeleton:'marketing',load:()=>import('./pages/mail.js').then((m)=>m.EmailPlansPage)},
{path:'/object-storage',module:'object-storage',ns:['account'],skeleton:'marketing',load:()=>import('./pages/object-storage.js').then((m)=>m.ObjectStoragePlansPage)},
{path:'/products/external-server/purchase',module:'external-checkout',auth:true,skeleton:'form',load:()=>import('./pages/external-server-checkout.js').then((m)=>m.ExternalServerCheckoutPage)},
{path:'/products/:planSlug/purchase',module:'checkout',skeleton:'form',load:()=>import('./pages/checkout.js').then((m)=>m.CheckoutPage)},
{path:'/create-free-server',module:'create-free-server',ns:['server','products','home','payment','account','auth','errors'],skeleton:'form',load:()=>import('./pages/create-free-server.js').then((m)=>m.CreateFreeServerPage)},
{path:'/minecraft-server-list',module:'server-list-redirect',skeleton:'cards',load:()=>import('./pages/community.js').then((m)=>{primeCommunity(m);return m.ServerListRedirect;})},
{path:'/status',module:'status',css:'status',ns:[],skeleton:'cards',load:()=>import('./pages/status.js').then((m)=>m.StatusPage)},
{path:'/downloads',module:'downloads',css:'simple-pages',ns:[],skeleton:'marketing',load:()=>import('./pages/simple-pages.js').then((m)=>m.DownloadsPage)},
{path:'/careers',module:'careers',css:'simple-pages',ns:[],skeleton:'marketing',load:()=>import('./pages/simple-pages.js').then((m)=>m.CareersPage)},


{path:'/tos',module:'legal-tos',css:'legal',ns:[],skeleton:'article',load:()=>import('./pages/legal.js').then((m)=>m.TOSPage)},
{path:'/privacy',module:'legal-privacy',css:'legal',ns:[],skeleton:'article',load:()=>import('./pages/legal.js').then((m)=>m.PrivacyPolicy)},
{path:'/refund-policy',module:'legal-refund',css:'legal',ns:[],skeleton:'article',load:()=>import('./pages/legal.js').then((m)=>m.RefundPolicyPage)},
{path:'/contact',module:'legal-contact',css:'legal',ns:[],skeleton:'article',load:()=>import('./pages/legal.js').then((m)=>m.ContactPage)},


{path:'/login',module:'auth-login',css:'auth-pages',ns:['auth'],skeleton:'auth',load:()=>import('./pages/auth-pages.js').then((m)=>m.LoginPage)},
{path:'/signup',module:'auth-signup',css:'auth-pages',ns:['auth'],skeleton:'auth',load:()=>import('./pages/auth-pages.js').then((m)=>m.SignupPage)},
{path:'/auth/callback',module:'auth-callback',css:'auth-pages',ns:['auth'],skeleton:'auth',load:()=>import('./pages/auth-pages.js').then((m)=>m.OAuthCallbackPage)},
{path:'/forgot-password',module:'auth-forgot',css:'auth-pages',ns:['auth'],skeleton:'auth',load:()=>import('./pages/auth-pages.js').then((m)=>m.ForgotPasswordPage)},
{path:'/verify-email',module:'auth-verify',css:'auth-pages',ns:['auth'],skeleton:'auth',load:()=>import('./pages/auth-pages.js').then((m)=>m.VerifyEmailPage)},
{path:'/verify',module:'auth-verify',css:'auth-pages',ns:['auth'],skeleton:'auth',load:()=>import('./pages/auth-pages.js').then((m)=>m.VerifyEmailPage)},
{path:'/migrate',module:'auth-migrate',ns:['auth','migrate'],skeleton:'auth',load:()=>import('./pages/migrate.js').then((m)=>m.MigratePage)},
{path:'/unsubscribe',module:'unsubscribe',shell:'bare',ns:[],skeleton:'auth',load:()=>import('./pages/unsubscribe.js').then((m)=>m.UnsubscribePage)},


{path:'/community',module:'community',ns:['community','errors'],skeleton:'cards',load:()=>import('./pages/community.js').then((m)=>{primeCommunity(m);return m.CommunityHubPage;})},
{path:'/community/servers',module:'community-servers',ns:['community','errors'],skeleton:'cards',load:()=>import('./pages/community.js').then((m)=>{primeCommunity(m);return m.CommunityServersPage;})},
{path:'/community/servers/:listingSlug',module:'community-server',skeleton:'article',load:()=>import('./pages/community.js').then((m)=>{primeCommunity(m);return m.CommunityServerDetailPage;})},
{path:'/community/guides',module:'community-guides',ns:['community','errors'],skeleton:'guides',load:()=>import('./pages/community-guides.js').then((m)=>{primeCommunityGuides(m);return m.CommunityGuidesDirectoryPage;})},
{path:'/community/guides/new',module:'community-guides-new',auth:true,skeleton:'form',load:()=>import('./pages/community-guides.js').then((m)=>{primeCommunityGuides(m);return m.CommunityGuideNewPage;})},
{path:'/community/guides/mine',module:'community-guides-mine',auth:true,skeleton:'list',load:()=>import('./pages/community-guides.js').then((m)=>{primeCommunityGuides(m);return m.CommunityGuidesMinePage;})},
{path:'/community/guides/moderation',module:'community-guides-mod',auth:true,skeleton:'list',load:()=>import('./pages/community-guides.js').then((m)=>{primeCommunityGuides(m);return m.CommunityGuidesModerationPage;})},
{path:'/community/guides/:slug/edit',module:'community-guides-edit',auth:true,skeleton:'form',load:()=>import('./pages/community-guides.js').then((m)=>{primeCommunityGuides(m);return m.CommunityGuideEditPage;})},
{path:'/community/guides/:slug',module:'community-guide',skeleton:'article',load:()=>import('./pages/community-guides.js').then((m)=>{primeCommunityGuides(m);return m.CommunityGuideDetailPage;})},











{path:'/community/forum',module:'community-forum',skeleton:'cards',load:()=>import('./pages/community-forum.js').then((m)=>{primeForum(m);return m.ForumIndexPage;})},
{path:'/community/new',module:'community-forum-new',auth:true,skeleton:'form',load:()=>import('./pages/community-forum.js').then((m)=>{primeForum(m);return m.ForumNewThreadPage;})},
{path:'/community/search',module:'community-forum-search',skeleton:'cards',load:()=>import('./pages/community-forum.js').then((m)=>{primeForum(m);return m.ForumSearchPage;})},
{path:'/community/latest',module:'community-forum-latest',skeleton:'cards',load:()=>import('./pages/community-forum.js').then((m)=>{primeForum(m);return m.ForumLatestPage;})},
{path:'/community/subscriptions',module:'community-forum-subscriptions',auth:true,skeleton:'cards',load:()=>import('./pages/community-forum.js').then((m)=>{primeForum(m);return m.ForumSubscriptionsPage;})},
{path:'/community/moderation',module:'community-forum-moderation',auth:true,skeleton:'list',load:()=>import('./pages/community-forum.js').then((m)=>{primeForum(m);return m.ForumModerationPage;})},


{path:'/community/tags/:tag',module:'community-forum-tag',skeleton:'cards',load:()=>import('./pages/community-forum.js').then((m)=>{primeForum(m);return m.ForumTagPage;})},
{path:'/community/members/settings',module:'community-profile-settings',auth:true,skeleton:'form',load:()=>import('./pages/community-members.js').then((m)=>{primeMembers(m);return m.CommunityProfileSettingsPage;})},
{path:'/community/members',module:'community-members',skeleton:'cards',load:()=>import('./pages/community-members.js').then((m)=>{primeMembers(m);return m.CommunityMembersPage;})},

{path:'/community/users/:handle',module:'community-member',skeleton:'article',load:()=>import('./pages/community-members.js').then((m)=>{primeMembers(m);return m.CommunityMemberProfilePage;})},





{path:'/community/u/:handle',module:'community-member-legacy',skeleton:'article',load:()=>import('./pages/community-members.js').then((m)=>{primeMembers(m);return m.MemberLegacyRedirect;})},
{path:'/community/forum/:rest*',module:'community-forum-legacy',skeleton:'cards',load:()=>import('./pages/community-forum.js').then((m)=>{primeForum(m);return m.ForumLegacyRedirect;})},
{path:'/community/:boardSlug/:threadSlug',module:'community-forum-thread',skeleton:'article',load:()=>import('./pages/community-forum.js').then((m)=>{primeForum(m);return m.ForumThreadPage;})},
{path:'/community/:boardSlug',module:'community-forum-board',skeleton:'cards',load:()=>import('./pages/community-forum.js').then((m)=>{primeForum(m);return m.ForumBoardPage;})},


{path:'/servers',module:'servers',auth:true,skeleton:'list',load:()=>import('./pages/servers.js').then((m)=>m.ServersPage)},


{path:'/snapshots',module:'snapshots',auth:true,skeleton:'list',load:()=>import('./pages/snapshots.js').then((m)=>m.SnapshotsPage)},
{path:'/external-servers',module:'external-servers-redirect',auth:true,skeleton:'list',load:()=>import('./pages/servers.js').then((m)=>m.ExternalServersRedirect)},


{path:'/external-servers/:id',module:'external-server-detail',auth:true,skeleton:'detail',load:()=>import('./pages/external-server-detail.js').then((m)=>m.ExternalServerDetailPage)},
{path:'/servers/:id/installing',module:'server-installing',auth:true,skeleton:'workspace',load:()=>import('./pages/server-detail.js').then((m)=>m.ServerInstallationPage)},
{path:'/servers/:id/resuming',module:'server-resuming',auth:true,skeleton:'workspace',load:()=>import('./pages/server-detail.js').then((m)=>m.ResumingServerPage)},



{path:'/servers/:id/schedules/:scheduleId',module:'server-detail',auth:true,skeleton:'workspace',load:()=>import('./pages/server-detail.js').then((m)=>m.ServerDetailPage)},
{path:'/servers/:id/directory/:dir*',module:'server-detail',auth:true,skeleton:'workspace',load:()=>import('./pages/server-detail.js').then((m)=>m.ServerDetailPage)},
{path:'/servers/:id',module:'server-detail',auth:true,skeleton:'workspace',load:()=>import('./pages/server-detail.js').then((m)=>m.ServerDetailPage)},


{path:'/account',module:'account',auth:true,skeleton:'list',load:()=>import('./pages/account.js').then((m)=>{primeAccount(m);return m.AccountPage;})},
{path:'/account/billing',module:'account-billing',auth:true,skeleton:'list',load:()=>import('./pages/account.js').then((m)=>{primeAccount(m);return m.BillingRedirect;})},
{path:'/account/invoices',module:'account-invoices',auth:true,skeleton:'list',load:()=>import('./pages/invoices.js').then((m)=>{primeInvoices(m);return m.InvoicesPage;})},
{path:'/account/invoices/:invoiceId',module:'account-invoice',auth:true,skeleton:'detail',load:()=>import('./pages/invoices.js').then((m)=>{primeInvoices(m);return m.InvoiceDetailPage;})},



{path:'/account/subscriptions',module:'account-subscriptions',auth:true,skeleton:'list',redirect:'/account',load:()=>import('./pages/account.js').then((m)=>{primeAccount(m);return m.SubscriptionsRedirect;})},
{path:'/account/subscriptions/:subscriptionId',module:'account-subscription',auth:true,skeleton:'detail',load:()=>import('./pages/subscriptions.js').then((m)=>{primeSubscriptions(m);return m.SubscriptionDetailPage;})},
{path:'/account/auto-pay',module:'account-autopay',auth:true,skeleton:'list',load:()=>import('./pages/account.js').then((m)=>{primeAccount(m);return m.AutoPayPage;})},
{path:'/account/auto-pay/:paynowSubId',module:'account-autopay-detail',auth:true,skeleton:'detail',load:()=>import('./pages/account.js').then((m)=>{primeAccount(m);return m.AutoPayDetailPage;})},
{path:'/account/profile',module:'account-profile',auth:true,skeleton:'form',load:()=>import('./pages/profile.js').then((m)=>{primeProfile(m);return m.ProfilePage;})},

{path:'/account/ips/order',module:'account-ips-order',auth:true,skeleton:'form',redirect:'/servers?tab=networking&view=order',load:()=>import('./pages/ips.js').then((m)=>m.OrderIpPage)},
{path:'/account/ips/:serviceId',module:'account-ip',auth:true,skeleton:'detail',redirect:'/servers?tab=networking',load:()=>import('./pages/ips.js').then((m)=>m.IpDetailPage)},
{path:'/account/ips',module:'account-ips',auth:true,skeleton:'list',redirect:'/servers?tab=networking',load:()=>import('./pages/ips.js').then((m)=>m.IpsPage)},
{path:'/account/mail',module:'account-mail',auth:true,skeleton:'list',load:()=>import('./pages/mail.js').then((m)=>m.MailServicesPage)},
{path:'/account/mail/:id',module:'account-mail-panel',auth:true,skeleton:'detail',load:()=>import('./pages/mail.js').then((m)=>m.MailPanelPage)},
{path:'/account/mail/:id/:tab',module:'account-mail-panel',auth:true,skeleton:'detail',load:()=>import('./pages/mail.js').then((m)=>m.MailPanelPage)},
{path:'/account/object-storage',module:'account-object-storage',auth:true,skeleton:'list',load:()=>import('./pages/object-storage.js').then((m)=>m.ObjectStorageServicesPage)},
{path:'/account/object-storage/:id',module:'account-object-storage-panel',auth:true,skeleton:'detail',load:()=>import('./pages/object-storage.js').then((m)=>m.ObjectStoragePanelPage)},
{path:'/account/object-storage/:id/buckets/:bucketId',module:'account-object-storage-bucket',auth:true,skeleton:'detail',load:()=>import('./pages/object-storage-buckets.js').then((m)=>m.ObjectStorageBucketPage)},
{path:'/account/object-storage/:id/:tab',module:'account-object-storage-panel',auth:true,skeleton:'detail',load:()=>import('./pages/object-storage.js').then((m)=>m.ObjectStoragePanelPage)},



{path:'/support',module:'support',panelWhenSignedIn:true,skeleton:'list',load:()=>import('./pages/support.js').then((m)=>{primeSupport(m);return m.SupportHubPage;})},
{path:'/support/new',module:'support-new',panelWhenSignedIn:true,skeleton:'form',load:()=>import('./pages/support.js').then((m)=>{primeSupport(m);return m.SupportNewPage;})},
{path:'/support/tickets',module:'support-tickets',panelWhenSignedIn:true,skeleton:'list',load:()=>import('./pages/support.js').then((m)=>{primeSupport(m);return m.SupportInboxPage;})},
{path:'/support/priority',module:'support-priority',skeleton:'marketing',load:()=>import('./pages/priority-support.js').then((m)=>m.PrioritySupportPage)},
{path:'/support/:id',module:'support-thread',panelWhenSignedIn:true,skeleton:'detail',load:()=>import('./pages/support.js').then((m)=>{primeSupport(m);return m.SupportThreadPage;})},





{path:'/reset-password',module:'auth-reset',css:'auth-pages',ns:['auth'],skeleton:'auth',load:()=>import('./pages/auth-pages.js').then((m)=>m.ResetPasswordPage)},
{path:'/billing/invoices/:invoiceId',module:'compat-invoice',auth:true,skeleton:'detail',load:()=>import('./pages/compat-links.js').then((m)=>m.InvoiceLink)},
{path:'/services/:id',module:'compat-service',auth:true,skeleton:'detail',load:()=>import('./pages/compat-links.js').then((m)=>m.ServiceLink)},
{path:'/services/:id/:tab',module:'compat-service',auth:true,skeleton:'detail',load:()=>import('./pages/compat-links.js').then((m)=>m.ServiceLink)},


{path:'/staff/login',module:'staff-auth-login',ns:[],skeleton:'auth',shell:'bare',load:()=>import('./pages/staff-auth.js').then((m)=>m.StaffLoginPage)},
{path:'/staff/forgot-password',module:'staff-auth-forgot',ns:[],skeleton:'auth',shell:'bare',load:()=>import('./pages/staff-auth.js').then((m)=>m.StaffForgotPage)},
{path:'/staff/reset-password',module:'staff-auth-reset',ns:[],skeleton:'auth',shell:'bare',load:()=>import('./pages/staff-auth.js').then((m)=>m.StaffResetPage)},
{path:'/staff',module:'staff-home',staff:true,ns:[],skeleton:'list',load:()=>import('./pages/staff-home.js').then((m)=>m.StaffHomePage)},
{path:'/staff/customers',module:'staff-customers',staff:true,ns:[],skeleton:'list',load:()=>import('./pages/staff-customers.js').then((m)=>m.StaffCustomersPage)},
{path:'/staff/customers/:id',module:'staff-customer',staff:true,ns:[],skeleton:'detail',load:()=>import('./pages/staff-customer.js').then((m)=>m.StaffCustomerPage)},
{path:'/staff/abuse',module:'staff-abuse',staff:true,ns:[],skeleton:'list',load:()=>import('./pages/staff-abuse.js').then((m)=>m.StaffAbusePage)},
{path:'/staff/mail',module:'staff-mail',staff:true,ns:[],skeleton:'list',load:()=>import('./pages/staff-mail.js').then((m)=>m.StaffMailPage)},
{path:'/staff/mail/:id',module:'staff-mail-tenant',staff:true,ns:[],skeleton:'detail',load:()=>import('./pages/staff-mail.js').then((m)=>m.StaffMailTenantPage)},
{path:'/staff/orders',module:'staff-orders',staff:true,ns:[],skeleton:'list',load:()=>import('./pages/staff-orders.js').then((m)=>m.StaffOrdersPage)},
{path:'/staff/orders/:id',module:'staff-order',staff:true,ns:[],skeleton:'detail',load:()=>import('./pages/staff-orders.js').then((m)=>m.StaffOrderPage)},
{path:'/staff/invoices',module:'staff-invoices',staff:true,ns:[],skeleton:'list',load:()=>import('./pages/staff-invoices.js').then((m)=>m.StaffInvoicesPage)},
{path:'/staff/invoices/:id',module:'staff-invoice',staff:true,ns:[],skeleton:'detail',load:()=>import('./pages/staff-invoices.js').then((m)=>m.StaffInvoicePage)},
{path:'/staff/payments',module:'staff-payments',staff:true,ns:[],skeleton:'list',load:()=>import('./pages/staff-payments.js').then((m)=>m.StaffPaymentsPage)},
{path:'/staff/refunds',module:'staff-refunds',staff:true,ns:[],skeleton:'list',load:()=>import('./pages/staff-refunds.js').then((m)=>m.StaffRefundsPage)},
{path:'/staff/inbox',module:'staff-inbox',staff:true,ns:[],skeleton:'list',load:()=>import('./pages/staff-inbox.js').then((m)=>m.StaffInboxPage)},
{path:'/staff/inbox/canned',module:'staff-canned',staff:true,ns:[],skeleton:'list',load:()=>import('./pages/staff-canned.js').then((m)=>m.StaffCannedPage)},
{path:'/staff/inbox/analytics',module:'staff-support-analytics',staff:true,ns:[],skeleton:'list',load:()=>import('./pages/staff-support-analytics.js').then((m)=>m.StaffSupportAnalyticsPage)},
{path:'/staff/inbox/:id',module:'staff-thread',staff:true,ns:[],skeleton:'thread',load:()=>import('./pages/staff-thread.js').then((m)=>m.StaffThreadPage)},
{path:'/staff/servers',module:'staff-servers',staff:true,ns:[],skeleton:'list',load:()=>import('./pages/staff-servers.js').then((m)=>m.StaffServersPage)},
{path:'/staff/servers/:uuid',module:'staff-server',staff:true,ns:[],skeleton:'workspace',load:()=>import('./pages/staff-server.js').then((m)=>m.StaffServerPage)},
{path:'/staff/team',module:'staff-team',staff:true,ns:[],skeleton:'list',load:()=>import('./pages/staff-team.js').then((m)=>m.StaffTeamPage)},
{path:'/staff/me',module:'staff-me',staff:true,ns:[],skeleton:'detail',load:()=>import('./pages/staff-me.js').then((m)=>m.StaffMePage)},
{path:'/staff/activity',module:'staff-activity',staff:true,ns:[],skeleton:'list',load:()=>import('./pages/staff-activity.js').then((m)=>m.StaffActivityPage)},
{path:'/staff/assistant',module:'staff-assistant',staff:true,ns:[],skeleton:'list',load:()=>import('./pages/staff-assistant.js').then((m)=>m.StaffAssistantPage)},
{path:'/staff/assistant/:uuid',module:'staff-assistant-chat',staff:true,ns:[],skeleton:'detail',load:()=>import('./pages/staff-assistant.js').then((m)=>m.StaffAssistantChatPage)},
{path:'/staff/insights',module:'staff-insights',staff:true,ns:[],skeleton:'list',load:()=>import('./pages/staff-insights.js').then((m)=>m.StaffInsightsPage)},
{path:'/staff/marketing',module:'staff-marketing',staff:true,ns:[],skeleton:'detail',load:()=>import('./pages/staff-marketing.js').then((m)=>m.StaffMarketingPage)},
{path:'/staff/insights/reports',module:'staff-reports',staff:true,ns:[],skeleton:'list',load:()=>import('./pages/staff-reports.js').then((m)=>m.StaffReportsPage)},
{path:'/staff/live',module:'staff-live',staff:true,ns:[],skeleton:'list',load:()=>import('./pages/staff-live.js').then((m)=>m.StaffLivePage)},
{path:'/staff/alerts',module:'staff-alerts',staff:true,ns:[],skeleton:'list',load:()=>import('./pages/staff-alerts.js').then((m)=>m.StaffAlertsPage)},
{path:'/staff/community',module:'staff-community',staff:true,ns:[],skeleton:'list',load:()=>import('./pages/staff-community.js').then((m)=>m.StaffCommunityPage)},
{path:'/staff/chat',module:'staff-chat',staff:true,ns:[],skeleton:'list',load:()=>import('./pages/staff-chat.js').then((m)=>m.StaffChatPage)},
{path:'/staff/notices',module:'staff-notices',staff:true,ns:[],skeleton:'list',load:()=>import('./pages/staff-notices.js').then((m)=>m.StaffNoticesPage)},
{path:'/staff/coupons',module:'staff-coupons',staff:true,ns:[],skeleton:'list',load:()=>import('./pages/staff-coupons.js').then((m)=>m.StaffCouponsPage)},
{path:'/staff/settings',module:'staff-settings',staff:true,ns:[],skeleton:'detail',load:()=>import('./pages/staff-settings.js').then((m)=>m.StaffSettingsPage)},
]);


function spaHref(target){
const a=target?.closest?.('a');
if(!a)return null;
const href=a.getAttribute('href');
if(!href||href.startsWith('http')||href.startsWith('mailto:')||href.startsWith('#')){
return null;
}
if(a.target==='_blank'||a.hasAttribute('download'))return null;

if(a.hasAttribute('hreflang'))return null;
return href;
}

document.addEventListener('click',(e)=>{
if(e.defaultPrevented)return;
const href=spaHref(e.target);
if(!href)return;
if(e.metaKey||e.ctrlKey||e.shiftKey)return;
e.preventDefault();
navigate(href);
});


const _warmed=new Set();

function warmCommunityData(path){
if(path!=='/community'&&!path.startsWith('/community/'))return;
import('./lib/community-store.js').then((m)=>m.warm()).catch(()=>{});
}


function warmAccountData(path){
if(!isLoggedIn()||!/^\/(account|support)(\/|$)/.test(path))return;
import('./lib/account-data.js').then((m)=>m.warmPath(path)).catch(()=>{});
}

function warmFrom(target){
const href=spaHref(target);
if(!href)return;

const path=splitLocale(href.split('?')[0].split('#')[0]).path;
if(_warmed.has(path))return;
_warmed.add(path);
prefetchRoute(path);
warmCommunityData(path);
warmAccountData(path);
}

document.addEventListener('pointerover',(e)=>warmFrom(e.target),{passive:true});
document.addEventListener('focusin',(e)=>warmFrom(e.target));
document.addEventListener('pointerdown',(e)=>warmFrom(e.target),{passive:true});

function App(){
return html`
    <${Fragment}>
      <${Router} />
      <${ToastContainer} />
      <${LeaveGuardHost} />
      <${ConsentBanner} />
    <//>
  `;
}

function paintBootError(root){
if(!root)return;
document.documentElement.classList.add('mcsh-boot-show');
root.innerHTML=`
    <div class="mcsh-boot-fallback" id="mcsh-boot">
      <nav class="mcsh-header">
        <div class="mcsh-header__wrap">
          <div class="mcsh-header__row">
            <div class="mcsh-header__left">
              <a class="mcsh-brand" href="/">MCServerHost</a>
              <div class="mcsh-nav">
                <a href="/">Home</a>
                <a href="/products">Create Server</a>
                <a href="/community">Community</a>
              </div>
            </div>
            <div class="mcsh-header__actions">
              <a class="mcsh-login" href="/login">Login</a>
              <a class="mcsh-signup" href="/signup">Sign Up</a>
            </div>
          </div>
        </div>
      </nav>
      <div class="mcsh-boot-error" id="mcsh-boot-error">
        <p>Something blocked the panel from starting. Check your connection, disable content blockers for this site, then try again.</p>
        <nav aria-label="Recovery">
          <a class="mcsh-boot-primary" href="/">Retry</a>
          <a href="/products">View plans</a>
        </nav>
      </div>
    </div>`;
}

function mountApp(){
const root=document.getElementById('app');
if(!root)return;



const landing=currentRoute();
document.documentElement.classList.toggle(
'mcsh-panel-route',
Boolean(landing)&&isPanelRoute(landing,getCurrentPath(),isLoggedIn()),
);
const fallbackHtml=root.innerHTML;
try{

root.replaceChildren();
render(html`<${App} />`,root);
document.documentElement.classList.add('mcsh-app-ready');
}catch(err){
console.error('MCServerHost app failed to mount',err);
document.documentElement.classList.remove('mcsh-app-ready');
document.documentElement.classList.add('mcsh-boot-show');
if(fallbackHtml&&fallbackHtml.trim()){
root.innerHTML=fallbackHtml;
const el=document.getElementById('mcsh-boot-error');
if(el)el.hidden=false;
}else{
paintBootError(root);
}
}
}






const NOTICE_WAIT_MS=1500;






const ME_WAIT_MS=1500;


const STYLESHEET_WAIT_MS=8000;









function stylesheetReady(){
const preloads=Array.from(
document.querySelectorAll('link[rel="preload"][as="style"][data-stylesheet]'),
);
if(!preloads.length)return Promise.resolve();
const linked=preloads.map((preload)=>new Promise((resolve)=>{
const sheet=document.createElement('link');
sheet.rel='stylesheet';
sheet.href=preload.href;
sheet.addEventListener('load',resolve,{once:true});
sheet.addEventListener('error',resolve,{once:true});
preload.after(sheet);
}));
return Promise.race([
Promise.all(linked),
new Promise((resolve)=>{setTimeout(resolve,STYLESHEET_WAIT_MS);}),
]);
}






async function boot(){




const staffRoute=!readsCopy(currentRoute());
const styled=stylesheetReady();


const sessionStyled=isLoggedIn()||isStaffLoggedIn()?ensureStylesheet('app'):null;
const chromeLoad=initI18nChrome().catch((err)=>{
console.error('MCServerHost chrome translations failed to load',err);
});
const chromeReady=staffRoute?null:chromeLoad;
const noticesReady=staffRoute?null:Promise.race([
loadNotices(),
new Promise((resolve)=>{setTimeout(resolve,NOTICE_WAIT_MS);}),
]);
const meReady=isLoggedIn()&&!staffRoute
?Promise.race([warm(ME.key,ME.load),new Promise((resolve)=>{setTimeout(resolve,ME_WAIT_MS);})])
:null;
const landingReady=warmCurrentRoute().catch((err)=>{
console.error('MCServerHost route warm failed',err);
});
await Promise.all([styled,sessionStyled,chromeReady,noticesReady,meReady]);
mountApp();
const loadRest=()=>{
initI18nRest().catch((err)=>{
console.error('MCServerHost translations failed to load',err);
});
};
if(staffRoute){

whenNamespacesReady(['errors']).catch(()=>{});

startCopyOnStorefrontRoute(loadRest);
return;
}



if(Array.isArray(currentRoute()?.ns)){
landingReady.then(()=>afterLoad(loadRest));
}else{
loadRest();
}
}


function afterLoad(fn){
const idle=()=>{
if(typeof requestIdleCallback==='function')requestIdleCallback(fn,{timeout:2000});
else setTimeout(fn,0);
};
if(document.readyState==='complete')idle();
else window.addEventListener('load',idle,{once:true});
}

boot();

export{auth};
