


import{api,ORG_SLUG}from'../api.js';

const COOLDOWN_KEY=`${ORG_SLUG}:cchat-cooldown`;

export function newClientNonce(){
if(globalThis.crypto?.randomUUID)return crypto.randomUUID();
return`n-${Date.now()}-${Math.random().toString(36).slice(2,12)}`;
}

export function communityCooldownUntil(){
try{
return Number(localStorage.getItem(COOLDOWN_KEY)||0);
}catch{
return 0;
}
}

export function setCommunityCooldown(seconds){
const until=Date.now()+Math.max(0,Number(seconds)||0)*1000;
try{
localStorage.setItem(COOLDOWN_KEY,String(until));
}catch{

}
return until;
}

export function communityCooldownSecondsLeft(){
return Math.max(0,Math.ceil((communityCooldownUntil()-Date.now())/1000));
}


export function onCommunityWake(cb){
if(typeof window==='undefined'||typeof cb!=='function')return()=>{};
const run=()=>{
if(typeof document!=='undefined'&&document.visibilityState==='hidden')return;
cb();
};
document.addEventListener('visibilitychange',run);
window.addEventListener('pageshow',run);
window.addEventListener('online',run);
return()=>{
document.removeEventListener('visibilitychange',run);
window.removeEventListener('pageshow',run);
window.removeEventListener('online',run);
};
}

export const communityApi={
getListing(serviceId){
return api.get(`portal/services/${serviceId}/community-listing`);
},
saveListing(serviceId,body){
return api.put(`portal/services/${serviceId}/community-listing`,body);
},
listServers(params={}){
const qs=new URLSearchParams();
Object.entries(params).forEach(([k,v])=>{
if(v!=null&&v!=='')qs.set(k,String(v));
});
const q=qs.toString();
return api.get(q?`storefront/community/servers?${q}`:'storefront/community/servers',{public:true});
},
getServer(listingSlug){
return api.get(`storefront/community/servers/${encodeURIComponent(listingSlug)}`);
},
rateServer(listingSlug,rating){
return api.post(`storefront/community/servers/${encodeURIComponent(listingSlug)}/rate`,{rating});
},






overview({pages=false}={}){
return api.get(pages
?'storefront/community/overview?include=pages'
:'storefront/community/overview',{public:true});
},

stats(){
return api.get('storefront/community/stats',{public:true});
},
};


export const communityChatApi={
channels(){
return api.get('storefront/community/chat/channels');
},

messages({channelId,beforeId,afterId,limit}={}){
const qs=new URLSearchParams();
if(channelId)qs.set('channel_id',channelId);
if(beforeId)qs.set('before_id',String(beforeId));
if(afterId!=null)qs.set('after_id',String(afterId));
if(limit)qs.set('limit',String(limit));
const q=qs.toString();
return api.get(q?`storefront/community/chat/messages?${q}`:'storefront/community/chat/messages');
},
send(channelId,body,clientNonce,replyToId){
return api.post('storefront/community/chat/send',{
channel_id:channelId,
body,
client_nonce:clientNonce||undefined,
reply_to_id:replyToId||undefined,
});
},




status(channelId){
return api.get('storefront/community/chat/status',{
query:channelId?{channel_id:channelId}:undefined,
});
},

report(messageId,reason,note){
return api.post(`storefront/community/chat/messages/${encodeURIComponent(messageId)}/report`,{
reason,
note:note||undefined,
});
},

remove(messageId){
return api.delete(`storefront/community/chat/messages/${encodeURIComponent(messageId)}`);
},
};

export function communityChatEnabled(branding){
return Boolean(branding?.community_chat?.enabled);
}

export function communityInviteUrl(branding){
return branding?.community_chat?.invite_url||'';
}

export function communityPathPrefix(branding){
const p=branding?.public_server_list?.path_prefix||'/community';
return p.startsWith('/')?p.replace(/\/$/,'')||'/community':`/${p}`;
}

export function isCommunityBrandingPending(branding){


return!(
branding?.public_server_list
||branding?.community_knowledgebase
||branding?.community_forum
||branding?.community_chat
);
}

export function communityEnabled(branding){
return Boolean(
branding?.public_server_list?.enabled
||branding?.community_knowledgebase?.enabled
||branding?.community_forum?.enabled
||branding?.community_chat?.enabled
);
}

export function communityServersEnabled(branding){
return Boolean(branding?.public_server_list?.enabled);
}


export function brandName(branding){
return branding?.company_name||branding?.org_name||'MCServerHost';
}
