













import{identify,tagsActive,track,trackException}from'./tags.js';

const ORDER_MEMORY='ct_order_';
const PAYING='ct_paying_';
const MEMORY_MS=30*24*60*60*1000;
const MAX_ITEMS=25;
const CREDIT_LINES=new Set(['discount','credit']);


export function units(value){
if(value===null||value===undefined||value==='')return undefined;
const n=Number(value);
return Number.isFinite(n)?Number(n.toFixed(4)):undefined;
}

export function currencyCode(value,fallback='USD'){
const code=String(value||'').trim().toUpperCase();
return/^[A-Z]{3}$/.test(code)?code:fallback;
}

function clip(value,max=100){
const text=String(value===null||value===undefined?'':value).trim();
return text?text.slice(0,max):undefined;
}


export function gaItem(fields){
const item={};
const put=(key,value)=>{
if(value!==undefined&&value!==null&&value!=='')item[key]=value;
};
put('item_id',clip(fields.item_id,100));
put('item_name',clip(fields.item_name,100));
put('item_category',clip(fields.item_category,60));
put('item_variant',clip(fields.item_variant,60));
put('price',units(fields.price));
put('quantity',units(fields.quantity)||1);
put('item_list_name',clip(fields.item_list_name,60));
put('item_list_id',clip(fields.item_list_id,100));
put('index',Number.isInteger(fields.index)?fields.index:undefined);
return item;
}


function listId(listName){
return String(listName||'').toLowerCase().replace(/[^a-z0-9]+/g,'_').replace(/^_+|_+$/g,'').slice(0,100).replace(/^_+|_+$/g,'');
}

function listed(item,listName,index){
const id=listId(listName);
return{...item,item_list_name:listName,...(id?{item_list_id:id}:{}),index};
}

function listParams(listName,items){
const id=listId(listName);
return{item_list_name:listName,...(id?{item_list_id:id}:{}),items};
}


export function withList(items,listName){
return items.slice(0,MAX_ITEMS).map((item,index)=>listed(item,listName,index));
}

export function purchaseEventId(invoiceNumber){
return`purchase:${String(invoiceNumber)}`;
}

function store(){
try{
return globalThis.localStorage||null;
}catch{
return null;
}
}

function readJson(key){
try{
const raw=store()?.getItem(key);
return raw?JSON.parse(raw):null;
}catch{
return null;
}
}

function writeJson(key,value){
try{
store()?.setItem(key,JSON.stringify(value));
}catch{

}
}






export function rememberOrder(invoiceId,{items,coupon}={}){
if(invoiceId===null||invoiceId===undefined||invoiceId==='')return;
writeJson(`${ORDER_MEMORY}${invoiceId}`,{
at:Date.now(),
coupon:clip(coupon,60),
items:Array.isArray(items)?items.slice(0,MAX_ITEMS):[],
});
}

export function recallOrder(invoiceId){
const memory=readJson(`${ORDER_MEMORY}${invoiceId}`);
if(!memory||!Array.isArray(memory.items)||Date.now()-Number(memory.at||0)>MEMORY_MS)return null;
return memory;
}

function slug(text){
return String(text||'').toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-+|-+$/g,'').slice(0,60);
}






export function invoiceLines(invoice,remembered){
const lines=Array.isArray(invoice?.items)?invoice.items:Array.isArray(invoice?.lines)?invoice.lines:[];
const kept=lines.filter((line)=>line&&!CREDIT_LINES.has(String(line.item_type||'').toLowerCase())&&Number(line.total)>=0);
const known=remembered&&Array.isArray(remembered.items)?remembered.items:[];
return kept.slice(0,MAX_ITEMS).map((line,at)=>{
const first=known[at]||{};
const description=clip(line.description,100);
return gaItem({
item_id:line.product_slug||first.item_id||line.product_id||slug(description)||`line-${at+1}`,
item_name:line.product_name||first.item_name||description,
item_category:first.item_category||line.item_category,
item_variant:first.item_variant,
price:line.unit_price??line.total,
quantity:line.quantity,
});
});
}


export function purchaseParams(invoice,remembered){
const params={
transaction_id:String(invoice.invoice_number),
currency:currencyCode(invoice.currency),
value:units(invoice.total)??0,
items:invoiceLines(invoice,remembered),
};
const tax=units(invoice.tax);
if(tax)params.tax=tax;
const coupon=clip(invoice.coupon||remembered?.coupon,60);
if(coupon)params.coupon=coupon;
return params;
}

function send(name,params,opts){
try{
return track(name,params,opts);
}catch{
return false;
}
}

export function viewItemList(listName,items){
if(!items.length)return false;
return send('view_item_list',listParams(listName,withList(items,listName)));
}

export function selectItem(listName,item,index){
return send('select_item',listParams(listName,[listed(item,listName,index)]));
}


function cartParams(list,currency){
const items=list.slice(0,MAX_ITEMS).map(gaItem);
const value=items.reduce((sum,item)=>sum+(item.price||0)*item.quantity,0);
return{currency:currencyCode(currency),value:Number(value.toFixed(2)),items};
}

export function addToCart(item,currency){
return item?send('add_to_cart',cartParams([item],currency)):false;
}

export function removeFromCart(item,currency){
return item?send('remove_from_cart',cartParams([item],currency)):false;
}

export function viewCart(items,currency){
return Array.isArray(items)&&items.length?send('view_cart',cartParams(items,currency)):false;
}

export function viewItem(item,currency){
return send('view_item',{currency:currencyCode(currency),value:item.price??0,items:[item]});
}

export function beginCheckout({items,value,currency,coupon}){
const params={currency:currencyCode(currency),value:units(value)??0,items};
if(coupon)params.coupon=clip(coupon,60);
return send('begin_checkout',params);
}


export function addPaymentInfo(invoice,paymentType){
const remembered=recallOrder(invoice.id);
const params={
currency:currencyCode(invoice.currency),
value:units(invoice.total)??0,
payment_type:clip(paymentType,30),
items:invoiceLines(invoice,remembered),
};
const coupon=clip(invoice.coupon||remembered?.coupon,60);
if(coupon)params.coupon=coupon;
return send('add_payment_info',params);
}


export function lead({items,currency,source,invoiceNumber}){
const params={currency:currencyCode(currency),value:0};
if(items&&items.length)params.items=items;
if(source)params.lead_source=clip(source,60);
return send('generate_lead',params,invoiceNumber?{eventId:`lead:${invoiceNumber}`}:undefined);
}






export function orderPlaced(placed,{items,currency,coupon,source}={}){
if(placed&&placed.requires_payment===false){
return lead({items,currency,source,invoiceNumber:placed.invoice_number});
}
const invoiceId=placed?.invoice_id??placed?.invoice?.id;
if(invoiceId!==undefined&&invoiceId!==null)rememberOrder(invoiceId,{items,coupon:coupon||placed?.coupon});
return false;
}


export function noteUnpaid(invoice){
if(invoice?.invoice_number)writeJson(`${PAYING}${invoice.invoice_number}`,{at:Date.now()});
}

function payingHere(invoiceNumber){
const mark=readJson(`${PAYING}${invoiceNumber}`);
return Boolean(mark)&&Date.now()-Number(mark.at||0)<=MEMORY_MS;
}







export function purchase(invoice,{returned=false,email}={}){
if(!invoice||!invoice.invoice_number)return false;
if(!returned&&!payingHere(invoice.invoice_number))return false;
return send('purchase',purchaseParams(invoice,recallOrder(invoice.id)),{
eventId:purchaseEventId(invoice.invoice_number),
email,
});
}






export async function purchaseWhenPaid({fetchInvoice,returned=true,email}){
try{
if(!tagsActive('purchase'))return false;
const invoice=await fetchInvoice();
if(!invoice||String(invoice.status||'').toLowerCase().split('.').pop()!=='paid')return false;
return purchase(invoice,{returned,email});
}catch{
return false;
}
}


export function share({method,contentType,itemId}={}){
const params={};
for(const[key,value]of[['method',method],['content_type',contentType],['item_id',itemId]]){
const text=clip(value);
if(text)params[key]=text;
}
return send('share',params);
}


export function reportError(error,fatal=true){
try{
return trackException(error,{fatal});
}catch{
return false;
}
}







export function identifyCustomer(me){
if(me?.id===undefined||me.id===null||me.id==='')return;
try{
identify({userId:me.id}).catch(()=>{});
}catch{

}
}

const SIGN_IN='ct_signin';
const SIGN_IN_MS=10*60*1000;

function session(){
try{
return globalThis.sessionStorage||null;
}catch{
return null;
}
}






export function rememberSignIn({method,isNew}={}){
try{
const held=JSON.parse(session()?.getItem(SIGN_IN)||'null');
const fresh=held&&Date.now()-Number(held.at||0)<=SIGN_IN_MS?held:{};
session()?.setItem(SIGN_IN,JSON.stringify({
at:Date.now(),
method:clip(method,30)||fresh.method,
isNew:isNew===undefined?Boolean(fresh.isNew):Boolean(isNew),
}));
}catch{

}
}

function takeSignIn(){
try{
const held=JSON.parse(session()?.getItem(SIGN_IN)||'null');
session()?.removeItem(SIGN_IN);
return held&&Date.now()-Number(held.at||0)<=SIGN_IN_MS?held:null;
}catch{
return null;
}
}

const ME_WAIT_MS=1500;

function within(promise,ms){
return new Promise((resolve)=>{
const timer=setTimeout(()=>resolve(null),ms);
Promise.resolve(promise).then(
(value)=>{clearTimeout(timer);resolve(value);},
()=>{clearTimeout(timer);resolve(null);},
);
});
}










export async function announceSignIn({name,method,email,fetchMe,isNew}){
const carried=takeSignIn();
try{
if(!tagsActive())return false;
const kind=isNew||carried?.isNew?'sign_up':name;
const me=fetchMe?await within(fetchMe(),ME_WAIT_MS):null;
if(me&&me.id!==undefined&&me.id!==null)await identify({userId:me.id});
return send(kind,{method:clip(carried?.method||method,30)||'email'},{email:kind==='sign_up'?email||me?.email:undefined});
}catch{
return false;
}
}


export const LIST_HOME='Home plans';
export const LIST_PLANS='Plans';


export function planCurrency(product){
const rows=Array.isArray(product?.pricing)?product.pricing:[];
return currencyCode(rows[0]?.currency||product?.currency);
}





export function planItem(product,{price,variant,listName,index}={}){
const meta=product?.metadata||{};
return gaItem({
item_id:product?.slug||product?.id,
item_name:product?.name||meta.plan_key,
item_category:meta.game||'minecraft',
item_variant:variant,
price,
quantity:1,
item_list_name:listName,
index,
});
}


export function productItem(product,{price,category}={}){
const meta=product?.metadata||{};
return gaItem({
item_id:product?.slug||product?.id,
item_name:product?.name,
item_category:category||meta.product_kind||product?.module_name,
price,
quantity:1,
});
}







export function upgradePrompt(source,plan){
const params={prompt_source:clip(source,40)||'link'};
const name=clip(plan,100);
if(name)params.plan_name=name;
return send('upgrade_prompt',params);
}

