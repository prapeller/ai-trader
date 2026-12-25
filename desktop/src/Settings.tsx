import {useEffect,useRef,useState} from 'react'
import {FileText, Globe2, KeyRound, RefreshCw, ShieldCheck, Sparkles, UserRound, X} from 'lucide-react'
import {useLocale} from './locale'
import {PlanLimits} from './PlanLimits'
import {Diagnostics} from './Diagnostics'
import {call, message, type State, type Env, type Account, type Candle} from './api'
import {candleCount,contextKey,estimateCandleTokens} from './candleContext'

export type ProfileSection='bybit'|'chatgpt'|'general'
type ContextProps={
  symbol:string,interval:string,candles:Candle[],contextMinutes:number,setContextMinutes:(minutes:number)=>void
}
type Props={
  section:ProfileSection
  context:ContextProps
  state:State
  env:Env
  changeMode:(value:Env)=>void
  close:()=>void
  credentialsChanged:()=>void
  reload:()=>Promise<void>
}

function CandleContext({symbol,interval,candles,contextMinutes,setContextMinutes}:ContextProps){
  const {t,intervalName,fmt}=useLocale()
  const [hours,setHours]=useState(String(Math.floor(contextMinutes/60)))
  const [minutes,setMinutes]=useState(String(contextMinutes%60).padStart(2,'0'))
  const [saved,setSaved]=useState(true)
  const total=Number(hours)*60+Number(minutes)
  const valid=/^\d+$/.test(hours)&&/^\d+$/.test(minutes)&&Number(minutes)<60&&Number.isSafeInteger(total)&&total>0
  const count=valid?candleCount(total,interval):0

  function apply(){
    if(!valid)return
    setContextMinutes(total)
    try{
      localStorage.setItem(contextKey,String(total))
      setSaved(true)
    }catch{setSaved(false)}
  }

  return <section className="stack" aria-labelledby="context-heading">
    <div className="titleRow">
      <h3 id="context-heading">{t.contextPeriod}</h3>
      <small>{symbol} · {intervalName(interval)}</small>
    </div>
    <div className="row" style={{alignItems:'flex-end'}}>
      <label>{t.contextHours}
        <input type="number" min={0} step={1} required value={hours} onChange={e=>setHours(e.target.value)}/>
      </label>
      <label>{t.contextMinutes}
        <input type="number" min={0} max={59} step={1} required value={minutes} onChange={e=>setMinutes(e.target.value)}/>
      </label>
      <button type="button" className="secondary" disabled={!valid||(saved&&total===contextMinutes)} onClick={apply}>{t.apply}</button>
    </div>
    <div aria-live="polite">
      {valid?<strong className="positive">{t.candleCount} ≤ {fmt(count,0)} · {t.tokens} ≈ {fmt(estimateCandleTokens(count,candles),0)}</strong>
        :<small className="negative">{t.invalidContext}</small>}
      <small>{t.contextHint}</small>
      {!saved&&<small className="negative">{t.contextNotSaved}</small>}
    </div>
  </section>
}

export function Settings({section,state,context,env,changeMode,close,credentialsChanged,reload}:Props){
  const {signed,nativeChat,models,model,effort,limits}=state
  const selected=models.find(option=>option.id===model)
  const {t, language, changeLanguage, saved, localize}=useLocale()
  const [page,setPage]=useState(section)
  const [key,setKey]=useState(''),[secret,setSecret]=useState('')
  const [diagnosing,showDiagnostics]=useState(false)
  const [status,setStatus]=useState(''),[busy,setBusy]=useState('')
  const [account,setAccount]=useState<Account|null>(null)
  const dialog=useRef<HTMLDialogElement>(null)

  useEffect(()=>{
    if(diagnosing)return
    const node=dialog.current
    node?.showModal()
    return ()=>{if(node?.open)node.close()}
  },[diagnosing])

  async function perform(name:string,data?:unknown){
    setBusy(name)
    setStatus('')
    try{
      if(name==='connect'||name==='account'||name==='disconnect'){
        setAccount(await call<Account|null>(name,data))
        if(name!=='account'){
          credentialsChanged()
          setKey('')
          setSecret('')
        }
      }else{
        await call(name,data)
      }
    }catch(error){setStatus(message(error))}
    finally{await reload();setBusy('')}
  }

  function switchEnvironment(value:Env){
    if(value===env||busy||state.sessions.length)return
    changeMode(value)
    setKey('')
    setSecret('')
    setAccount(null)
    setStatus('')
  }

  if(diagnosing)return <Diagnostics back={()=>showDiagnostics(false)} close={close}/>
  return <dialog ref={dialog} className="modal profileDialog" aria-labelledby="profile-title"
    onCancel={event=>{event.preventDefault();if(!busy)close()}}>
    <div className="profileHeading row">
      <UserRound size={21}/>
      <h2 id="profile-title">{t.profile}</h2>
      <span className="spacer"/>
      <button type="button" aria-label={t.close} onClick={close} disabled={!!busy}><X size={20}/></button>
    </div>

    <nav className="profileNav" aria-label={t.profileSections}>
      {([{id:'bybit',label:'Bybit',Icon:KeyRound},{id:'chatgpt',label:'ChatGPT',Icon:Sparkles},
        {id:'general',label:t.general,Icon:Globe2}] as const).map(({id,label,Icon})=>
        <button type="button" key={id} aria-pressed={page===id} className={page===id?'chosen':''}
          disabled={!!busy} onClick={()=>{setPage(id);setStatus('')}}><Icon size={16}/>{label}</button>)}
    </nav>

    <div className="profileContent stack" key={page}>
      {page==='bybit'&&<>
        <div className="titleRow">
          <h3 id="mode-label">{t.tradingMode}</h3>
          <div className="segments" role="group" aria-labelledby="mode-label">
            {(['Demo','Live'] as const).map(value=><button type="button" key={value}
              aria-pressed={value===env} disabled={!!busy||!!state.sessions.length}
              className={value===env?(value==='Demo'?'chosen':'short'):''}
              onClick={()=>switchEnvironment(value)}>{value}</button>)}
          </div>
        </div>
        {!!state.sessions.length&&<small>{t.modeLocked}</small>}
        {env==='Live'&&<small className="negative">{t.realMoney}</small>}
        <hr/>
        <div className="titleRow">
          <h3>Bybit · Global</h3>
          {state.accounts[env]&&<span className={'badge '+env}>{state.accounts[env]}</span>}
        </div>
        {state.accounts[env]?<>
          <div className="row profileActions">
            <button type="button" className="secondary" disabled={!!busy}
              onClick={()=>perform('account',{env})}>{t.checkBalance}</button>
            <button type="button" className="negative" disabled={!!busy||!!state.sessions.length}
              onClick={()=>perform('disconnect',{env})}>{t.removeKey}</button>
          </div>
          {account&&<p>{t.equity} · {account.equity||'—'} &nbsp; {t.margin} · {account.available||'—'}</p>}
        </>:<>
          <p>{t.keyInfo.replace('{mode}',env)} {env==='Demo'&&t.demoAccess}</p>
          <label>API Key<input type="password" autoComplete="off" disabled={!!busy} value={key}
            onChange={event=>setKey(event.target.value)}/></label>
          <label>API Secret<input type="password" autoComplete="new-password" disabled={!!busy} value={secret}
            onChange={event=>setSecret(event.target.value)}/></label>
          <button type="button" className="secondary wide"
            disabled={!!busy||!!state.sessions.length||!key.trim()||!secret.trim()}
            onClick={()=>perform('connect',{key,secret,env})}>
            <ShieldCheck size={16}/>{t.verifySave} · {env}
          </button>
        </>}
        <small>{t.keyProtection} · Windows DPAPI / Ubuntu Secret Service</small>
      </>}

      {page==='chatgpt'&&<>
        {signed&&<div className="titleRow">
          <strong className="positive">{nativeChat?t.nativeSigned:t.signedIn}</strong>
          <button type="button" disabled={!!busy} onClick={()=>perform('logout')}>{t.signOut}</button>
        </div>}
        {!nativeChat&&(!signed||!models.length)&&
          <button type="button" className="login" disabled={!!busy} onClick={()=>perform('login')}>
            {busy==='login'?t.waitingLogin:signed?t.signInAgain:t.login}
          </button>}
        {!nativeChat&&<>
          <button type="button" className="secondary wide" disabled={!!busy} onClick={()=>perform('loginNative')}>
            {busy==='loginNative'?t.waitingLogin:t.nativeLogin}
          </button>
          <small>{t.nativeLoginHint}</small>
        </>}
        <label htmlFor="chat-model" className="modelField">{t.chatModel}</label>
        <div className="row">
          <select id="chat-model" value={model} disabled={!!busy||!signed||!models.length}
            onChange={event=>void perform('selectModel',{model:event.target.value})}>
            {!model&&<option disabled value="">{!signed?t.modelSignIn:models.length?t.pickModel:t.noModels}</option>}
            {models.map(m=><option key={m.id} value={m.id}>{m.name}</option>)}
          </select>
          <button type="button" disabled={!signed||!!busy} className="secondary" aria-label={t.refreshModels}
            title={t.refreshModels} onClick={()=>perform('models')}>
            <RefreshCw size={16} className={busy==='models'?'spin':''}/>
          </button>
        </div>
        {signed&&!!models.length&&!model&&<small className="negative">{t.modelUnavailable}</small>}
        {selected&&<label>{t.reasoning}
          <select value={effort||''} disabled={!!busy||!selected.efforts?.length}
            onChange={event=>void perform('selectEffort',{model,effort:event.target.value||null})}>
            <option value="">{t.defaultEffort}{selected.defaultEffort?' · '+selected.defaultEffort:''}</option>
            {selected.efforts?.map(value=><option key={value} value={value}>{value}</option>)}
          </select>
          {!selected.efforts?.length&&<small>{t.reasoningUnavailable}</small>}
        </label>}
        <PlanLimits signed={signed} nativeChat={nativeChat} windows={limits} reload={reload}/>
        <small>{t.chatAccess}</small>
      </>}

      {page==='general'&&<>
        <div className="titleRow">
          <h3 id="language-label">{t.language}</h3>
          <div role="group" aria-labelledby="language-label" className="segments">
            {(['ru','en'] as const).map(code=>
              <button type="button" key={code} lang={code} aria-pressed={language===code}
                className={language===code?'chosen':''} onClick={()=>changeLanguage(code)}>
                {code==='ru'?'Русский':'English'}
              </button>)}
          </div>
        </div>
        {!saved&&<div className="warning" role="alert">{t.notSaved}</div>}
        <hr/>
        <CandleContext {...context}/>
        <hr/>
        <button type="button" className="secondary wide" onClick={()=>showDiagnostics(true)}>
          <FileText size={16}/>{t.diagnostics}
        </button>
      </>}

      {busy&&busy!=='login'&&busy!=='loginNative'&&<small role="status">{t.connecting}</small>}
      {status&&<div className="warning" role="alert">{localize(status)}</div>}
    </div>
  </dialog>
}
