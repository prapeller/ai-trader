import {useEffect, useRef, useState} from 'react'
import {ExternalLink, RefreshCw} from 'lucide-react'
import {call, message, type UsageWindow} from './api'
import {useLocale} from './locale'

type Props = {
  signed: boolean
  nativeChat: boolean
  windows: UsageWindow[]
  reload: () => Promise<void>
}

function WindowCard({minutes, value, loading}: {
  minutes: UsageWindow['minutes'], value?: UsageWindow, loading:boolean
}) {
  const {t, locale, fmt} = useLocale()
  const label = minutes === 300 ? t.fiveHours : t.weekly
  const remaining = value ? 100 - value.usedPercent : null
  const localTime = (time:number) => new Date(time * 1000).toLocaleString(locale, {
    day:'numeric', month:'short', hour:'2-digit', minute:'2-digit', hourCycle:'h23'
  })
  return <section className="quotaCard" aria-label={label}>
    <strong>{label}</strong>
    {value && remaining !== null ? <>
      <div className="quotaValue">{fmt(remaining,2)}% <small>{t.remaining}</small></div>
      <progress aria-label={label+' · '+t.remaining} value={remaining} max={100}
        className={remaining<=10?'quotaCritical':''}/>
      <small>{value.resetsAt ? t.resetAt+' · '+localTime(value.resetsAt) : t.resetUnknown}</small>
      <small>{t.observed} {localTime(value.observedAt)}</small>
    </> : <>
      <div className="quotaValue">—</div>
      <small>{loading?t.loadingLimits:t.notReported}</small>
    </>}
  </section>
}

export function PlanLimits({signed,nativeChat,windows,reload}:Props) {
  const {t,localize} = useLocale()
  const [loading,setLoading] = useState(false)
  const [error,setError] = useState('')
  const version = useRef(0)
  async function refresh(force:boolean) {
    const current = ++version.current
    setLoading(true)
    setError('')
    try {
      await call('refreshLimits',{force})
      if(current===version.current)await reload()
    } catch(e) {
      if(current===version.current)setError(message(e))
    } finally {
      if(current===version.current)setLoading(false)
    }
  }

  useEffect(()=>{
    if(signed)void refresh(false)
    else {setLoading(false);setError('')}
    return ()=>{version.current++}
  },[signed,nativeChat])

  const buckets = new Map<string,string>()
  if(signed)for(const row of windows)buckets.set(row.bucket,row.name)
  if(!buckets.size)buckets.set('codex','Codex')
  const incomplete = [...buckets.keys()].some(bucket=>windows.filter(w=>w.bucket===bucket).length<2)
  return <div className="quotaPanel" aria-busy={loading}>
    <div className="titleRow">
      <strong>{t.planLimits}</strong>
      <div className="row">
        <button type="button" className="usageLink" onClick={()=>call('openUsage').catch(e=>setError(message(e)))}>
          {t.usagePage}<ExternalLink size={13}/>
        </button>
        <button type="button" disabled={!signed||loading} aria-label={t.refreshLimits}
          title={t.refreshLimits} onClick={()=>refresh(true)}>
          <RefreshCw size={15} className={loading?'spin':''}/>
        </button>
      </div>
    </div>
    {[...buckets].map(([id,name])=><div key={id}>
      {(buckets.size>1||id!=='codex')&&<small>{name}</small>}
      <div className="pair">
        {([300,10080] as const).map(minutes=><WindowCard key={minutes} minutes={minutes}
          value={signed?windows.find(w=>w.bucket===id&&w.minutes===minutes):undefined} loading={loading}/>)}
      </div>
    </div>)}
    <small role="status">{!signed?t.usageSignIn:loading?t.loadingLimits:incomplete?(nativeChat?t.missingLimits:t.nativeLimitsHint):t.localReset}</small>
    {error&&<div className="warning" role="alert">{localize(error)}</div>}
  </div>
}
