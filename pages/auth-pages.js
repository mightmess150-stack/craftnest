





import{h,Fragment}from'../vendor/preact.mjs';
import{useEffect,useRef,useState}from'../vendor/hooks.mjs';
import htm from'../vendor/htm.mjs';
import{api,formatApiError}from'../api.js';
import{clearTokens,getToken,isLoggedIn,setTokens}from'../auth.js';
import{turnstileSiteKey,useBranding}from'../lib/branding.js';
import{Icon}from'../lib/icons.js';
import{go}from'../lib/nav.js';
import{useT}from'../lib/i18n.js';
import{useGlide}from'../lib/panel-glide.js';
import{useResource,warm}from'../lib/panel-resource.js';
import{getCurrentPath,getQuery,navigate}from'../router.js';
import{
OAUTH_PROVIDERS,
SIGN_IN_CODE_HREF,
applyOAuthTokens,
exchangeLegacySignInCode,
fetchOAuthProviders,
oauthErrorAction,
oauthErrorMessage,
parseOAuthCallbackHash,
postOAuthResultToOpener,
providerIcon,
providerLabel,
rememberMoveTicket,
startOAuth,
takeLinkReturnPath,
}from'../lib/oauth.js';
import{
MfaChallenge,
MfaEnrol,
RecoveryCodes,
pendingFromAuthResponse,
}from'../components/customer-mfa.js';
import{Turnstile}from'../components/turnstile.js';
import{MarketingCheckbox}from'../components/marketing-consent.js';
import{showToast}from'../components/toast.js';
import{announceSignIn,rememberSignIn}from'../lib/tag-items.js';

const html=htm.bind(h);
const tAuth=useT('auth');
const readMe=()=>api.get('auth/me');








export function AuthShell({back,backHref='/',wide=false,children}){
return html`
    <main class="mcsh-auth">
      <a class="mcsh-auth__back" href=${backHref} onClick=${go(backHref)}>
        <${Icon} name="arrow-left" size=${16} />${back}
      </a>
      <div class=${wide?'mcsh-auth__col mcsh-auth__col--wide':'mcsh-auth__col'}>
        <a class="mcsh-auth__logo" href="/" onClick=${go('/')}>
          <img src="/assets/images/logo-128.webp" alt="MCServerHost" width="40" height="40" />
        </a>
        ${children}
      </div>
    </main>
  `;
}

function Field({label,hint,hintTone='',maxlength,inputRef,...input}){
return html`
    <label class="mcsh-field">
      <span class="mcsh-field__label">${label}</span>
      <input class="mcsh-input" maxlength=${maxlength} ref=${inputRef} ...${input} />
      ${hint&&html`<span class=${`mcsh-field__hint${hintTone?` ${hintTone}`:''}`}>${hint}</span>`}
    </label>
  `;
}








let carried={value:'',at:0};
const CARRIED_FOR_MS=15000;

function carryAddress(value){
carried={value:String(value||'').trim(),at:Date.now()};
}

function carriedAddress(){
return Date.now()-carried.at<CARRIED_FOR_MS?carried.value:'';
}

const looksLikeEmail=(value)=>/^[^\s@]+@[^\s@]+$/.test(String(value||'').trim());






function refusalCode(err){
if(err?.code)return String(err.code);
const detail=err?.detail;
if(detail&&typeof detail==='object'){
const inner=detail.code||detail.error;
if(typeof inner==='string')return inner;
}
return err?.status===429?'rate_limited':'';
}

const plainProblem=(text)=>({kind:'plain',tone:'error',icon:'alert-triangle',text});







function Problem({id,tone='error',icon='alert-triangle',floating=false,boxRef,tabindex,children}){
return html`
    <div
      id=${id}
      ref=${boxRef}
      tabindex=${tabindex}
      class=${`mcsh-alert mcsh-alert--${tone}${floating?' mcsh-auth__error':''}`}
      role="alert"
    >
      <span style="display:flex;flex:none;margin-top:0.125rem"><${Icon} name=${icon} size=${16} /></span>
      <div>${children}</div>
    </div>
  `;
}


function useStepFocus(step,enabled=true){
const first=useRef(true);
useEffect(()=>{
if(first.current){
first.current=false;
return;
}
if(!enabled)return;
const title=document.querySelector('.mcsh-auth__title');
if(!title)return;
title.setAttribute('tabindex','-1');

title.style.outline='none';
title.focus({preventScroll:true});
},[step]);
}






const USERNAME_MIN=3;
export const USERNAME_MAX=20;
const USERNAME_RE=/^[A-Za-z0-9_]+$/;

function usernameShapeError(t,value){
if(value.length<USERNAME_MIN)return t('validation.usernameMinLength');
if(value.length>USERNAME_MAX)return t('validation.usernameMaxLength');
if(!USERNAME_RE.test(value))return t('validation.usernameInvalid');
return'';
}





export function useUsernameCheck(t,username){
const[check,setCheck]=useState({state:'idle',message:''});

useEffect(()=>{
const wanted=username.trim();
if(!wanted){
setCheck({state:'idle',message:''});
return undefined;
}
const shape=usernameShapeError(t,wanted);
if(shape){
setCheck({state:'invalid',message:shape});
return undefined;
}
setCheck({state:'checking',message:t('signup.usernameChecking')});
let alive=true;
const timer=setTimeout(()=>{
api
.get('auth/username-available',{query:{username:wanted}})
.then((res)=>{
if(!alive)return;
setCheck(
res?.available
?{state:'available',message:t('signup.usernameAvailable',{username:wanted})}
:{state:'taken',message:res?.reason||t('signup.usernameTaken')},
);
})
.catch(()=>{

if(alive)setCheck({state:'idle',message:''});
});
},350);
return()=>{
alive=false;
clearTimeout(timer);
};
},[username]);

return check;
}

function afterAuth(next){
navigate(next&&next.startsWith('/')?next:'/servers',{replace:true});
}

const PROVIDERS_TTL_MS=5*60*1000;
const PROVIDER_COUNT_KEY='mcsh_oauth_count';


function providerCount(){
try{
const n=Number(window.localStorage.getItem(PROVIDER_COUNT_KEY));
return n>=1&&n<=OAUTH_PROVIDERS.length?n:1;
}catch{
return 1;
}
}

function rememberProviderCount(n){
try{
window.localStorage.setItem(PROVIDER_COUNT_KEY,String(n));
}catch{

}
}


export function warmSignIn(){
warm('auth:oauth-providers',fetchOAuthProviders,PROVIDERS_TTL_MS);
}






function OAuthProblem({text,code,current,onEmailCode}){
const action=oauthErrorAction(code);
let control=null;
if(action&&action.href!==`/${current}`){
control=action.href===SIGN_IN_CODE_HREF&&onEmailCode
?html`<button type="button" class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm" onClick=${onEmailCode}>${action.label}</button>`
:html`<a class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm" href=${action.href} onClick=${go(action.href)}>${action.label}</a>`;
}
return html`
    <${Problem}>
      <p>${text}</p>
      ${control&&html`<p class="mcsh-mt-sm">${control}</p>`}
    <//>
  `;
}









function OAuthRow({next,onMfa,disabled=false,current='login',onEmailCode}){
const t=useT('auth');
const[pending,setPending]=useState('');
const[error,setError]=useState('');
const[errorCode,setErrorCode]=useState('');


const read=useResource('auth:oauth-providers',fetchOAuthProviders,{ttl:PROVIDERS_TTL_MS,words:()=>'failed'});
const offered=read.data;
useEffect(()=>{
const shown=OAUTH_PROVIDERS.filter((provider)=>(offered||[]).includes(provider.id)).length;
if(shown)rememberProviderCount(shown);
},[offered]);

const providers=OAUTH_PROVIDERS.filter((provider)=>(offered||[]).includes(provider.id));
if(offered!==null&&providers.length===0)return null;
if(offered===null){
return html`
      <${Fragment}>
        <div class="mcsh-oauth" aria-hidden="true">
          ${Array.from({length:providerCount()},(_,i)=>html`
            <span class="mcsh-oauth__btn mcsh-oauth__btn--placeholder" key=${i}></span>
          `)}
        </div>
        <div class="mcsh-or"><span>${t('login.orContinue')}</span></div>
      <//>
    `;
}

return html`
    <${Fragment}>
      <div class="mcsh-oauth">
        ${providers.map(
(provider)=>html`
            <button
              type="button"
              key=${provider.id}
              class="mcsh-oauth__btn"
              disabled=${Boolean(pending)||disabled}
              onClick=${()=>{
setPending(provider.id);
setError('');
setErrorCode('');
startOAuth(provider.id,{next:next||'/servers'})
.then((result)=>{
if(result.type==='redirect')return;
if(result.type==='error'){
setPending('');
setError(oauthErrorMessage(result.error,result));
setErrorCode(result.error||'');
return;
}
if(result.type==='mfa'){
setPending('');
rememberSignIn({method:provider.id,isNew:result.new_account});
onMfa?.(result);
return;
}
if(result.access_token){
applyOAuthTokens(result);
if(!result.impersonated){
announceSignIn({name:'login',method:provider.id,isNew:result.new_account,fetchMe:readMe});
}
afterAuth(next||'/servers');
return;
}
setPending('');
})
.catch((err)=>{
setPending('');
setError(err?.message||oauthErrorMessage('unknown'));
});
}}
            >
              ${pending===provider.id
?html`<span class="mcsh-spinner mcsh-spinner--sm"></span>`
:providerIcon(provider.id,{size:18})}
              <span>${provider.label}</span>
            </button>
          `,
)}
      </div>
      ${error&&html`<${OAuthProblem} text=${error} code=${errorCode} current=${current} onEmailCode=${onEmailCode} />`}
      <div class="mcsh-or"><span>${t('login.orContinue')}</span></div>
    <//>
  `;
}







export function MfaGate({pending,recovery,onRecovery,onFinish,onBack,back,backHref='/'}){
const t=useT('auth');
if(recovery){
return html`
      <${AuthShell} back=${back} backHref=${backHref} wide>
        <p class="mcsh-auth__kicker">${t('mfa.title')}</p>
        <h1 class="mcsh-auth__title">${t('mfa.gate.codesTitle')}</h1>
        <p class="mcsh-auth__sub">${t('mfa.gate.codesSub')}</p>
        <${RecoveryCodes}
          codes=${recovery.codes}
          showSteps=${true}
          doneLabel=${t('mfa.gate.codesDone')}
          onDone=${()=>onFinish(recovery.tokens,t('mfa.gate.turnedOn'))}
        />
      <//>
    `;
}
if(pending?.step==='verify'){
return html`
      <${AuthShell} back=${back} backHref=${backHref}>
        <p class="mcsh-auth__kicker">${t('mfa.title')}</p>
        <h1 class="mcsh-auth__title">${t('mfa.gate.verifyTitle')}</h1>
        <p class="mcsh-auth__sub">${t('mfa.gate.verifySub')}</p>
        <${MfaChallenge}
          pending=${pending}
          onDone=${(out)=>onFinish(out,out?.how==='recovery'?t('mfa.gate.recoveryUsed',{count:out.recovery_codes_left??0}):undefined)}
          onBack=${onBack}
        />
      <//>
    `;
}
if(pending?.step==='enrol'){
return html`
      <${AuthShell} back=${back} backHref=${backHref} wide>
        <p class="mcsh-auth__kicker">${t('mfa.title')}</p>
        <h1 class="mcsh-auth__title">${t('mfa.gate.enrolTitle')}</h1>
        <p class="mcsh-auth__sub">${t('mfa.gate.enrolSub')}</p>
        <${MfaEnrol}
          bearer=${pending.mfa_token}
          confirmLabel=${t('mfa.gate.enrolConfirm')}
          onEnabled=${(out)=>onRecovery({codes:out.recovery_codes||[],tokens:out.tokens})}
          onCancel=${onBack}
        />
      <//>
    `;
}
return null;
}

const CODE_LENGTH=6;

const codeDigits=(raw)=>String(raw||'').replace(/\D/g,'').slice(0,CODE_LENGTH);

const minutesOf=(seconds)=>Math.max(1,Math.ceil(Number(seconds||0)/60));


function clock(totalSeconds){
const s=Math.max(0,Math.ceil(totalSeconds));
const hours=Math.floor(s/3600);
const mins=Math.floor((s%3600)/60);
const secs=String(s%60).padStart(2,'0');
return hours?`${hours}:${String(mins).padStart(2,'0')}:${secs}`:`${mins}:${secs}`;
}


function useCountdown(at){
const[now,setNow]=useState(()=>Date.now());
useEffect(()=>{
setNow(Date.now());
if(!at||at<=Date.now())return undefined;
const timer=setInterval(()=>{
const tick=Date.now();
setNow(tick);
if(tick>=at)clearInterval(timer);
},1000);
return()=>clearInterval(timer);
},[at]);
return at?Math.max(0,Math.ceil((at-now)/1000)):0;
}


function loginProblem(t,err){
const code=refusalCode(err);
if(code==='no_password')return{kind:'no_password'};
if(code==='rate_limited'){
return{kind:'rate_limited',tone:'warn',icon:'clock',text:t('login.errors.rateLimited')};
}
if(code==='legacy_unavailable'){
return{kind:'old_site_down',tone:'warn',icon:'alert-triangle',text:t('login.errors.oldSiteDown')};
}
if(code==='invalid_credentials'||err?.status===401){
return{kind:'invalid',tone:'error',icon:'x-circle',text:t('login.errors.invalid')};
}
return plainProblem(formatApiError(err)||t('validation.failedToLogin'));
}


const limitProblem=(text)=>({kind:'limit',tone:'warn',icon:'clock',text});


function forgotProblem(t,err){
if(refusalCode(err)==='rate_limited')return limitProblem(t('forgotPassword.errors.rateLimited'));
if(!err?.status||err.status>=500)return plainProblem(t('forgotPassword.errors.failedToSendCode'));
return plainProblem(formatApiError(err));
}


function codeRequestProblem(t,err){
if(err?.status===429)return plainProblem(t('login.code.tooMany'));
if(err?.status>=400&&err.status<500)return plainProblem(formatApiError(err));
if(err?.status===503&&typeof err.detail==='string')return plainProblem(err.detail);
return plainProblem(t('reauth.codeSendFailed'));
}


function codeVerifyProblem(t,err){
const detail=err?.detail&&typeof err.detail==='object'?err.detail:{};
if(detail.error==='wrong_code'){
const left=Number(detail.attempts_left);
if(detail.attempts_left==null||!Number.isFinite(left))return{...plainProblem(t('reauth.codeWrong')),wrong:true};
if(left<=0)return{...plainProblem(t('reauth.codeWrongLast')),wrong:true,spent:true};
return{...plainProblem(t('reauth.codeWrongLeft',{count:left})),wrong:true};
}
if(detail.error==='expired')return{...plainProblem(t('reauth.codeExpired')),spent:true};
if(detail.error==='used')return{...plainProblem(t('reauth.codeUsed')),spent:true};
if(err?.status===429){
return plainProblem(t('reauth.codeTooManyTries',{count:minutesOf(err.retryAfter||60)}));
}
if(err?.status===403)return plainProblem(formatApiError(err));
return plainProblem(t('reauth.codeCheckFailed'));
}






function SignInCode({initial='',onBack,onSession}){
const t=useT('auth');
const needsCaptcha=Boolean(turnstileSiteKey(useBranding()));
const[identifier,setIdentifier]=useState(initial);
const[sent,setSent]=useState(null);
const[code,setCode]=useState('');
const[captcha,setCaptcha]=useState('');
const[captchaRun,setCaptchaRun]=useState(0);
const[busy,setBusy]=useState(false);
const[problem,setProblem]=useState(null);
const[spent,setSpent]=useState(false);
const[retryAt,setRetryAt]=useState(0);
const wait=useCountdown(Math.max(sent?.resendAt||0,retryAt));
const codeInput=useRef(null);

useEffect(()=>{
if(sent)codeInput.current?.focus();
},[sent]);

async function request(e){
e?.preventDefault?.();
const who=identifier.trim();
if(!who){
setProblem(plainProblem(t('validation.usernameRequired')));
return;
}
setBusy(true);
setProblem(null);
try{
const res=await api.post('auth/code/request',{identifier:who,turnstile_token:captcha||undefined});
if(!res?.challenge)throw new Error('The answer had no challenge');
const expires=Number(res.expires_in);
const again=Number(res.resend_after);
setSent({
challenge:String(res.challenge),
hint:String(res.email_hint||''),
byName:!who.includes('@'),
expiresIn:expires>0?expires:600,
resendAt:Date.now()+(again>0?again:30)*1000,
});
setCode('');
setSpent(false);
setRetryAt(0);
}catch(err){
setProblem(codeRequestProblem(t,err));
if(err?.status===429&&err.retryAfter)setRetryAt(Date.now()+err.retryAfter*1000);

setCaptcha('');
setCaptchaRun((n)=>n+1);
}finally{
setBusy(false);
}
}

async function verify(e){
e.preventDefault();
if(!sent||spent||code.length!==CODE_LENGTH)return;
setBusy(true);
setProblem(null);
try{
onSession(await api.post('auth/code/verify',{challenge:sent.challenge,code}));
}catch(err){
const found=codeVerifyProblem(t,err);
setProblem(found);
if(found.spent)setSpent(true);
if(found.wrong){
setCode('');
codeInput.current?.focus();
}
}finally{
setBusy(false);
}
}

const differentAddress=()=>{
setSent(null);
setProblem(null);
};


const sendAnother=(e)=>{
if(needsCaptcha)differentAddress();
else request(e);
};

if(!sent){
return html`
      <${AuthShell} back=${t('login.back')}>
        <h1 class="mcsh-auth__title">${t('login.code.title')}</h1>
        <p class="mcsh-auth__sub">${t('login.code.description')}</p>
        <form onSubmit=${request}>
          <${Field}
            label=${t('login.usernameOrEmail')}
            type="text"
            maxlength="255"
            autocomplete="username"
            value=${identifier}
            aria-describedby=${problem?'login-code-problem':undefined}
            onInput=${(e)=>setIdentifier(e.target.value)}
          />
          <${Turnstile} onToken=${setCaptcha} resetKey=${captchaRun} />
          <button type="submit" class="mcsh-btn mcsh-btn-accent mcsh-btn--block mcsh-btn--lg" disabled=${busy}>
            ${busy
?html`<span class="mcsh-spinner mcsh-spinner--sm"></span>`
:html`<${Fragment}>${t('login.code.send')}<${Icon} name="send" size=${18} /><//>`}
          </button>
          <p class="mcsh-center mcsh-mt-md">
            <button type="button" class="mcsh-link mcsh-linkbtn mcsh-sm" onClick=${onBack}>${t('login.backToSignIn')}</button>
          </p>
          ${problem&&html`<${Problem} id="login-code-problem" floating tone=${problem.tone} icon=${problem.icon}>${problem.text}<//>`}
        </form>
      <//>
    `;
}

return html`
    <${AuthShell} back=${t('login.back')}>
      <h1 class="mcsh-auth__title">${t('login.code.sentTitle')}</h1>
      <p class="mcsh-auth__sub" role="status">
        ${sent.hint
?t('reauth.codeSentTo',{email:sent.hint})
:t(sent.byName?'login.code.sentByName':'reauth.codeSent')}
      </p>
      <form onSubmit=${verify}>
        <${Field}
          label=${t('reauth.codeLabel')}
          hint=${t('reauth.codeHint',{count:minutesOf(sent.expiresIn)})}
          inputRef=${codeInput}
          type="text"
          inputmode="numeric"
          autocomplete="one-time-code"
          autocapitalize="off"
          spellcheck="false"
          maxlength="12"
          placeholder="000000"
          value=${code}
          aria-invalid=${problem?.wrong?'true':undefined}
          aria-describedby=${problem?'login-code-problem':undefined}
          onInput=${(e)=>{
const next=codeDigits(e.target.value);
if(e.target.value!==next)e.target.value=next;
setCode(next);
setProblem(null);
}}
        />
        <button
          type="submit"
          class="mcsh-btn mcsh-btn-accent mcsh-btn--block mcsh-btn--lg"
          disabled=${busy||spent||code.length!==CODE_LENGTH}
        >
          ${busy
?html`<span class="mcsh-spinner mcsh-spinner--sm"></span>`
:html`<${Fragment}>${t('login.signIn')}<${Icon} name="arrow-right" size=${18} /><//>`}
        </button>
        <div class="mcsh-row mcsh-row--between mcsh-row--wrap mcsh-sm mcsh-mt-md">
          ${wait>0
?html`<span class="mcsh-quiet">${t('reauth.codeResendIn',{time:clock(wait)})}</span>`
:html`<button type="button" class="mcsh-link mcsh-linkbtn" disabled=${busy} onClick=${sendAnother}>${t('reauth.codeResend')}</button>`}
          <button type="button" class="mcsh-link mcsh-linkbtn" onClick=${differentAddress}>${t('login.code.otherAddress')}</button>
        </div>
        ${problem&&html`<${Problem} id="login-code-problem" floating tone=${problem.tone} icon=${problem.icon}>${problem.text}<//>`}
      </form>
    <//>
  `;
}


function CheckInbox({email,busy,again,problem,onAgain,onDifferent,onBack}){
const t=useT('auth');
return html`
    <${Fragment}>
      <h1 class="mcsh-auth__title">${t('forgotPassword.stepSent.title')}</h1>
      <p class="mcsh-auth__sub" role="status">${t('forgotPassword.stepSent.description',{email})}</p>
      <p class="mcsh-center mcsh-sm mcsh-muted">
        ${t('forgotPassword.stepSent.didntReceive')}${' '}
        <button type="button" class="mcsh-link mcsh-linkbtn" disabled=${busy} onClick=${onAgain}>
          ${t('forgotPassword.stepSent.sendAgain')}
        </button>
      </p>
      ${again&&!problem&&html`<p class="mcsh-center mcsh-sm mcsh-muted mcsh-mt-sm" role="status">${t('forgotPassword.stepSent.sentAgain')}</p>`}
      ${problem&&html`<div class="mcsh-mt-md"><${Problem} tone=${problem.tone} icon=${problem.icon}>${problem.text}<//></div>`}
      <p class="mcsh-center mcsh-sm mcsh-mt-sm">
        <button type="button" class="mcsh-link mcsh-linkbtn" onClick=${onDifferent}>${t('forgotPassword.stepSent.otherAddress')}</button>
      </p>
      <button type="button" class="mcsh-btn mcsh-btn-ghost mcsh-btn--block mcsh-mt" onClick=${onBack}>
        ${t('login.backToSignIn')}
      </button>
    <//>
  `;
}






function NoPasswordPanel({identifier,onCode,onAskEmail,onLinkSent,onOther}){
const t=useT('auth');
const notice=useRef(null);
const[busy,setBusy]=useState(false);
const[problem,setProblem]=useState(null);
const email=looksLikeEmail(identifier)?identifier.trim():'';

useEffect(()=>{
notice.current?.focus();
},[]);

async function emailLink(){
if(!email){
onAskEmail();
return;
}
setBusy(true);
setProblem(null);
try{
await api.post('auth/forgot-password',{email});
onLinkSent(email);
}catch(err){
setProblem(forgotProblem(t,err));
setBusy(false);
}
}

return html`
    <div>
      <${Problem} tone="info" icon="info" boxRef=${notice} tabindex="-1">
        <strong>${t('login.noPassword.title')}</strong>${' '}<span class="mcsh-muted">${t('login.noPassword.body')}</span>
      <//>
      <div class="mcsh-stack">
        <button type="button" class="mcsh-btn mcsh-btn-accent mcsh-btn--block" disabled=${busy} onClick=${onCode}>
          ${t('login.noPassword.emailCode')}
        </button>
        <button type="button" class="mcsh-btn mcsh-btn-ghost mcsh-btn--block" disabled=${busy} onClick=${emailLink}>
          ${busy&&html`<span class="mcsh-spinner mcsh-spinner--sm"></span>`}${t('login.noPassword.emailLink')}
        </button>
      </div>
      ${problem&&html`<div class="mcsh-mt-md"><${Problem} tone=${problem.tone} icon=${problem.icon}>${problem.text}<//></div>`}
      <p class="mcsh-center mcsh-mt-md">
        <button type="button" class="mcsh-link mcsh-linkbtn mcsh-sm" disabled=${busy} onClick=${onOther}>${t('login.noPassword.otherAccount')}</button>
      </p>
    </div>
  `;
}


function PasswordLink({email:given='',sent:sentTo0='',onBack}){
const t=useT('auth');
const[email,setEmail]=useState(given||sentTo0);
const[sentTo,setSentTo]=useState(sentTo0);
const[busy,setBusy]=useState(false);
const[problem,setProblem]=useState(null);
const[again,setAgain]=useState(false);

async function send(e,repeat=false){
e?.preventDefault?.();
const address=email.trim();
if(!looksLikeEmail(address)){
setProblem(plainProblem(t('validation.emailInvalid')));
return;
}
setBusy(true);
setProblem(null);
try{
await api.post('auth/forgot-password',{email:address});
setSentTo(address);
setAgain(repeat);
}catch(err){
setProblem(forgotProblem(t,err));
}finally{
setBusy(false);
}
}

if(sentTo){
return html`
      <${AuthShell} back=${t('login.back')}>
        <${CheckInbox}
          email=${sentTo}
          busy=${busy}
          again=${again}
          problem=${problem}
          onAgain=${()=>send(null,true)}
          onDifferent=${()=>{
setSentTo('');
setAgain(false);
setProblem(null);
}}
          onBack=${onBack}
        />
      <//>
    `;
}

return html`
    <${AuthShell} back=${t('login.back')}>
      <h1 class="mcsh-auth__title">${t('login.link.title')}</h1>
      <p class="mcsh-auth__sub">${t('login.link.description')}</p>
      <form onSubmit=${send}>
        <${Field}
          label=${t('forgotPassword.stepEmail.emailAddress')}
          type="email"
          maxlength="255"
          autocomplete="email"
          value=${email}
          aria-describedby=${problem?'login-link-problem':undefined}
          onInput=${(e)=>setEmail(e.target.value)}
        />
        <button type="submit" class="mcsh-btn mcsh-btn-accent mcsh-btn--block mcsh-btn--lg" disabled=${busy}>
          ${busy?html`<span class="mcsh-spinner mcsh-spinner--sm"></span>`:t('login.link.send')}
        </button>
        <p class="mcsh-center mcsh-mt-md">
          <button type="button" class="mcsh-link mcsh-linkbtn mcsh-sm" onClick=${onBack}>${t('login.backToSignIn')}</button>
        </p>
        ${problem&&html`<${Problem} id="login-link-problem" floating tone=${problem.tone} icon=${problem.icon}>${problem.text}<//>`}
      </form>
    <//>
  `;
}

export function LoginPage(){
const t=useT('auth');

useGlide({root:'.mcsh-auth'});
const query=getQuery();
const[identifier,setIdentifier]=useState(carriedAddress);
const[password,setPassword]=useState('');
const[remember,setRemember]=useState(false);
const[captcha,setCaptcha]=useState('');
const[problem,setProblem]=useState(null);
const[busy,setBusy]=useState(false);
const[pending,setPending]=useState(null);
const[recovery,setRecovery]=useState(null);

const[view,setView]=useState(query.method==='code'?'code':'form');
const next=query.next;
useStepFocus(view,view!=='no_password');

useEffect(()=>{


if(getCurrentPath()!=='/login')return;
if(isLoggedIn()&&!pending&&!recovery)afterAuth(next);
},[pending,recovery]);

const finish=(data,toastMsg)=>{
setTokens(data.access_token,data.refresh_token,{remember,newSession:true});
announceSignIn({name:'login',method:'email',fetchMe:readMe});
if(toastMsg)showToast(toastMsg);
afterAuth(next);
};

async function submit(e){
e.preventDefault();
setProblem(null);
if(!identifier.trim())return setProblem(plainProblem(t('validation.usernameRequired')));
if(!password)return setProblem(plainProblem(t('validation.passwordRequired')));

setBusy(true);
let leaving=false;
try{
const res=await api.post('auth/login',{
identifier:identifier.trim(),
password,
});


const legacy=res?.legacy;
if(legacy){
if(legacy.action==='move'&&legacy.ticket){
leaving=true;
window.location.assign(
rememberMoveTicket(legacy.ticket)?'/migrate':`/migrate#ticket=${encodeURIComponent(legacy.ticket)}`,
);
return;
}
if(legacy.action==='old_site'&&/^https:\/\//i.test(legacy.url||'')){
leaving=true;
window.location.assign(legacy.url);
return;
}
setProblem(plainProblem(t('validation.failedToLogin')));
return;
}
const step=pendingFromAuthResponse(res);
if(step){
setPending(step);
return;
}
finish(res);
}catch(err){
const found=loginProblem(t,err);
if(found.kind==='no_password'){
setPassword('');
setView('no_password');
}else{
setProblem(found);
}
}finally{
if(!leaving)setBusy(false);
}
}

const settle=(data)=>{
const step=pendingFromAuthResponse(data);
if(step)setPending(step);
else finish(data);
};

const toForm=()=>{
setView('form');
setProblem(null);
};
const reset=()=>{setPending(null);setPassword('');toForm();};

const mfaGate=html`<${MfaGate} pending=${pending} recovery=${recovery} onRecovery=${setRecovery} onFinish=${finish} onBack=${reset} back=${t('login.back')} />`;
if(pending||recovery)return mfaGate;
if(view==='code')return html`<${SignInCode} initial=${identifier} onBack=${toForm} onSession=${settle} />`;
if(view==='link')return html`<${PasswordLink} email=${looksLikeEmail(identifier)?identifier.trim():''} onBack=${toForm} />`;
if(view==='link_sent')return html`<${PasswordLink} sent=${identifier.trim()} onBack=${toForm} />`;

return html`
    <${AuthShell} back=${t('login.back')}>
      <h1 class="mcsh-auth__title">${t('login.title')}</h1>
      <p class="mcsh-auth__sub">
        ${t('login.subtitle')}${' '}
        <a class="mcsh-link" href="/signup" onClick=${go('/signup')}>${t('login.createAccountLink')}</a>
      </p>

      <${OAuthRow} next=${next} current="login" disabled=${busy} onEmailCode=${()=>setView('code')} onMfa=${(data)=>{
const step=pendingFromAuthResponse(data);
if(step)setPending(step);
}} />

      ${view==='no_password'
?html`
          <${NoPasswordPanel}
            identifier=${identifier}
            onCode=${()=>setView('code')}
            onAskEmail=${()=>setView('link')}
            onLinkSent=${(address)=>{
setIdentifier(address);
setView('link_sent');
}}
            onOther=${toForm}
          />
        `
:html`
          <form onSubmit=${submit}>
            <${Field}
              label=${t('login.usernameOrEmail')}
              type="text"
              maxlength="255"
              autocomplete="username"
              value=${identifier}
              aria-describedby=${problem?'login-problem':undefined}
              onInput=${(e)=>setIdentifier(e.target.value)}
            />
            <${Field}
              label=${t('login.password')}
              type="password"
              maxlength="4096"
              autocomplete="current-password"
              value=${password}
              aria-invalid=${problem?.kind==='invalid'?'true':undefined}
              aria-describedby=${problem?'login-problem':undefined}
              onInput=${(e)=>setPassword(e.target.value)}
            />

            <div class="mcsh-auth__row">
              <label class="mcsh-check">
                <input type="checkbox" checked=${remember} onChange=${(e)=>setRemember(e.target.checked)} />
                <span>${t('login.rememberMe')}</span>
              </label>
              <a class="mcsh-link mcsh-sm" href="/forgot-password" onClick=${(e)=>{carryAddress(looksLikeEmail(identifier)?identifier:'');go('/forgot-password')(e);}}>
                ${t('login.forgotPassword')}
              </a>
            </div>

            <${Turnstile} onToken=${setCaptcha} />

            <button type="submit" class="mcsh-btn mcsh-btn-accent mcsh-btn--block mcsh-btn--lg" disabled=${busy}>
              ${busy
?html`<span class="mcsh-spinner mcsh-spinner--sm"></span>`
:html`<${Fragment}>${t('login.signIn')}<${Icon} name="arrow-right" size=${18} /><//>`}
            </button>
            ${problem&&html`<${Problem} id="login-problem" floating tone=${problem.tone} icon=${problem.icon}>${problem.text}<//>`}
          </form>
        `}
    <//>
  `;
}


function signupProblem(t,err){
switch(refusalCode(err)){
case'account_on_old_site':
return{kind:'old_site',tone:'info',icon:'info',text:t('signup.errors.onOldSite')};
case'email_taken':
return{kind:'email_taken',tone:'warn',icon:'alert-triangle',text:t('signup.errors.emailTaken')};
case'email_banned':
return{kind:'email_banned',tone:'error',icon:'ban',text:t('signup.errors.emailBanned')};
case'customer_limit_reached':
return plainProblem(t('signup.errors.limitReached'));
case'email_domain_blocked':
return plainProblem(t('validation.emailDomainBlocked'));
default:
return plainProblem(formatApiError(err)||t('validation.failedToSignUp'));
}
}

export function SignupPage(){
const t=useT('auth');

useGlide({root:'.mcsh-auth'});
const[form,setForm]=useState({
first_name:'',
last_name:'',
username:'',
email:'',
password:'',
confirm:'',
});
const[agreed,setAgreed]=useState(true);
const[marketing,setMarketing]=useState(false);
const[captcha,setCaptcha]=useState('');
const[problem,setProblem]=useState(null);
const[busy,setBusy]=useState(false);
const[pending,setPending]=useState(null);
const[recovery,setRecovery]=useState(null);
const usernameCheck=useUsernameCheck(t,form.username);

const set=(key)=>(e)=>setForm((f)=>({...f,[key]:e.target.value}));

const finish=(data,toastMsg)=>{
setTokens(data.access_token,data.refresh_token,{remember:true,newSession:true});
announceSignIn({name:'sign_up',method:'email',email:form.email.trim(),fetchMe:readMe});
if(toastMsg)showToast(toastMsg);
navigate('/servers',{replace:true});
};

async function submit(e){
e.preventDefault();
setProblem(null);
const username=form.username.trim();
const shape=usernameShapeError(t,username);
if(shape)return setProblem(plainProblem(shape));
if(usernameCheck.state==='taken')return setProblem(plainProblem(usernameCheck.message));
if(!form.email.includes('@'))return setProblem(plainProblem(t('validation.emailInvalid')));
if(form.password.length<8)return setProblem(plainProblem(t('validation.passwordMinLength')));
if(form.password!==form.confirm)return setProblem(plainProblem(t('validation.passwordsDoNotMatch')));

setBusy(true);
try{




await api.post('auth/register',{
email:form.email.trim(),
username,
password:form.password,
first_name:form.first_name.trim()||undefined,
last_name:form.last_name.trim()||undefined,
marketing_consent:marketing,
turnstile_token:captcha||undefined,
});
const res=await api.post('auth/login',{
identifier:form.email.trim(),
password:form.password,
});
const step=pendingFromAuthResponse(res);
if(step){
setPending(step);
return;
}
finish(res);
}catch(err){
setProblem(signupProblem(t,err));
}finally{
setBusy(false);
}
}

const reset=()=>{setPending(null);setProblem(null);};


const toSignIn=(path)=>(e)=>{
carryAddress(form.email);
go(path)(e);
};

const mfaGate=html`<${MfaGate} pending=${pending} recovery=${recovery} onRecovery=${setRecovery} onFinish=${finish} onBack=${reset} back=${t('signup.back')} />`;
if(pending||recovery)return mfaGate;

return html`
    <${AuthShell} back=${t('signup.back')}>
      <h1 class="mcsh-auth__title">${t('signup.title')}</h1>
      <p class="mcsh-auth__sub">
        ${t('signup.subtitle')}${' '}
        <a class="mcsh-link" href="/login" onClick=${go('/login')}>${t('signup.signInLink')}</a>
      </p>

      <${OAuthRow} current="signup" onMfa=${(data)=>{
const step=pendingFromAuthResponse(data);
if(step)setPending(step);
}} />

      <form onSubmit=${submit}>
        <div class="mcsh-field-pair">
          <${Field}
            label=${t('signup.firstName')}
            type="text"
            maxlength="100"
            autocomplete="given-name"
            value=${form.first_name}
            onInput=${set('first_name')}
          />
          <${Field}
            label=${t('signup.lastName')}
            type="text"
            maxlength="100"
            autocomplete="family-name"
            value=${form.last_name}
            onInput=${set('last_name')}
          />
        </div>
        <${Field}
          label=${t('signup.username')}
          hint=${usernameCheck.message||t('signup.usernameHint')}
          hintTone=${{available:'is-ok',taken:'is-bad',invalid:'is-bad'}[usernameCheck.state]||''}
          type="text"
          autocomplete="username"
          maxlength=${USERNAME_MAX}
          spellcheck="false"
          aria-invalid=${usernameCheck.state==='taken'||usernameCheck.state==='invalid'?'true':'false'}
          value=${form.username}
          onInput=${set('username')}
        />
        <${Field}
          label=${t('signup.emailAddress')}
          type="email"
          maxlength="255"
          autocomplete="email"
          value=${form.email}
          onInput=${set('email')}
        />
        <${Field}
          label=${t('signup.password')}
          hint=${t('signup.passwordHint')}
          type="password"
          maxlength="128"
          autocomplete="new-password"
          value=${form.password}
          onInput=${set('password')}
        />
        <${Field}
          label=${t('signup.confirmPassword')}
          type="password"
          maxlength="128"
          autocomplete="new-password"
          value=${form.confirm}
          onInput=${set('confirm')}
        />

        <label class="mcsh-check">
          <input type="checkbox" checked=${agreed} onChange=${(e)=>setAgreed(e.target.checked)} />
          <span>
            ${t('signup.agreeToTerms')}${' '}
            <a class="mcsh-link" href="/tos" onClick=${go('/tos')}>${t('signup.termsOfService')}</a>
            ${' '}${t('signup.and')}${' '}
            <a class="mcsh-link" href="/privacy" onClick=${go('/privacy')}>${t('signup.privacyPolicy')}</a>
          </span>
        </label>
        <${MarketingCheckbox} checked=${marketing} onChange=${setMarketing} />

        <${Turnstile} onToken=${setCaptcha} />
        <button
          type="submit"
          class="mcsh-btn mcsh-btn-accent mcsh-btn--block mcsh-btn--lg"
          disabled=${busy||!agreed}
        >
          ${busy?html`<span class="mcsh-spinner mcsh-spinner--sm"></span>`:t('signup.createAccount')}
        </button>
        ${problem&&html`
          <${Problem} floating tone=${problem.tone} icon=${problem.icon}>
            <p>${problem.text}</p>
            ${problem.kind==='old_site'&&html`
              <p class="mcsh-mt-sm">
                <a class="mcsh-btn mcsh-btn-accent mcsh-btn--sm" href="/login" onClick=${toSignIn('/login')}>${t('signup.errors.signInInstead')}</a>
              </p>
            `}
            ${problem.kind==='email_taken'&&html`
              <p class="mcsh-mt-sm mcsh-row mcsh-row--wrap">
                <a class="mcsh-btn mcsh-btn-accent mcsh-btn--sm" href="/login" onClick=${toSignIn('/login')}>${t('signup.signInLink')}</a>
                <a class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm" href="/forgot-password" onClick=${toSignIn('/forgot-password')}>${t('login.forgotPassword')}</a>
              </p>
            `}
            ${problem.kind==='email_banned'&&html`
              <p class="mcsh-mt-sm">
                <a class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm" href="/support" onClick=${go('/support')}>${t('signup.errors.contactSupport')}</a>
              </p>
            `}
          <//>
        `}
      </form>
    <//>
  `;
}








export function ForgotPasswordPage(){
const t=useT('auth');

useGlide({root:'.mcsh-auth'});
const query=getQuery();
const[step,setStep]=useState(query.token?'password':'email');
const[email,setEmail]=useState(()=>query.email||carriedAddress());
const token=String(query.token||'');
const linkId=/^[0-9]{1,18}$/.test(String(query.id||''))?Number(query.id):null;
const[password,setPassword]=useState('');
const[confirm,setConfirm]=useState('');
const[problem,setProblem]=useState(null);
const[again,setAgain]=useState(false);
const[busy,setBusy]=useState(false);
useStepFocus(step);

async function sendLink(e,repeat=false){
e?.preventDefault?.();
setProblem(null);
if(!looksLikeEmail(email))return setProblem(plainProblem(t('validation.emailInvalid')));
setBusy(true);
try{
await api.post('auth/forgot-password',{email:email.trim()});
setAgain(repeat);
setStep('sent');
}catch(err){
setProblem(forgotProblem(t,err));
}finally{
setBusy(false);
}
}

async function reset(e){
e.preventDefault();
setProblem(null);
if(password.length<8)return setProblem(plainProblem(t('validation.passwordMinLength')));
if(password!==confirm)return setProblem(plainProblem(t('validation.passwordsDoNotMatch')));

setBusy(true);
try{
const body={token,password};
if(linkId!==null)body.id=linkId;
const done=await api.post('auth/reset-password',body);
showToast(t('forgotPassword.success.passwordReset'),'success');
carryAddress(done?.email);
navigate('/login',{replace:true});
}catch(err){
if(refusalCode(err)==='rate_limited')setProblem(limitProblem(t('forgotPassword.errors.rateLimited')));
else if(err?.status===400)setStep(refusalCode(err)==='reset_link_expired'||/expired/i.test(formatApiError(err))?'expired':'invalid');
else setProblem(plainProblem(formatApiError(err)));
}finally{
setBusy(false);
}
}

async function sendNewLink(e){
e?.preventDefault?.();
if(linkId===null){
setStep('email');
return;
}
setProblem(null);
setBusy(true);
try{
await api.post('auth/reset-password/resend',{id:linkId,token});
setStep('resent');
}catch(err){
setProblem(
refusalCode(err)==='rate_limited'
?limitProblem(t('forgotPassword.errors.rateLimited'))
:plainProblem(formatApiError(err)),
);
}finally{
setBusy(false);
}
}

if(step==='email'){
return html`
      <${AuthShell} back=${t('forgotPassword.stepEmail.backToLogin')} backHref="/login">
        <h1 class="mcsh-auth__title">${t('forgotPassword.stepEmail.title')}</h1>
        <p class="mcsh-auth__sub">${t('forgotPassword.stepEmail.description')}</p>
        <form onSubmit=${sendLink}>
          <${Field}
            label=${t('forgotPassword.stepEmail.emailAddress')}
            type="email"
            maxlength="255"
            autocomplete="email"
            placeholder=${t('forgotPassword.stepEmail.emailPlaceholder')}
            value=${email}
            onInput=${(e)=>setEmail(e.target.value)}
          />
          <button type="submit" class="mcsh-btn mcsh-btn-accent mcsh-btn--block mcsh-btn--lg" disabled=${busy}>
            ${t('forgotPassword.stepEmail.sendResetLink')}
          </button>
          ${problem&&html`<${Problem} floating tone=${problem.tone} icon=${problem.icon}>${problem.text}<//>`}
        </form>
      <//>
    `;
}

if(step==='sent'){
return html`
      <${AuthShell} back=${t('forgotPassword.stepEmail.backToLogin')} backHref="/login">
        <${CheckInbox}
          email=${email.trim()}
          busy=${busy}
          again=${again}
          problem=${problem}
          onAgain=${()=>sendLink(null,true)}
          onDifferent=${()=>{
setProblem(null);
setAgain(false);
setStep('email');
}}
          onBack=${()=>navigate('/login')}
        />
      <//>
    `;
}

if(step==='expired'||step==='invalid'){
const expired=step==='expired';
return html`
      <${AuthShell} back=${t('forgotPassword.stepExpired.back')} backHref="/login">
        <h1 class="mcsh-auth__title">${t(expired?'forgotPassword.stepExpired.title':'forgotPassword.stepInvalid.title')}</h1>
        <p class="mcsh-auth__sub">${t(expired?'forgotPassword.stepExpired.description':'forgotPassword.stepInvalid.description')}</p>
        <form onSubmit=${expired?sendNewLink:(e)=>{e.preventDefault();setStep('email');}}>
          <button type="submit" class="mcsh-btn mcsh-btn-accent mcsh-btn--block mcsh-btn--lg" disabled=${busy}>
            ${t('forgotPassword.stepExpired.sendNewLink')}
          </button>
          ${problem&&html`<${Problem} floating tone=${problem.tone} icon=${problem.icon}>${problem.text}<//>`}
        </form>
      <//>
    `;
}

if(step==='resent'){
return html`
      <${AuthShell} back=${t('forgotPassword.stepResent.back')} backHref="/login">
        <h1 class="mcsh-auth__title">${t('forgotPassword.stepResent.title')}</h1>
        <p class="mcsh-auth__sub" role="status">${t('forgotPassword.stepResent.description')}</p>
      <//>
    `;
}

return html`
    <${AuthShell} back=${t('forgotPassword.stepPassword.back')} backHref="/login">
      <h1 class="mcsh-auth__title">${t('forgotPassword.stepPassword.title')}</h1>
      <p class="mcsh-auth__sub">${t('forgotPassword.stepPassword.description')}</p>
      <form onSubmit=${reset}>
        <${Field}
          label=${t('forgotPassword.stepPassword.newPassword')}
          hint=${t('forgotPassword.stepPassword.passwordHint')}
          type="password"
          autocomplete="new-password"
          placeholder=${t('forgotPassword.stepPassword.newPasswordPlaceholder')}
          value=${password}
          onInput=${(e)=>setPassword(e.target.value)}
          maxlength="128"
        />
        <${Field}
          label=${t('forgotPassword.stepPassword.confirmPassword')}
          type="password"
          autocomplete="new-password"
          placeholder=${t('forgotPassword.stepPassword.confirmPasswordPlaceholder')}
          value=${confirm}
          onInput=${(e)=>setConfirm(e.target.value)}
          maxlength="128"
        />
        <button type="submit" class="mcsh-btn mcsh-btn-accent mcsh-btn--block mcsh-btn--lg" disabled=${busy}>
          ${t('forgotPassword.stepPassword.resetPassword')}
        </button>
        ${problem&&html`<${Problem} floating tone=${problem.tone} icon=${problem.icon}>${problem.text}<//>`}
      </form>
    <//>
  `;
}


export const ResetPasswordPage=ForgotPasswordPage;





function verifyLinkParts(query){
const id=Number(query.id||query.customer_id);
return{
id:Number.isInteger(id)&&id>0?id:0,
token:String(query.token||'').trim(),
};
}





function verifyOutcome(err){
if(err?.status===400&&/expired/i.test(formatApiError(err)))return'expired';
if(err?.status===400||err?.status===422)return'invalid';
return'error';
}






async function sessionStillOpen(){
const token=getToken();
if(!token)return false;
try{
await api.get('auth/me',{headers:{Authorization:`Bearer ${token}`}});
return true;
}catch(err){
if(err?.status!==401)return true;
clearTokens();
return false;
}
}

const NEW_LINK_LOGIN='/login?next=/account/profile';

const LINK_PROBLEM_KEYS={
expired:['verify.expired.title','verify.expired.message'],
invalid:['verify.invalid.title','verify.invalid.message'],
incomplete:['verify.incomplete.title','verify.incomplete.message'],
};


export function VerifyEmailPage(){
const t=useT('auth');

useGlide({root:'.mcsh-auth'});
const[link]=useState(()=>verifyLinkParts(getQuery()));
const[signedIn,setSignedIn]=useState(isLoggedIn());
const[state,setState]=useState(link.id&&link.token?'confirming':signedIn?'incomplete':'signedOut');
const[resend,setResend]=useState({phase:'idle',message:''});
const started=useRef(false);
useStepFocus(state);

async function confirm(){
setState('confirming');
try{
await api.post('auth/verify-email',{customer_id:link.id,token:link.token});
}catch(err){
setState(verifyOutcome(err));
return;
}
setSignedIn(signedIn?await sessionStillOpen():false);
setState('done');
}

useEffect(()=>{
if(state!=='confirming'||started.current)return;
started.current=true;
confirm();
},[]);

useEffect(()=>{
if(state!=='done'||!signedIn)return undefined;
const timer=setTimeout(()=>navigate('/account',{replace:true}),1600);
return()=>clearTimeout(timer);
},[state,signedIn]);

async function sendNewLink(){
if(resend.phase==='sending')return;
setResend({phase:'sending',message:''});
try{
const out=await api.post('auth/resend-verification');
if(out?.sent===false&&out?.reason==='already_verified'){
setResend({phase:'already',message:t('verify.newLink.already')});
}else if(out?.sent===false){
setResend({phase:'failed',message:t('verify.newLink.unavailable')});
}else{
setResend({phase:'sent',message:t('verify.newLink.sent')});
}
}catch(err){
setResend({
phase:'failed',
message:err?.status===429?t('verify.newLink.tooSoon'):t('verify.newLink.failed'),
});
}
}

const newLink=signedIn
?html`
        <button
          type="button"
          class="mcsh-btn mcsh-btn-accent mcsh-btn--block mcsh-btn--lg"
          disabled=${resend.phase==='sending'||resend.phase==='sent'}
          onClick=${sendNewLink}
        >
          ${resend.phase==='sending'&&html`<span class="mcsh-spinner mcsh-spinner--sm"></span>`}${t('verify.newLink.send')}
        </button>
        ${resend.message&&
html`<div class="mcsh-mt-md">
          <${Problem}
            tone=${resend.phase==='failed'?'error':resend.phase==='sent'?'ok':'info'}
            icon=${resend.phase==='failed'?'alert-triangle':resend.phase==='sent'?'mail-check':'check-circle'}
          >${resend.message}<//>
        </div>`}
      `
:html`
        <a class="mcsh-btn mcsh-btn-accent mcsh-btn--block mcsh-btn--lg" href=${NEW_LINK_LOGIN} onClick=${go(NEW_LINK_LOGIN)}>
          ${t('verify.newLink.signIn')}
        </a>
      `;

let body;
if(state==='confirming'){
body=html`
      <h1 class="mcsh-auth__title">${t('verify.confirming.title')}</h1>
      <p class="mcsh-auth__sub" role="status">${t('verify.confirming.message')}</p>
      <div class="mcsh-center"><div class="mcsh-spinner" aria-hidden="true"></div></div>
    `;
}else if(state==='done'){
body=html`
      <span class="mcsh-feature__icon" style="margin:0 auto"><${Icon} name="check-circle" size=${22} /></span>
      <h1 class="mcsh-auth__title mcsh-center">${t('verify.done.title')}</h1>
      <p class="mcsh-auth__sub mcsh-center">${signedIn?t('verify.done.redirecting'):t('verify.done.signedOut')}</p>
      ${signedIn
?html`<a class="mcsh-btn mcsh-btn-accent mcsh-btn--block mcsh-btn--lg" href="/account" onClick=${go('/account')}>${t('verify.account')}</a>`
:html`<a class="mcsh-btn mcsh-btn-accent mcsh-btn--block mcsh-btn--lg" href="/login?next=/account" onClick=${go('/login?next=/account')}>${t('verify.signIn')}</a>`}
    `;
}else if(state==='expired'||state==='invalid'||state==='incomplete'){
body=html`
      <h1 class="mcsh-auth__title">${t(LINK_PROBLEM_KEYS[state][0])}</h1>
      <p class="mcsh-auth__sub">${t(LINK_PROBLEM_KEYS[state][1])}</p>
      ${newLink}
    `;
}else if(state==='error'){
body=html`
      <h1 class="mcsh-auth__title">${t('verify.failed.title')}</h1>
      <p class="mcsh-auth__sub">${t('verify.failed.message')}</p>
      <button type="button" class="mcsh-btn mcsh-btn-accent mcsh-btn--block mcsh-btn--lg" onClick=${confirm}>
        ${t('verify.failed.retry')}
      </button>
    `;
}else{
body=html`
      <h1 class="mcsh-auth__title">${t('verify.signedOut.title')}</h1>
      <p class="mcsh-auth__sub">${t('verify.signedOut.message')}</p>
      <a class="mcsh-btn mcsh-btn-accent mcsh-btn--block mcsh-btn--lg" href=${NEW_LINK_LOGIN} onClick=${go(NEW_LINK_LOGIN)}>
        ${t('verify.signIn')}
      </a>
    `;
}

return html`<${AuthShell} back=${t('verify.back')}>${body}<//>`;
}








export function OAuthCallbackPage(){
const t=useT('auth');
const[error,setError]=useState('');
const[errorCode,setErrorCode]=useState('');
const[pending,setPending]=useState(null);
const[recovery,setRecovery]=useState(null);
const[nextPath,setNextPath]=useState('/servers');

const[errorBack,setErrorBack]=useState('');

const finish=(data,toastMsg)=>{
applyOAuthTokens(data);
if(!data?.impersonated)announceSignIn({name:'login',method:'email',fetchMe:readMe});
if(toastMsg)showToast(toastMsg);
navigate(nextPath,{replace:true});
};

useEffect(()=>{


if(getCurrentPath()!=='/auth/callback')return;
const payload=parseOAuthCallbackHash();
if(payload.type==='legacy'){
setNextPath('/account');
exchangeLegacySignInCode(payload.code)
.then((data)=>{
if(data?.mfa_token){
const step=pendingFromAuthResponse(data);
if(step)setPending(step);
else setError(t('oauth.errors.no_token'));
return;
}
if(!data?.access_token){
setError(t('oauth.errors.no_token'));
return;
}
applyOAuthTokens(data);
navigate('/account',{replace:true});
})
.catch(()=>setError(t('oauth.errors.legacy_code_expired')));
return;
}
if(postOAuthResultToOpener(payload)){
if(payload.type==='error'){
setError(oauthErrorMessage(payload.error,payload));
setErrorCode(payload.error||'');
}
setTimeout(()=>{
try{window.close();}catch{}
},400);
return;
}
if(payload.type==='error'){
setErrorBack(takeLinkReturnPath());
setError(oauthErrorMessage(payload.error,payload));
setErrorCode(payload.error||'');
return;
}
if(payload.type==='linked'){

const back=takeLinkReturnPath();
try{
sessionStorage.removeItem('_mcsh_oauth_next');
}catch{

}
if(back)showToast(t('oauth.linkedDesc',{provider:providerLabel(payload.provider)}));
navigate(back||'/account/profile',{replace:true});
return;
}

let next=payload.next||'/servers';
try{
const stored=sessionStorage.getItem('_mcsh_oauth_next');
if(!payload.next&&stored&&stored.startsWith('/')&&!stored.startsWith('//'))next=stored;
sessionStorage.removeItem('_mcsh_oauth_next');
}catch{

}
setNextPath(next);

if(payload.type==='mfa'){
rememberSignIn({isNew:payload.new_account});
const step=pendingFromAuthResponse(payload);
if(step)setPending(step);
else setError(t('oauth.errors.no_token'));
return;
}
if(!payload.access_token){
setError(t('oauth.errors.no_token'));
return;
}
applyOAuthTokens(payload);
if(!payload.impersonated)announceSignIn({name:'login',method:'oauth',isNew:payload.new_account,fetchMe:readMe});
if(payload.impersonated)showToast(tAuth(payload.mode==='full'?'oauth.supportSessionFull':payload.elevated?'oauth.supportSessionElevated':'oauth.supportSessionReadOnly'),'info');
navigate(next,{replace:true});
},[]);

const mfaGate=html`<${MfaGate} pending=${pending} recovery=${recovery} onRecovery=${setRecovery} onFinish=${finish} onBack=${()=>navigate('/login',{replace:true})} back=${t('oauth.backToLogin')} backHref="/login" />`;
if(pending||recovery)return mfaGate;

if(error){
const action=oauthErrorAction(errorCode);
const leaveHref=errorBack||'/login';
return html`
      <${AuthShell} back=${t('oauth.backToLogin')} backHref="/login">
        <h1 class="mcsh-auth__title">${t('oauth.errorTitle')}</h1>
        <p class="mcsh-auth__sub" role="alert">${error}</p>
        <div class="mcsh-stack">
          ${action&&html`
            <a class="mcsh-btn mcsh-btn-accent mcsh-btn--block mcsh-btn--lg" href=${action.href} onClick=${go(action.href)}>
              ${action.label}
            </a>
          `}
          ${action?.href!==leaveHref&&html`
            <a
              class=${`mcsh-btn ${action?'mcsh-btn-ghost':'mcsh-btn-accent'} mcsh-btn--block mcsh-btn--lg`}
              href=${leaveHref}
              onClick=${go(leaveHref)}
            >
              ${errorBack?t('oauth.goBack'):t('oauth.backToLogin')}
            </a>
          `}
        </div>
      <//>
    `;
}

return html`
    <${AuthShell} back=${t('oauth.backToLogin')} backHref="/login">
      <div class="mcsh-center" style="padding:2rem 0">
        <span class="mcsh-spinner"></span>
        <p class="mcsh-muted mcsh-mt-md">${t('oauth.completing')}</p>
      </div>
    <//>
  `;
}
