import {useRef, useState} from 'react'
import {ArrowLeft, ClipboardCopy, FileText, X} from 'lucide-react'
import {version} from '../package.json'
import {call, message} from './api'
import {useLocale} from './locale'

type Report = {
  text: string
  count: number
  truncated: boolean
  outsideRetention: boolean
}
type Range = {start: string, end: string}
const hour = 60 * 60 * 1000

function localInput(timestamp:number) {
  const local = new Date(timestamp)
  return new Date(timestamp - local.getTimezoneOffset() * 60000).toISOString().slice(0,16)
}

function last(hours:number):Range {
  const now = Date.now()
  const beginning = Math.ceil((now-hours*hour)/60000)*60000
  return {start:localInput(beginning),end:localInput(now)}
}

export function Diagnostics({back,close}:{back:()=>void,close:()=>void}) {
  const {t,localize}=useLocale()
  const [range,setRange]=useState(()=>last(1))
  const [report,setReport]=useState<Report|null>(null)
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState('')
  const [copyStatus,setCopyStatus]=useState<'copied'|'select'|''>('')
  const textBox=useRef<HTMLTextAreaElement>(null)
  const start = range.start ? new Date(range.start).getTime() : NaN
  const parsedEnd = range.end ? new Date(range.end).getTime() : NaN
  const end = parsedEnd + 59999
  const valid = Number.isFinite(start) && Number.isFinite(end) && start <= end

  function update(next:Range) {
    setRange(next);setReport(null);setError('');setCopyStatus('')
  }

  async function prepare(event:React.FormEvent) {
    event.preventDefault()
    if(!valid||busy)return
    setBusy(true);setError('');setCopyStatus('');setReport(null)
    try {
      setReport(await call<Report>('diagnosticReport',{start,end}))
    } catch (issue) {
      setError(message(issue))
      const report = {
        format:'AI Trader diagnostics 1', version,
        platform:navigator.platform,
        created_utc:new Date().toISOString(),
        from_utc:new Date(start).toISOString(),
        through_utc:new Date(end).toISOString(),
        status:'diagnostic_report_unavailable'
      }
      setReport({text:JSON.stringify(report,null,2),count:0,truncated:false,outsideRetention:false})
    } finally {setBusy(false)}
  }

  async function copy() {
    if(!report)return
    try {
      await navigator.clipboard.writeText(report.text)
      setCopyStatus('copied')
    } catch {
      const field=textBox.current
      field?.focus()
      field?.select()
      try {
        setCopyStatus(document.execCommand('copy')?'copied':'select')
      } catch {
        setCopyStatus('select')
      }
    }
  }

  return <div className="shade">
    <section className="modal diagnosticModal stack" role="dialog" aria-modal="true" aria-labelledby="diagnostic-title">
      <div className="titleRow">
        <button type="button" onClick={back} aria-label={t.settings}><ArrowLeft size={17}/></button>
        <h2 id="diagnostic-title">{t.diagnostics}</h2>
        <button type="button" onClick={close} aria-label={t.close}><X size={20}/></button>
      </div>
      <p>{t.diagnosticIntro}</p>
      <form className="stack" onSubmit={prepare}>
        <div className="row diagnosticPresets">
          {([[1,t.diagnosticHour],[24,t.diagnosticDay],[168,t.diagnosticWeek]] as const).map(([hours,label])=>
            <button type="button" className="secondary" disabled={busy} key={hours} onClick={()=>update(last(hours))}>{label}</button>)}
        </div>
        <div className="pair">
          <label>{t.diagnosticStart}
            <input type="datetime-local" value={range.start} disabled={busy} required
              onChange={event=>update({...range,start:event.target.value})}/>
          </label>
          <label>{t.diagnosticEnd}
            <input type="datetime-local" value={range.end} disabled={busy} required
              onChange={event=>update({...range,end:event.target.value})}/>
          </label>
        </div>
        <small>{t.diagnosticZone}</small>
        <button className="secondary wide" disabled={!valid||busy} type="submit">
          <FileText size={16}/>{busy?t.diagnosticPreparing:t.diagnosticPrepare}
        </button>
      </form>
      {!valid&&<div className="warning" role="status">{t.diagnosticInvalid}</div>}
      {error&&<div className="warning" role="alert">{localize(error)} {t.diagnosticFallback}</div>}
      {report&&<>
        {!error&&<small>{report.count ? t.diagnosticCount+' · '+report.count : t.diagnosticEmpty}</small>}
        {report.outsideRetention&&<small>{t.diagnosticOlder}</small>}
        {report.truncated&&<small>{t.diagnosticTruncated}</small>}
        <label>{t.diagnosticPreview}
          <textarea ref={textBox} readOnly spellCheck={false} rows={10} value={report.text}/>
        </label>
        <button className="primary wide" type="button" onClick={copy}>
          <ClipboardCopy size={17}/>{t.diagnosticCopy}
        </button>
        <small role="status">{copyStatus==='copied'?t.diagnosticCopied:copyStatus==='select'?t.diagnosticSelect:''}</small>
      </>}
    </section>
  </div>
}
