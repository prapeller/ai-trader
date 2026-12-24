import {useEffect,useRef,useState} from 'react'
import {FileText, Globe2, KeyRound, RefreshCw, ShieldCheck, Sparkles, UserRound, X} from 'lucide-react'
import {useLocale} from './locale'
import {PlanLimits} from './PlanLimits'
import {Diagnostics} from './Diagnostics'
import {call, message, type State, type Env, type Account} from './api'

export type ProfileSection='bybit'|'chatgpt'|'general'
type Props={
  section:ProfileSection
  state:State
  env:Env
  changeMode:(value:Env)=>void
  close:()=>void
  credentialsChanged:()=>void
  reload:()=>Promise<void>
}

export function Settings({section,state,env,changeMode,close,credentialsChanged,reload}:Props){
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
    if(value===env||busy||state.active)return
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
              aria-pressed={value===env} disabled={!!busy||!!state.active}
              className={value===env?(value==='Demo'?'chosen':'short'):''}
              onClick={()=>switchEnvironment(value)}>{value}</button>)}
          </div>
        </div>
        {state.active&&<small>{t.modeLocked}</small>}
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
            <button type="button" className="negative" disabled={!!busy||!!state.active}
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
            disabled={!!busy||!!state.active||!key.trim()||!secret.trim()}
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
        <button type="button" className="secondary wide" onClick={()=>showDiagnostics(true)}>
          <FileText size={16}/>{t.diagnostics}
        </button>
      </>}

      {busy&&busy!=='login'&&busy!=='loginNative'&&<small role="status">{t.connecting}</small>}
      {status&&<div className="warning" role="alert">{localize(status)}</div>}
    </div>
  </dialog>
}
