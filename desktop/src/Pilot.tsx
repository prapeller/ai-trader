import {useEffect,useState} from 'react'
import {Bot, Clock3, Gauge, Pause, Play, RefreshCw} from 'lucide-react'
import type {Decision,Plan,Session} from './api'
import {useLocale} from './locale'
import {loadStudies} from './studies'
import type {Form} from './Planner'

export const pilotDefaults = {
  mode:'rules', strategy:'', frames:'', every:'5', calls:'72', groups:'1', maxTicks:'5', partial:'50',
  driftBps:'30', permissions:'PLACE_ORDERS', onClose:'yes', nearBps:'0', volumeMultiple:'0'
}

const words = {
  mode:['Режим работы','Mode'], analyst:['Аналитик','Analyst'], rules:['По правилам','Rules'],
  consult:['Анализ по запросу в чате. Заявки не отправляются.','On-demand analysis in chat. No orders are sent.'],
  condition:['По решению ИИ','On AI decision'], gate:['ИИ и дополнительный фильтр цены','AI and optional price filter'],
  strategy:['Условия входа и сопровождения','Entry and management instructions'],
  frames:['Таймфреймы · до 4','Timeframes · up to 4'],
  every:['Интервал, мин','Interval, min'], calls:['Лимит анализов','Analysis limit'],
  groups:['Максимум групп','Max groups'], partial:['Частичный выход, %','Partial exit, %'],
  maxTicks:['Сдвиг, тиков','Move, ticks'], driftBps:['Допуск цены, б.п.','Price drift, bps'],
  nearBps:['Близость к уровню, б.п.','Proximity, bps'], volumeMultiple:['Всплеск объёма, ×','Volume spike, ×'],
  eventHint:['0 выключает событие. 100 б.п. = 1%. Объём сравнивается со средним за 20 свечей первого интервала.',
    '0 disables the event. 100 bps = 1%. Volume uses the 20-bar average on the first timeframe.'],
  closes:['При закрытии свечи','On candle close'],
  access:['Разрешённые действия','Allowed actions'],
  PLACE_ORDERS:['Выставлять утверждённые входы','Submit approved entries'],
  CANCEL_ORDERS:['Снимать оставшиеся входы','Cancel remaining entries'],
  ADJUST_ORDERS:['Сдвигать лимитку к стопу до исполнения','Move an unfilled entry closer to the stop'],
  MOVE_STOP:['Подтягивать стоп','Tighten stop'],
  TAKE_PARTIAL_PROFIT:['Частично фиксировать прибыль','Take partial profit'],
  CLOSE_POSITION:['Закрывать позицию по рынку','Close position at market'],
  INVALIDATE_SCENARIO:['Отменять сценарий и снимать входы','Invalidate scenario and cancel entries'],
  WAIT:['Наблюдать','Wait'], ASK_TRADER:['Запросить уточнение','Ask trader'], END_SESSION:['Завершить по плану','End per plan'],
  ERROR:['Ошибка анализа','Analysis failed'], CLARIFY:['Уточнение трейдера','Trader clarification'],
  summary:['Условия автопилота','Autopilot settings'], budget:['Бюджет на всю сессию','Total session budget'],
  details:['Риск делится между группами. Новый вход возможен только после сверки закрытия. При закрытии позиции остатки входов снимаются. Пауза не отменяет заявки.',
    'Risk is split across groups. Re-entry requires a verified flat position. Remaining entries are canceled on a flat position. Pausing leaves orders in place.'],
  data:['ChatGPT будет получать стратегию, контекст чата и разметку на момент расчёта, свежие свечи, индикаторы, баланс, позицию и заявки. Каждый анализ расходует лимит подписки.',
    'ChatGPT receives your strategy, chat context and drawings at preview, fresh candles, indicators, balances, position and orders. Each review consumes plan usage.'],
  caution:['ИИ сможет торговать без повторных подтверждений до конца сессии. Пауза и завершение сами по себе не закрывают позицию.',
    'AI can trade without further confirmation until expiry. Pausing or ending alone does not close positions.'],
  accept:['Разрешаю автономные действия в указанных пределах','Allow autonomous actions within these limits'],
  next:['Следующий анализ','Next review'], running:['Анализирую…','Analyzing…'], paused:['На паузе','Paused'],
  pause:['Пауза','Pause'], resume:['Возобновить','Resume'], check:['Анализ сейчас','Review now'],
  clarify:['Уточнить стратегию','Clarify strategy'], apply:['Применить и поставить на паузу','Apply and pause'],
  hint:['Уточнение заменяет прошлое дополнение. Лимиты и разрешения остаются прежними. Проверьте текст перед возобновлением.',
    'Replaces the last clarification. Limits and permissions stay fixed. Review the text before resuming.'],
  realised:['Результат, USDT','Realized, USDT'],floating:['Открытая позиция, USDT','Unrealized, USDT'],
  group:['Группа','Group'], remaining:['Остаток бюджета','Budget left'], left:['Осталось','Time left'],
  skipped:['Пропущено','Skipped'], decision:['Решение ИИ','AI decision'], schedule:['Таймер','Timer'],
  fill:['Исполнение','Fill'], zone:['Уровень','Level'], volume:['Объём','Volume'], candle:['Свеча','Candle'],
  chatHint:['«Анализ» не меняет сессию. «Применить» заменяет уточнение текстом без вложений и требует возобновления в плане.',
    'Analyze leaves the session unchanged. Apply replaces the clarification with text only. Resume in the plan.'],
  caps:['До 250 свечей на интервал. Подтягивание стопа и выход при открытых входах требуют права снять их.',
    'Up to 250 bars per timeframe. Tightening or exiting with pending entries requires permission to cancel them.'],
}

export function usePilotLabels(){
  const {language}=useLocale()
  return (key:string)=>words[key as keyof typeof words]?.[language==='ru'?0:1]??key
}

const permissions=['PLACE_ORDERS','CANCEL_ORDERS','ADJUST_ORDERS','MOVE_STOP',
  'TAKE_PARTIAL_PROFIT','CLOSE_POSITION','INVALIDATE_SCENARIO']
const numeric = {every:[1,60], calls:[1,500], groups:[1,10], maxTicks:[1,10000], partial:[1,99],
  driftBps:[1,500], nearBps:[0,500], volumeMultiple:[0,50]}
const list=(s:string)=>s.split(',').filter(Boolean)
export function pilotPayload(form:Form,interval:string,contextMinutes:number,model:string,language:string){
  return {
    strategy:form.strategy.trim(), frames:list(form.frames||interval), contextMinutes,model,language,
    permissions:list(form.permissions),onClose:form.onClose==='yes',studies:loadStudies(),
    ...Object.fromEntries((Object.keys(numeric) as (keyof typeof numeric)[]).map(k=>[k,Number(form[k])]))
  }
}

export function PilotFields({form,set,interval}:{form:Form,set:(k:keyof Form,v:string)=>void,interval:string}){
  const w=usePilotLabels()
  const {steps}=useLocale()
  const frames=list(form.frames||interval)
  const grants=list(form.permissions)
  function toggle(values:string[],v:string){
    return (values.includes(v)?values.filter(s=>s!==v):[...values,v]).join(',')
  }
  const number=(k:keyof typeof numeric)=><label>{w(k)}
    <input required type="number" min={numeric[k][0]} max={numeric[k][1]} step={1}
      value={form[k]} onChange={e=>set(k,e.target.value)}/></label>
  return <section className="pilotCard stack">
    <label>{w('strategy')}<textarea required rows={5} maxLength={12000} value={form.strategy}
      onChange={e=>set('strategy',e.target.value)}/></label>
    <div><small>{w('frames')}</small><div className="pilotFrames">
      {steps.map(([id,label])=><button type="button" key={id}
        disabled={frames.includes(id)?frames.length===1:frames.length>=4} aria-pressed={frames.includes(id)}
        className={frames.includes(id)?'chosen':''} onClick={()=>set('frames',toggle(frames,id))}>{label}</button>)}
    </div></div>
    <div className="pair">{number('every')}{number('calls')}{number('groups')}{number('driftBps')}</div>
    <label className="pilotCheck"><input type="checkbox" checked={form.onClose==='yes'}
      onChange={e=>set('onClose',e.target.checked?'yes':'no')}/>{w('closes')}</label>
    <div className="pair">{number('nearBps')}{number('volumeMultiple')}</div>
    <small>{w('eventHint')}</small>
    <div className="pilotGrants"><strong>{w('access')}</strong>
      {permissions.map(key=><label key={key} className="pilotCheck">
        <input type="checkbox" checked={grants.includes(key)} disabled={key==='PLACE_ORDERS'}
          onChange={()=>set('permissions',toggle(grants,key))}/>{w(key)}</label>)}
    </div>
    <div className="pair">{grants.includes('ADJUST_ORDERS')&&number('maxTicks')}
      {grants.includes('TAKE_PARTIAL_PROFIT')&&number('partial')}</div>
    <small>{w('caps')}</small><small>{w('details')}</small>
  </section>
}

export function PilotSummary({plan}:{plan:Plan}){
  const w=usePilotLabels()
  const {intervalName,t,fmt}=useLocale()
  const p=plan.pilot!
  return <section className="pilotCard stack">
    <h3><Bot size={17}/> AI Autopilot · {plan.env}</h3>
    <p className="chatText">{p.strategy}</p>
    <small>{p.model} · {plan.effort||t.defaultEffort} · {p.frames.map(intervalName).join(' / ')} · {p.contextMinutes} {t.minuteUnit}</small>
    <small>{Object.entries(p.studies.enabled).filter(([,on])=>on).map(([id])=>id.toUpperCase()).join(' · ')}</small>
    <dl>
      <dt>{w('budget')}</dt><dd>{fmt(plan.sessionBudget)} USDT</dd>
      <dt>{w('groups')}</dt><dd>{p.groups}</dd>
      <dt>{w('every')}</dt><dd>{p.every}</dd>
      <dt>{w('calls')}</dt><dd>{p.calls}</dd>
      <dt>{w('driftBps')}</dt><dd>{p.driftBps}</dd>
      <dt>{w('closes')}</dt><dd>{p.onClose?'✓':'—'}</dd>
      <dt>{w('nearBps')}</dt><dd>{p.nearBps||'—'}</dd>
      <dt>{w('volumeMultiple')}</dt><dd>{p.volumeMultiple||'—'}</dd>
    </dl>
    <div className="pilotGrants"><strong>{w('access')}</strong>
      {p.permissions.map(k=><p key={k}>✓ {w(k)}{k==='TAKE_PARTIAL_PROFIT'?' · '+p.partial+'%':k==='ADJUST_ORDERS'?' · '+p.maxTicks+' ticks':''}</p>)}
    </div>
    <small>{w('details')}</small><small>{w('data')}</small>
  </section>
}

export function DecisionCard({item}:{item:Decision}){
  const w=usePilotLabels()
  const {stamp,localize}=useLocale()
  return <div className="pilotDecision">
    <small>{stamp(item.time)} · {item.event==='manual'?'':w(item.event)+' · '}{w('group')} {item.group}</small>
    <b>{item.result==='SKIPPED'?w('skipped')+' · ':item.result==='DECISION'?w('decision')+' · ':''}{w(item.action)}</b>
    <p className="chatText">{item.action==='ERROR'?localize(item.reason):item.reason}</p>
  </div>
}

function duration(seconds:number){
  const n=Math.max(0,seconds)
  return [Math.floor(n/3600),Math.floor(n/60)%60,n%60].map(s=>String(s).padStart(2,'0')).join(':')
}

export function PilotPanel({session,busy,control}:{session:Session,busy:boolean,control:(op:string,text?:string)=>Promise<void>}){
  const {plan:p,status}=session
  const run=p.run!, options=p.pilot!, last=run.history.at(-1)
  const {fmt,localize}=useLocale()
  const w=usePilotLabels()
  const [now,setNow]=useState(Math.floor(Date.now()/1000))
  const [note,setNote]=useState(run.clarification||'')
  useEffect(()=>setNote(run.clarification||''),[run.clarification])
  useEffect(()=>{
    const timer=setInterval(()=>setNow(Math.floor(Date.now()/1000)),1000)
    return ()=>clearInterval(timer)
  },[])
  const blocked=status==='review'||status==='cancelling'||session.expires<=now
  return <>
    <section className="pilotCard stack">
      <div className="titleRow"><h3><Bot size={18}/>AI Autopilot</h3>
        <span className={'badge '+p.env}>{p.env}</span>
      </div>
      <dl>
        <dt>{w('left')}</dt><dd><Clock3 size={12}/> {duration(session.expires-now)}</dd>
        <dt>{w('next')}</dt><dd className={blocked||run.paused?'':'positive'}>
          {blocked?'—':run.paused?w('paused'):run.running?w('running'):duration(run.next-now)}</dd>
        <dt>{w('calls')}</dt><dd>{run.calls} / {options.calls}</dd>
        <dt>{w('group')}</dt><dd>{run.group} / {options.groups}</dd>
        <dt>{w('remaining')}</dt><dd>{fmt(run.remaining,6)} USDT</dd>
        <dt>{w('realised')}</dt><dd>{fmt(run.pnl,6)}</dd>
        <dt>{w('floating')}</dt><dd>{fmt(run.floating||0,6)}</dd>
      </dl>
      {run.paused&&run.pauseReason&&<p className="warning">{localize(run.pauseReason)}</p>}
      {last&&<DecisionCard item={last}/>}
      {!blocked&&<>
        <div className="pair">
          <button type="button" className="secondary" disabled={busy||(run.paused&&run.calls>=options.calls)}
            onClick={()=>control(run.paused?'resume':'pause')}>
            {run.paused?<Play size={15}/>:<Pause size={15}/>}{w(run.paused?'resume':'pause')}</button>
          <button type="button" className="subtle" disabled={busy||run.running||run.paused||run.calls>=options.calls}
            onClick={()=>control('evaluate')}><RefreshCw size={14}/>{w('check')}</button>
        </div>
        <details><summary>{w('clarify')}</summary>
          <small>{w('hint')}</small>
          <textarea maxLength={4000} rows={4} value={note} onChange={e=>setNote(e.target.value)}/>
          <button className="secondary wide" disabled={busy||!note.trim()} onClick={()=>control('clarify',note)}>{w('apply')}</button>
        </details>
      </>}
      {run.clarification&&<p className="chatText">{w('CLARIFY')} · {run.clarification}</p>}
    </section>
    <details><summary><Gauge size={14}/> {w('summary')}</summary><PilotSummary plan={p}/></details>
  </>
}
