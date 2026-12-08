






import{useEffect,useState}from'../vendor/hooks.mjs';
import{api}from'../api.js';

let cached=null;
let inflight=null;

export async function loadBranding(){
if(cached)return cached;
if(!inflight){
inflight=api
.get('storefront/branding',{public:true})
.then((data)=>{
cached=data||{};
return cached;
})
.catch(()=>{

cached={};
return cached;
})
.finally(()=>{
inflight=null;
});
}
return inflight;
}

export function useBranding(){
const[state,setState]=useState(cached);
useEffect(()=>{
let alive=true;
loadBranding().then((data)=>{
if(alive)setState(data);
});
return()=>{
alive=false;
};
},[]);
return state||{};
}

export function turnstileSiteKey(branding){
return branding?.turnstile?.site_key||branding?.turnstile_site_key||'';
}

export{
communityEnabled,
communityServersEnabled,
communityChatEnabled,
communityPathPrefix,
communityInviteUrl,
brandName,
isCommunityBrandingPending,
}from'./community-api.js';




loadBranding();

export{guidesEnabled,guidesBase}from'./community-guides-api.js';
