








const BRAND='MCServerHost';
const NOINDEX='noindex, nofollow';

const NOINDEX_FOLLOW='noindex, follow';

export function buildTitle(page,section){
return[page,section,BRAND].filter(Boolean).join(' | ');
}






function localizedTitle(page){
return page.includes(BRAND)?page:buildTitle(page);
}








let translateMeta=null;

export function setMetaTranslator(fn){
translateMeta=typeof fn==='function'?fn:null;
}








let localeSupport=null;

export function setLocaleSupport(support){
localeSupport=support&&typeof support.path==='function'?support:null;
}


function headLanguage(){
return(localeSupport&&localeSupport.current())||'en';
}


function hasCopies(clean){
return Boolean(localeSupport)&&localeSupport.pages.includes(clean);
}

function tx(key,fallback,vars){
const out=translateMeta?translateMeta(key,vars):'';
return out||fallback;
}


export function metaKeyFor(path){
const clean=String(path||'/').replace(/\/$/,'')||'/';
return clean==='/'?'home':clean.slice(1).replace(/\//g,'-');
}

function localizeEntry(metaKey,meta){
if(!translateMeta||!metaKey)return meta;
const title=translateMeta(`seo.${metaKey}.title`);
const description=translateMeta(`seo.${metaKey}.description`);
if(!title&&!description)return meta;
return{
...meta,
...(title?{title:localizedTitle(title)}:{}),
...(description?{description}:{}),
};
}

const HUB_META={
'/':{
title:'MCServerHost: Free Minecraft Server Hosting',
description:
'MCServerHost gives you a free Minecraft server and paid plans from 2 GB to 64 GB, with DDoS protection, instant setup and a full control panel.',
},
'/products':{
title:buildTitle('Minecraft Server Hosting Plans'),
description:
'Minecraft server plans from 2 GB to 64 GB on Budget or Performance hardware. Paper, Fabric, Forge, Bedrock and proxies on every plan.',
},
'/create-free-server':{
title:buildTitle('Create a Free Minecraft Server'),
description:
'Start a free Minecraft server with 4 GB RAM and DDoS protection. No card needed. Move to a paid plan whenever your world grows.',
},
'/status':{
title:buildTitle('System Status'),
description:'Check live load, memory and disk use for every MCServerHost node, grouped by location, and read any incident that is open.',
},
'/community':{
title:buildTitle('Minecraft Community'),
description:
'Find a Minecraft server to join, read guides written by players, and chat with everyone. The same chat runs in our Discord server.',
},
'/community/servers':{
title:buildTitle('Minecraft Server List','Community'),
description:
'Public Minecraft servers you can join right now, with live player counts, ratings from players, and one address to copy.',
},
'/community/guides':{
title:buildTitle('Minecraft Guides by Players','Community'),
description:
'Setup walkthroughs, mod and performance tips, and server how-tos, written by people who run Minecraft servers themselves.',
},
'/community/guides/new':{
title:buildTitle('Write a guide','Guides'),
description:'Write a guide for the community. Drafts stay private until staff approve them.',
robots:NOINDEX,
},
'/community/guides/mine':{
title:buildTitle('My articles','Guides'),
description:'Your drafts, your published guides, and anything still waiting on staff.',
robots:NOINDEX,
},
'/community/guides/moderation':{
title:buildTitle('Moderation','Guides'),
description:'Guides and comments waiting for a moderator to look at them.',
robots:NOINDEX,
},
'/minecraft-server-list':{
title:buildTitle('Minecraft Server List','Community'),
description:
'Public Minecraft servers you can join right now, with live player counts, ratings from players, and one address to copy.',
},
'/downloads':{
title:buildTitle('Downloads'),
description:'Download the MCSH plugin and other tools that help you manage, monitor and extend your Minecraft server on MCServerHost.',
},
'/careers':{
title:buildTitle('Careers'),
description:'Join the MCServerHost support team and help Minecraft server owners. We offer flexible hours, remote work and free server hosting.',
},
'/email':{
title:buildTitle('Email Hosting and SMTP Relay'),
description:
'Mailboxes on your own domain with webmail and IMAP, plus an SMTP relay with delivery events for your servers and apps. Relay plans bill monthly.',
},
'/object-storage':{
title:buildTitle('S3-Compatible Object Storage'),
description:
'S3-compatible storage for backups, media and static files, with buckets, access keys and a file browser. Pay for what you store and request.',
},
'/refund-policy':{
title:buildTitle('Refund Policy'),
description:
'When MCServerHost refunds a payment, how downgrade credit works, and what happens to a suspended service.',
},
'/contact':{
title:buildTitle('Contact'),
description:'How to reach MCServerHost, and the company behind it.',
},
'/support/priority':{
title:buildTitle('Priority Support for Minecraft Servers'),
description:
'Add Priority Support to your MCServerHost account. Your tickets go to the front of the queue, for every Minecraft server on the account.',
},
'/tos':{
title:buildTitle('Terms of Service'),
description:
'The MCServerHost terms of service, covering accounts, hosting, billing, acceptable use and availability.',
},
'/privacy':{
title:buildTitle('Privacy Policy'),
description:'How MCServerHost collects, uses and protects account, billing and service data.',
},
'/login':{title:buildTitle('Log in'),description:'Sign in to MCServerHost.',robots:NOINDEX},
'/signup':{
title:buildTitle('Create account'),
description:'Create an MCServerHost account and deploy your first server.',
robots:NOINDEX,
},
'/forgot-password':{
title:buildTitle('Forgot password'),
description:'Reset your MCServerHost password.',
robots:NOINDEX,
},
'/reset-password':{
title:buildTitle('Reset password'),
description:'Choose a new MCServerHost password.',
robots:NOINDEX,
},
'/verify-email':{
title:buildTitle('Verify email'),
description:'Confirm your MCServerHost email address.',
robots:NOINDEX,
},
'/servers':{title:buildTitle('Servers'),description:'Your MCServerHost servers.',robots:NOINDEX},
'/account':{title:buildTitle('Client Area'),description:'Account settings.',robots:NOINDEX},
'/account/invoices':{
title:buildTitle('Invoices','Client Area'),
description:'Your invoices.',
robots:NOINDEX,
},
'/account/auto-pay':{
title:buildTitle('Auto-Pay','Client Area'),
description:'Recurring payments and schedules.',
robots:NOINDEX,
},
'/account/profile':{
title:buildTitle('Profile Settings','Client Area'),
description:'Your account information and preferences.',
robots:NOINDEX,
},
'/support':{title:buildTitle('Support'),description:'MCServerHost support tickets.',robots:NOINDEX},
'/support/tickets':{title:buildTitle('Tickets','Support'),description:'Your MCServerHost support tickets.',robots:NOINDEX},
'/support/new':{title:buildTitle('New ticket','Support'),description:'Open a MCServerHost support ticket.',robots:NOINDEX},
};

export const NOT_FOUND_META={
metaKey:'not-found',
title:buildTitle('Page not found'),
description:'That MCServerHost page does not exist.',
robots:NOINDEX,
};


const HUB_PREFIXES=[
{test:(p)=>p.startsWith('/servers/'),hub:'/servers'},
{test:(p)=>p.startsWith('/services/'),hub:'/servers'},
{test:(p)=>p.startsWith('/account/invoices'),hub:'/account/invoices'},
{test:(p)=>p.startsWith('/billing/invoices'),hub:'/account/invoices'},
{test:(p)=>p.startsWith('/account/'),hub:'/account'},
{test:(p)=>p.startsWith('/support/'),hub:'/support'},
{test:(p)=>p.startsWith('/products/'),hub:'/products'},
{test:(p)=>p.startsWith('/community/servers/'),hub:'/community/servers'},
{test:(p)=>p.startsWith('/community/guides/'),hub:'/community/guides'},
{test:(p)=>p.startsWith('/community/'),hub:'/community'},
];

function upsertMeta(selector,attribute,name,content){
let el=document.querySelector(selector);
if(!el){
el=document.createElement('meta');
el.setAttribute(attribute,name);
document.head.appendChild(el);
}
el.setAttribute('content',content);
return el;
}






function setAlternates(alternates){
document.querySelectorAll('link[rel="alternate"][hreflang]').forEach((el)=>el.remove());
if(!alternates||!alternates.length)return;

let after=document.querySelector('link[rel="canonical"]');
for(const[hreflang,path]of alternates){
const el=document.createElement('link');
el.setAttribute('rel','alternate');
el.setAttribute('hreflang',hreflang);
el.setAttribute('href',`${window.location.origin}${path}`);
if(after&&after.parentNode)after.parentNode.insertBefore(el,after.nextSibling);
else document.head.appendChild(el);
after=el;
}
}


export function alternatesFor(clean,query=''){
if(!localeSupport||!localeSupport.pages.includes(clean))return[];
const suffix=query||'';
return[
...localeSupport.languages.map((code)=>[code,localeSupport.path(`${clean}${suffix}`,code)]),
['x-default',`${clean}${suffix}`],
];
}

function setCanonical(url){
let el=document.querySelector('link[rel="canonical"]');
if(!el){
el=document.createElement('link');
el.setAttribute('rel','canonical');
document.head.appendChild(el);
}
el.setAttribute('href',url);
}

const OG_IMAGE_ALT='MCServerHost: Minecraft server hosting that just works';
const DEFAULT_IMAGE_PATH='/assets/images/og-home.jpg';
const LANGUAGE_IMAGE_PATTERN=/^\/assets\/images\/og\/og-home-[a-z]{2}\.jpg$/;







export function shareImagePath(code=headLanguage()){
const known=Boolean(localeSupport)&&Array.isArray(localeSupport.languages)&&localeSupport.languages.includes(code);
return code!=='en'&&known&&/^[a-z]{2}$/.test(code)?`/assets/images/og/og-home-${code}.jpg`:DEFAULT_IMAGE_PATH;
}


function isBrandPicture(url){
const origin=window.location.origin;
if(!String(url).startsWith(origin))return false;
const path=String(url).slice(origin.length);
return path===DEFAULT_IMAGE_PATH||LANGUAGE_IMAGE_PATTERN.test(path);
}

function ogImageAlt(){
return headLanguage()==='en'?OG_IMAGE_ALT:tx('seo.ogImageAlt',OG_IMAGE_ALT);
}






function staffOverrides(){
const out={};
try{
const el=document.querySelector('script[id="seo-staff"]');
const data=el?JSON.parse(el.textContent||'{}'):{};
for(const key of['title','description','image']){
if(typeof data[key]==='string'&&data[key].trim())out[key]=data[key].trim();
}
}catch{

}
if(out.image&&out.image.startsWith('/'))out.image=`${window.location.origin}${out.image}`;
return out;
}

const landingAddress=typeof window==='undefined'?null:`${window.location.pathname}${window.location.search}`;






function retireServedStructuredData(){
if(landingAddress===null)return;
if(`${window.location.pathname}${window.location.search}`===landingAddress)return;
document.querySelectorAll('script[type="application/ld+json"]').forEach((el)=>el.remove());
}


function setOgLocale(alternates){
if(!localeSupport||typeof localeSupport.ogLocale!=='function')return;
const code=headLanguage();
upsertMeta('meta[property="og:locale"]','property','og:locale',localeSupport.ogLocale(code));
if(alternates===undefined)return;
const wanted=alternates.length
?localeSupport.languages.filter((other)=>other!==code).map((other)=>localeSupport.ogLocale(other))
:[];
const have=Array.from(document.querySelectorAll('meta[property="og:locale:alternate"]'));
const same=have.length===wanted.length
&&have.every((el,at)=>el.getAttribute('content')===wanted[at]);
if(same)return;
have.forEach((el)=>el.remove());
const anchor=document.querySelector('meta[property="og:locale"]');
let after=anchor;
for(const value of wanted){
const el=document.createElement('meta');
el.setAttribute('property','og:locale:alternate');
el.setAttribute('content',value);
if(after&&after.parentNode)after.parentNode.insertBefore(el,after.nextSibling);
else document.head.appendChild(el);
after=el;
}
}

function removeMeta(selector){
const el=document.querySelector(selector);
if(el)el.remove();
}







function setImageDetails(ogImage,title){
const brandPicture=isBrandPicture(ogImage);
let alt;
if(brandPicture){
upsertMeta('meta[property="og:image:type"]','property','og:image:type','image/jpeg');
upsertMeta('meta[property="og:image:width"]','property','og:image:width','1200');
upsertMeta('meta[property="og:image:height"]','property','og:image:height','630');
alt=ogImageAlt();
}else{
removeMeta('meta[property="og:image:width"]');
removeMeta('meta[property="og:image:height"]');
const kind=(ogImage.split(/[?#]/)[0].match(/\.(png|jpe?g|webp|gif)$/i)||[])[1];
if(kind){
const mime=kind.toLowerCase()==='png'?'image/png':kind.toLowerCase()==='webp'?'image/webp':kind.toLowerCase()==='gif'?'image/gif':'image/jpeg';
upsertMeta('meta[property="og:image:type"]','property','og:image:type',mime);
}else{
removeMeta('meta[property="og:image:type"]');
}
alt=String(title||document.title||'').split(' | ')[0];
}
if(alt){
upsertMeta('meta[property="og:image:alt"]','property','og:image:alt',alt);
upsertMeta('meta[name="twitter:image:alt"]','name','twitter:image:alt',alt);
}
}

export function setDocumentMeta(meta={}){
retireServedStructuredData();

const{title,description,canonical,robots,image,alternates}=meta.metaKey
?localizeEntry(meta.metaKey,meta)
:meta;
if(title){
document.title=title;
upsertMeta('meta[property="og:title"]','property','og:title',title);
upsertMeta('meta[name="twitter:title"]','name','twitter:title',title);
}
if(description){
upsertMeta('meta[name="description"]','name','description',description);
upsertMeta('meta[property="og:description"]','property','og:description',description);
upsertMeta('meta[name="twitter:description"]','name','twitter:description',description);
}


const robotsEl=document.querySelector('meta[name="robots"]');
if(robots)upsertMeta('meta[name="robots"]','name','robots',robots);
else if(robotsEl)robotsEl.remove();

const url=canonical||`${window.location.origin}${window.location.pathname}`;
setCanonical(url);


if(robots)setAlternates([]);
else if(alternates!==undefined)setAlternates(alternates);
upsertMeta('meta[property="og:url"]','property','og:url',url);

setOgLocale(robots?[]:alternates);

const ogImage=image||`${window.location.origin}${shareImagePath()}`;
const shownImage=document.querySelector('meta[property="og:image"]')?.getAttribute('content');
upsertMeta('meta[property="og:image"]','property','og:image',ogImage);
upsertMeta('meta[property="og:image:secure_url"]','property','og:image:secure_url',ogImage);
upsertMeta('meta[name="twitter:image"]','name','twitter:image',ogImage);
if(shownImage!==ogImage)setImageDetails(ogImage,title);
}


const LISTING_CATEGORIES=['PvP','SMP','Skyblock','Creative','Factions','Prison','Gens','Farming','Lifesteal','Roleplay','RPG','Modded','Parkour','Box','OneBlock','Bedrock','Mining','Tycoon','Hardcore','Escape','Bedwars','Java','India','Anarchy','Skymining','Box PvP','Kit PvP','Tower Defense','Random Kits','Earth','Survival','Economy','Vanilla','Mini Games','OP','Simulator','Clicker','Towny','McMMO','PvE','Dungeon','Factory','Hub','Hangout'];
const LISTING_EDITIONS=['Java','Bedrock'];
const GUIDE_CATEGORIES=['Getting started','Gameplay','Mods','Performance','Networking','Billing'];
const MAX_INDEXABLE_PAGE=50;








function applyIndexQuery(clean,meta,search){
const isServers=clean==='/community/servers';
if(!search||(!isServers&&clean!=='/community/guides'))return meta;

const params=new URLSearchParams(search);
const known=isServers?LISTING_CATEGORIES:GUIDE_CATEGORIES;
const requestedTag=isServers?(params.get('tag')||'').trim():'';
const tag=requestedTag
?(known.find((c)=>c.toLowerCase()===requestedTag.toLowerCase())||null)
:null;
const requested=(params.get('category')||'').trim();
const category=isServers
?(requested
?(LISTING_EDITIONS.find((c)=>c.toLowerCase()===requested.toLowerCase())||null)
:null)
:(requested
?(known.find((c)=>c.toLowerCase()===requested.toLowerCase())||null)
:null);
const unknownFilter=Boolean(
(requestedTag&&!tag)||(requested&&!category),
);

const rawPage=(params.get('page')||'').trim();
const page=/^\d+$/.test(rawPage)?Number(rawPage):1;
const reordered=Boolean(
params.get('q')||params.get('sort')||params.get('difficulty')||unknownFilter,
);

const out={...meta};
let canonicalQuery='';
if(isServers&&tag)canonicalQuery=`?tag=${encodeURIComponent(tag)}`;
if(category)canonicalQuery+=`${canonicalQuery?'&':'?'}category=${encodeURIComponent(category)}`;
if(page>1)canonicalQuery+=`${canonicalQuery?'&':'?'}page=${page}`;

const label=tag||category;
const community=tx('seo.query.community','Community');
if(label){
const noun=isServers
?tx('seo.query.minecraftServers','Minecraft Servers')
:tx('seo.query.minecraftGuides','Minecraft Guides');
const phrase=tx(
isServers?'seo.query.serversTitle':'seo.query.guidesTitle',
`${label} ${noun}`,
{label},
);
out.title=buildTitle(phrase,community);
out.description=isServers
?tx(
'seo.query.serversDescription',
`Public ${label.toLowerCase()} Minecraft servers on ${BRAND}, with live player counts, ratings from players, and one address to copy.`,
{label:label.toLowerCase(),brand:BRAND},
)
:tx(
'seo.query.guidesDescription',
`${label} guides for Minecraft servers, written by the people who run them.`,
{label},
);
}
if(page>1){
const pageLabel=tx('seo.query.page',`Page ${page}`,{page});
out.title=buildTitle(`${out.title.split(' | ')[0]} (${pageLabel})`,community);
out.description=`${out.description} ${pageLabel}.`;
}
if(reordered||page>MAX_INDEXABLE_PAGE)out.robots=NOINDEX_FOLLOW;


const code=localeSupport?localeSupport.current():null;
const own=`${clean}${canonicalQuery}`;
out.canonical=`${window.location.origin}${code?localeSupport.path(own,code):own}`;
out.canonicalQuery=canonicalQuery;
return out;
}

export function syncDocumentMeta(pathname,search){

const[rawPath,embedded]=String(pathname||'/').split('?');
const query=search!==undefined?search:(embedded?`?${embedded}`:window.location.search);
const clean=rawPath.replace(/\/$/,'')||'/';
if(HUB_META[clean]){




let base=hasCopies(clean)?localizeEntry(metaKeyFor(clean),HUB_META[clean]):HUB_META[clean];
if(clean==='/'&&headLanguage()==='en'){

base={...base,...staffOverrides()};
}
const folded=applyIndexQuery(clean,base,query);
setDocumentMeta({...folded,alternates:alternatesFor(clean,folded.canonicalQuery)});
return;
}
for(const{test,hub}of HUB_PREFIXES){
if(test(clean)&&HUB_META[hub]){

setDocumentMeta({...HUB_META[hub],alternates:[]});
return;
}
}
retireServedStructuredData();
setAlternates([]);
}

export{HUB_META};
