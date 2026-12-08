












const TOKEN_KEY='_mcsh_at';
const REFRESH_KEY='_mcsh_rt';
export const AUTH_EVENT='mcsh-auth-changed';

function emitAuthChange(type,detail={}){
if(typeof window==='undefined')return;
try{
window.dispatchEvent(new CustomEvent(AUTH_EVENT,{detail:{...detail,type}}));
}catch{

}
}



const IMPERSONATED_KEY='_mcsh_imp';


const IMPERSONATED_CUSTOMER_KEY='_mcsh_imp_customer';


const IMPERSONATED_FROM_KEY='_mcsh_imp_from';



const OWN_TOKEN_KEY='_mcsh_own_at';
const OWN_REFRESH_KEY='_mcsh_own_rt';

function lsGet(key){
try{
return localStorage.getItem(key);
}catch{
return null;
}
}

function lsSet(key,value){
try{
localStorage.setItem(key,value);
return true;
}catch{
return false;
}
}

function lsRemove(key){
try{
localStorage.removeItem(key);
}catch{

}
}

export function setTokens(access,refresh,options){
const had=Boolean(lsGet(TOKEN_KEY));
if(options&&options.newSession){
try{
import('./lib/ip-order-session.js').then((m)=>m.clearIpOrderSession()).catch(()=>{});
}catch{}
}
lsSet(TOKEN_KEY,access);
if(refresh)lsSet(REFRESH_KEY,refresh);
else lsRemove(REFRESH_KEY);







if(!had)emitAuthChange('login',options&&options.quiet?{quiet:true}:{});
else emitAuthChange('refresh');
}

export function getToken(){
return lsGet(TOKEN_KEY);
}

export function getRefreshToken(){
return lsGet(REFRESH_KEY);
}

export function clearTokens(){
const had=Boolean(lsGet(TOKEN_KEY));
lsRemove(TOKEN_KEY);
lsRemove(REFRESH_KEY);
lsRemove(IMPERSONATED_KEY);
lsRemove(IMPERSONATED_CUSTOMER_KEY);
lsRemove(IMPERSONATED_FROM_KEY);
lsRemove(OWN_TOKEN_KEY);
lsRemove(OWN_REFRESH_KEY);
try{
import('./lib/ip-order-session.js').then((m)=>m.clearIpOrderSession()).catch(()=>{});
import('./lib/billing-guard.js').then((m)=>m.clearBillingForActor()).catch(()=>{});
const keys=[];
for(let i=0;i<localStorage.length;i+=1){
const key=localStorage.key(i);
if(key&&(key.startsWith('mcsh.software.jobs.')||key.startsWith('mcsh.softwareJob.'))){
keys.push(key);
}
}
keys.forEach((key)=>localStorage.removeItem(key));
const drafts=[];
for(let i=0;i<sessionStorage.length;i+=1){
const key=sessionStorage.key(i);
if(key&&key.startsWith('mcsh-support-draft:'))drafts.push(key);
}
drafts.forEach((key)=>sessionStorage.removeItem(key));
}catch{

}
if(had)emitAuthChange('logout');
}






export function setImpersonated(value){
if(value==='full')lsSet(IMPERSONATED_KEY,'full');
else if(value==='elevated')lsSet(IMPERSONATED_KEY,'elevated');
else if(value)lsSet(IMPERSONATED_KEY,'1');
else lsRemove(IMPERSONATED_KEY);
}

export function isImpersonated(){
const value=lsGet(IMPERSONATED_KEY);
return value==='1'||value==='elevated'||value==='full';
}

export function isElevatedSession(){
const value=lsGet(IMPERSONATED_KEY);
return value==='elevated'||value==='full';
}

export function isFullAccessSession(){
return lsGet(IMPERSONATED_KEY)==='full';
}






export function beginSupportSession(access,refresh,{mode,customerId,origin}={}){
if(!isImpersonated()){
const ownAccess=lsGet(TOKEN_KEY);
const ownRefresh=lsGet(REFRESH_KEY);
if(ownAccess){
lsSet(OWN_TOKEN_KEY,ownAccess);
if(ownRefresh)lsSet(OWN_REFRESH_KEY,ownRefresh);
else lsRemove(OWN_REFRESH_KEY);
}
}
if(customerId)lsSet(IMPERSONATED_CUSTOMER_KEY,String(customerId));
else lsRemove(IMPERSONATED_CUSTOMER_KEY);
if(origin)lsSet(IMPERSONATED_FROM_KEY,origin);
else lsRemove(IMPERSONATED_FROM_KEY);
setTokens(access,refresh,{newSession:true});
setImpersonated(mode==='full'?'full':mode==='elevated'||mode==='servers'?'elevated':true);
}


export function supportSessionCustomerId(){
const raw=lsGet(IMPERSONATED_CUSTOMER_KEY);
const id=Number(raw);
return raw&&Number.isFinite(id)&&id>0?id:null;
}


export function supportSessionOrigin(){
const value=lsGet(IMPERSONATED_FROM_KEY);
return value==='admin'||value==='dashboard'?value:'staff';
}







export function endSupportSession(){
const ownAccess=lsGet(OWN_TOKEN_KEY);
const ownRefresh=lsGet(OWN_REFRESH_KEY);
lsRemove(OWN_TOKEN_KEY);
lsRemove(OWN_REFRESH_KEY);
lsRemove(IMPERSONATED_KEY);
lsRemove(IMPERSONATED_CUSTOMER_KEY);
lsRemove(IMPERSONATED_FROM_KEY);
if(ownAccess){
lsSet(TOKEN_KEY,ownAccess);
if(ownRefresh)lsSet(REFRESH_KEY,ownRefresh);
else lsRemove(REFRESH_KEY);


emitAuthChange('login');
return true;
}
const had=Boolean(lsGet(TOKEN_KEY));
lsRemove(TOKEN_KEY);
lsRemove(REFRESH_KEY);
if(had)emitAuthChange('logout');
return false;
}

export function isLoggedIn(){
return Boolean(getToken());
}





export function onAuthStorageChange({onLogout,onLogin}={}){
if(typeof window==='undefined')return()=>{};
const handler=(e)=>{
if(e.storageArea!==localStorage)return;

if(e.key!==TOKEN_KEY&&e.key!==REFRESH_KEY&&e.key!=null)return;
if(!getToken()){
if(typeof onLogout==='function')onLogout();
}else if(typeof onLogin==='function'){
onLogin();
}
};
window.addEventListener('storage',handler);
return()=>window.removeEventListener('storage',handler);
}








export function onAuthChange(cb){
if(typeof window==='undefined'||typeof cb!=='function')return()=>{};
const handler=(event)=>cb({
loggedIn:isLoggedIn(),
token:getToken(),
type:event?.detail?.type,
quiet:event?.detail?.quiet===true,
});
window.addEventListener(AUTH_EVENT,handler);
const unsubStorage=onAuthStorageChange({onLogout:handler,onLogin:handler});
return()=>{
window.removeEventListener(AUTH_EVENT,handler);
unsubStorage();
};
}
