import {useEffect, useState, type FormEvent} from 'react'
import {ArrowLeft, Calculator, ChevronRight, ShieldCheck, OctagonPause, RefreshCw, AlertTriangle} from 'lucide-react'
import {useLocale} from './locale'
import {call, type Plan, type Report, type Session, type Env, type Proposal} from './api'

import {pilotDefaults,pilotPayload,PilotFields,PilotPanel,PilotSummary,usePilotLabels} from './Pilot'

export const blank = {
  ...pilotDefaults,
  side:'', prices:'', factor:'', stop:'', target:'', trigger:'MarkPrice',
  capital:'', risk:'', lossLimit:'', maxVolume:'', maxLeverage:'', fee:'', slip:'', funding:'',
  minutes:'', emergency:'', end:'', signal:'', level:''
}
export type Form = typeof blank
export function applyProposal(form:Form,d:Proposal,prompt:string,interval:string){
  const filter=d.signal==='lte'||d.signal==='gte'
  const copy={...form,mode:d.signal==='ai'?'pilot':'rules',strategy:prompt,frames:interval,
    signal:filter?d.signal!:d.signal==='ai'?'now':'',level:filter&&d.level?String(d.level):''}
  if(d.prices.length) copy.prices=d.prices.join('  ')
  for(const key of ['side','factor','stop','target','minutes','risk'] as const){
    if(d[key]!=null)copy[key]=String(d[key])
  }
  return copy
}
type Props = {
  form:Form, update:(v:Form)=>void, env:Env, symbol:string, preview:Plan|null, show:(p:Plan|null)=>void,
  backToChat:()=>void,model:string,interval:string,contextMinutes:number,chatId:string,active:Session|null, connected:boolean, settings:()=>void, reload:()=>Promise<void>,report:Report
}
function Orders({p}:{p:Plan}){
  const {t,fmt}=useLocale()
  const w=usePilotLabels()
  const policy=(value:string)=>(value==='cancel'?t.cancelEntries:t.manual).toLowerCase()
  return <>
    <div className="titleRow"><strong>{p.symbol} · {p.side==='Buy'?'Long':'Short'}</strong>
      <span className={'badge '+p.env}>{p.env} {p.account}</span></div>
    <div className="orderTable">
      <div><small>{t.entry}</small><small>{t.price}</small><small>{t.quantity}</small></div>
      {p.orders.map((o,i)=><div key={o.link} title={o.link}><span>#{i+1}</span><b>{o.price}</b><b>{o.qty}</b></div>)}
    </div>
    <dl>
      <dt>{t.average}</dt><dd>{fmt(p.average)}</dd>
      <dt>{t.volume}</dt><dd>{fmt(p.volume,4)}</dd>
      <dt>{t.stop} · {p.trigger==='MarkPrice'?t.mark:t.last}</dt><dd className="negative">{p.stop}</dd>
      <dt>{t.target}</dt><dd>{p.target||t.noTarget}</dd>
      <dt>{t.commission} {p.env==='Demo'||!p.connected?'· '+t.estimate:''}</dt><dd>{fmt(p.rate)}%</dd>
      {p.leverage&&<><dt>{t.leverage}</dt><dd>{p.leverage}×</dd></>}
      <dt>{t.condition}</dt><dd>{p.signal==='now'?(p.pilot?w('condition'):t.now):(p.pilot?'AI + ':'')+t.price+(p.signal==='gte'?' ≥ ':' ≤ ')+p.level}</dd>
      <dt>{t.duration}</dt><dd>{p.minutes} {t.minuteUnit}</dd>
    </dl>
    <article className="risk">
      <span>{t.loss}</span>
      <strong>{fmt(p.loss,6)} <small>{t.of} {fmt(p.budget,6)} USDT</small></strong>
    </article>
    <p>{t.policy.replace('{emergency}',policy(p.emergency)).replace('{end}',policy(p.end))}</p>
  </>
}

function Confirm({plan,back,start,busy,settings}:{plan:Plan,back:()=>void,start:(s:string)=>void,busy:boolean,settings:()=>void}){
  const {t}=useLocale()
  const w=usePilotLabels()
  const [accepted,accept]=useState(false)
  const [text,setText]=useState('')
  const [now,setNow]=useState(Date.now())
  useEffect(()=>{const t=setInterval(()=>setNow(Date.now()),500);return ()=>clearInterval(t)},[])
  const ttl=Math.max(0,plan.validUntil-Math.floor(now/1000))
  const phrase=plan.env+' '+plan.symbol+(plan.pilot?' AI':'')
  return <div className="stack">
    <button className="back" onClick={back} disabled={busy}><ArrowLeft size={15}/>{t.edit}</button>
    <Orders p={plan}/>
    {plan.pilot&&<><PilotSummary plan={plan}/>
      <div className="warning">{w('caution')}</div>
      <label className="pilotCheck"><input type="checkbox" checked={accepted} onChange={e=>accept(e.target.checked)}/>{w('accept')}</label>
    </>}
    <div className="warning"><AlertTriangle size={17}/>{t.warning}</div>
    {plan.connected?<><label>{t.confirm} <b>{phrase}</b><input value={text} onChange={e=>setText(e.target.value)} autoComplete="off"/></label>
      <button className={plan.env==='Live'?'danger wide':'primary wide'} disabled={busy||text!==phrase||!ttl||!!plan.pilot&&!accepted} onClick={()=>start(text)}>
        {busy?t.submitting:!ttl?t.expired:(plan.env==='Live'?t.startLive:t.startDemo)+' · '+ttl+' '+t.secondUnit}</button></>:
      <button className="primary wide" onClick={()=>{back();settings()}}>{t.connectBybit} {plan.env}<ChevronRight size={16}/></button>}
  </div>
}

export function Planner({env,symbol,chatId,backToChat,model,interval,contextMinutes,form,update,preview,show,active,connected,settings,reload,report}:Props){
  const {t,language,stamp,statusName,localize,orderStatus}=useLocale()
  const w=usePilotLabels()
  const pilot=form.mode==='pilot'
  const labels = {
    factor:t.factor, stop:t.stop, target:t.target, capital:t.capital, risk:t.risk,
    lossLimit:t.lossLimit, maxVolume:t.maxVolume, maxLeverage:t.maxLeverage,
    fee:t.fee, slip:t.slip, funding:t.funding, minutes:t.minutes, level:t.signalLevel
  }
  const actions=[['cancel',t.cancelEntries],['manual',t.manual]]
  const [busy,setBusy]=useState(false)
  const set=(key:keyof Form,value:string)=>update({...form,[key]:value})
  const field=(k:keyof typeof labels,optional=false)=><label>{labels[k]}
    <input required={!optional} inputMode="decimal" placeholder={optional?t.optional:'—'} value={form[k]} onChange={e=>set(k,e.target.value)}/></label>
  const select=(k:keyof Form,label:string,values:string[][])=><label>{label}
    <select required value={form[k]} onChange={e=>set(k,e.target.value)}>
      <option disabled value="">{t.chooseAction}</option>
      {values.map(([value,name])=><option key={value} value={value}>{name}</option>)}
    </select></label>
  const perform=async(action:string,data:object)=>{
    setBusy(true)
    try{
      const result=await call<Plan>(action,{...data,chatId,env,symbol})
      if(action==='preview') show(result)
      else show(null)
    }catch(e){report(e)}
    finally{await reload();setBusy(false)}
  }
  const calculate=(e:FormEvent)=>{
    e.preventDefault()
    if(!form.side){report('Укажите Long или Short.');return}
    if(form.mode==='analyst')return
    if(pilot&&(!form.strategy.trim()||Number(form.volumeMultiple)===1)){
      report('Проверьте параметры автопилота.');return
    }
    if(pilot&&!model){report('Выберите доступную модель в настройках.');return}
    const normalized=Object.fromEntries(Object.entries(form).filter(([k])=>!(k in pilotDefaults)).map(([k,v])=>[k,v.trim().replaceAll(',','.')||null]))
    const prices=normalized.prices?.split(/[\s;]+/).filter(Boolean)||[]
    void perform('preview',{...normalized,env,symbol,prices,
      ...(pilot?{pilot:pilotPayload(form,interval,contextMinutes,model,language)}:{}),
      level:form.signal==='now'?null:normalized.level,
      factor:prices.length===1?'1':normalized.factor, fee:env==='Live'&&connected?null:normalized.fee})
  }
  if(active)return <div className="stack">
    <div className="titleRow"><b>{statusName(active.status)}</b>{t.until} {stamp(active.expires)}</div>
    <div className="warning">{localize(active.message)}</div>
    <button className="danger wide" disabled={busy} onClick={()=>perform('stop',{id:active.id})}><OctagonPause size={17}/>{t.halt}</button>
    {active.status==='review'&&<button className="secondary wide" disabled={busy} onClick={()=>perform('reconcile',{id:active.id})}><RefreshCw size={15}/>{t.reconcile}</button>}
    {active.plan.run&&<PilotPanel key={active.id} session={active} busy={busy}
      control={(operation,text)=>perform('pilotControl',{id:active.id,operation,text})}/>}
    <Orders p={active.plan}/>
    {active.plan.orders.map(o=><small key={o.link} className="mono">{o.link} · {orderStatus(o.state)}</small>)}
  </div>
  if(preview)return <Confirm key={preview.id} plan={preview} busy={busy} settings={settings} back={()=>show(null)}
    start={confirmation=>perform('confirm',{id:preview.id,confirmation})}/>
  const modes=<div className="segments pilotModes" aria-label={w('mode')}>
    {['analyst','rules','pilot'].map(m=><button type="button" key={m} className={form.mode===m?'chosen':''}
      aria-pressed={form.mode===m} onClick={()=>{if(form.mode!==m)update({...form,mode:m,signal:m==='pilot'?'now':'',level:''})}}>
      {m==='pilot'?'AI Autopilot':w(m)}</button>)}
  </div>
  if(form.mode==='analyst')return <div className="stack">{modes}<p>{w('consult')}</p>
    <button className="secondary wide" onClick={backToChat}>{t.backToChat}</button></div>
  return <form className="stack" onSubmit={calculate}>
    {modes}
    {pilot&&<PilotFields form={form} set={set} interval={interval}/>}
    <div className="titleRow"><h3>{t.ladder}</h3><span className={'badge '+env}>{env}</span></div>
    <div className="segments"><button type="button" className={form.side==='Buy'?'chosen':''} onClick={()=>set('side','Buy')}>Long</button>
      <button type="button" className={form.side==='Sell'?'short':''} onClick={()=>set('side','Sell')}>Short</button></div>
    {select('signal',pilot?w('gate'):t.timing,[['now',pilot?w('condition'):t.afterConfirmation],['gte',t.gte],['lte',t.lte]])}
    {form.signal&&form.signal!=='now'&&field('level')}
    <label>{t.prices}
      <input required value={form.prices} placeholder={t.orderPrices} onChange={e=>set('prices',e.target.value)}/></label>
    <div className="pair">
      {field('factor',form.prices.trim().split(/[\s;]+/).length<=1)}
      {field('minutes')}{field('stop')}{field('target',true)}
    </div>
    {select('trigger',t.trigger,[['MarkPrice',t.mark],['LastPrice',t.last]])}
    <h3><ShieldCheck size={16}/>{t.limits}</h3>
    <div className="pair">{field('capital')}{field('risk')}{field('lossLimit')}{field('maxVolume')}{field('maxLeverage')}
      {field('slip')}{field('funding')}{(env==='Demo'||!connected)&&field('fee')}</div>
    <p>{t.limitInfo}</p>
    {select('emergency',t.onFailure,actions)}
    {select('end',t.onEnd,actions)}
    <p>{t.failureInfo}</p>
    <button className="primary wide" disabled={busy||!symbol}><Calculator size={17}/>{busy?t.checking:t.calculate}</button>
  </form>
}
