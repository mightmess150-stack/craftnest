import{navigate}from'../router.js';







export function go(path){
return(e)=>{
if(e.metaKey||e.ctrlKey||e.shiftKey||e.button===1)return;
e.preventDefault();
navigate(path);
};
}


export function isActivePath(current,target,{exact=false}={}){
const now=String(current||'/').split('?')[0].replace(/\/$/,'')||'/';
const to=String(target||'/').replace(/\/$/,'')||'/';
if(exact||to==='/')return now===to;
return now===to||now.startsWith(`${to}/`);
}
