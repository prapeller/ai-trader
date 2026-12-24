import {useEffect, useRef, useState, type ReactNode} from 'react'
import {X, RotateCcw, Check} from 'lucide-react'
import {useLocale} from './locale'
import {defaults, palette, supportsOI, validPeriods, type Studies, type Study, type Period} from './studies'

type Props={
  initial:Studies, interval:string,
  onApply:(studies:Studies)=>void, onClose:()=>void
}

export function StudyDialog({initial,interval,onApply,onClose}:Props){
  const {t}=useLocale()
  const modal=useRef<HTMLDialogElement>(null)
  const [enabled,setEnabled]=useState(initial.enabled)
  const [periods,setPeriods]=useState(initial.periods)
  const available=supportsOI(interval)
  const valid=validPeriods(periods)
  useEffect(()=>{
    const dialog=modal.current!
    dialog.showModal()
    return ()=>dialog.close()
  },[])

  function field(key:Period, name:string, label=t.period){
    return <label className="periodField">
      <span>{label}</span>
      <input type="number" inputMode="numeric" min={2} max={250} step={1} required
        aria-label={name+' · '+label} value={periods[key]||''}
        onChange={event=>setPeriods({...periods,[key]:Number(event.target.value)})}/>
    </label>
  }

  function row(id:Study, name:string, description:string, inputs?:ReactNode){
    const unavailable=id==='oi'&&!available
    return <div className={'studyRow'+(enabled[id]&&!unavailable?' selected':'')}>
      <label className="studyToggle">
        <input type="checkbox" checked={enabled[id]} disabled={unavailable}
          onChange={event=>setEnabled({...enabled,[id]:event.target.checked})}/>
        <span>
          <strong><i style={{background:palette[id]}}/>{name}</strong>
          <small>{description}</small>
        </span>
      </label>
      {inputs}
    </div>
  }

  return <dialog ref={modal} className="studyDialog" aria-labelledby="study-title"
    onCancel={onClose} onClick={e=>{if(e.target===modal.current)onClose()}}>
    <form onSubmit={e=>{e.preventDefault();if(valid)onApply({enabled,periods})}}>
      <div className="titleRow">
        <h2 id="study-title">{t.indicators}</h2>
        <button type="button" aria-label={t.close} onClick={onClose}><X size={19}/></button>
      </div>
      <div className="studyList">
        <h3>{t.belowChart}</h3>
        {row('volume',t.tradeVolume,t.volumeInfo,field('volume',t.avgVolume,'SMA'))}
        {row('rsi','RSI',t.rsiInfo,field('rsi','RSI'))}
        {row('macd','MACD',t.macdInfo,<>
          {field('fast','MACD',t.fastPeriod)}
          {field('slow','MACD',t.slowPeriod)}
          {field('signal','MACD',t.signalPeriod)}
        </>)}
        {row('oi',t.openInterest+' · OI',available?t.oiInfo:t.oiUnsupported)}
        <h3>{t.overPrice}</h3>
        {row('ema1','EMA 1',t.emaInfo,field('ema1','EMA 1'))}
        {row('ema2','EMA 2',t.emaInfo,field('ema2','EMA 2'))}
        {row('sma','SMA',t.smaInfo,field('sma','SMA'))}
        {row('bands',t.bands,t.bandsInfo,field('bands',t.bands))}
      </div>
      <div className="studyFoot">
        {valid?<small>{t.indicatorNote}</small>:<small className="negative" role="alert">{t.invalidPeriods}</small>}
        <div className="row">
          <button type="button" onClick={()=>{setEnabled(defaults.enabled);setPeriods(defaults.periods)}}>
            <RotateCcw size={14}/>{t.resetStudies}
          </button>
          <span className="spacer"/>
          <button type="button" onClick={onClose}>{t.cancel}</button>
          <button className="primary" type="submit" disabled={!valid}><Check size={16}/>{t.apply}</button>
        </div>
      </div>
    </form>
  </dialog>
}
