import {useEffect,useRef,useState} from 'react'
import {Archive,History,OctagonPause,RotateCcw,Trash2,X} from 'lucide-react'
import {call,message,type ChatInfo,type Env,type Session} from './api'
import {useLocale} from './locale'

type Props={
  env:Env,current:string,sessions:Session[],select:(row:ChatInfo,plan:boolean)=>void,
  finished:(row:ChatInfo,deleted:boolean)=>void,reload:()=>Promise<unknown>,close:()=>void
}
type Choice={row:ChatInfo,mode:'archive'|'delete'|'stop',sessionId?:string}

export function ChatHistory({env,current,sessions,select,finished,reload,close}:Props){
  const {t,locale,localize,intervalName,statusName,orderStatus,fmt}=useLocale()
  const dialog=useRef<HTMLDialogElement>(null)
  const [chats,setChats]=useState<ChatInfo[]>()
  const [closed,setClosed]=useState(false)
  const [choice,choose]=useState<Choice|null>(null)
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState('')
  const [revision,refresh]=useState(0)
  const dates=new Intl.DateTimeFormat(locale,{dateStyle:'short',timeStyle:'short'})
  const date=(seconds:number)=>dates.format(seconds*1000)
  const byChat=new Map(sessions.map(s=>[s.chat_id,s]))
  const selected=choice&&byChat.get(choice.row.chatId)
  const changed=choice&&choice.sessionId!==selected?.id
  const visible=chats?.filter(row=>row.closed===closed)
    .sort((a,b)=>Number(byChat.has(b.chatId))-Number(byChat.has(a.chatId)))

  useEffect(()=>{
    const node=dialog.current!
    node.showModal()
    return ()=>node.close()
  },[])
  useEffect(()=>{
    let cancelled=false,timer:number
    async function load(){
      try{
        const rows=await call<ChatInfo[]>('listChats',{env})
        if(cancelled)return
        setChats(rows)
        if(rows.some(row=>row.status==='pending'))timer=window.setTimeout(load,2500)
      }catch(e){if(!cancelled)setError(message(e))}
    }
    void load()
    return ()=>{cancelled=true;clearTimeout(timer)}
  },[env,revision,current])

  function dismiss(){
    if(busy)return
    if(choice){choose(null);setError('')}
    else close()
  }
  async function open(row:ChatInfo,plan=false){
    setBusy(true);setError('')
    try{
      await call('openChat',{chatId:row.chatId,env,symbol:row.symbol,interval:row.interval})
      select(row,plan)
    }catch(e){setError(message(e))}
    finally{setBusy(false)}
  }
  async function confirm(){
    if(!choice||changed||busy)return
    const {row,mode,sessionId}=choice
    const workspace={symbol:row.symbol,env,chatId:row.chatId}
    setBusy(true);setError('')
    try{
      if(mode==='stop'){
        await call('stop',{...workspace,id:sessionId})
      }else{
        await call('finishChat',{...workspace,mode,cancelSessionId:sessionId})
        finished(row,mode==='delete')
      }
      choose(null)
    }catch(e){setError(message(e))}
    finally{await reload();refresh(v=>v+1);setBusy(false)}
  }

  function details(s:Session){
    const p=s.plan
    const uncertain=['review','cancelling','sending'].includes(s.status)
    const open=p.orders.filter(o=>o.state==='New'||o.state==='PartiallyFilled').length
    const position=p.positionSize??'—'
    const brief=[statusName(s.status),t.openEntries+' '+(uncertain?'—':open),
      t.position+' '+(uncertain?'—':position)].join(' · ')
    const remaining=Math.ceil((s.expires-Date.now()/1000)/60)
    const time=remaining>0?t.remaining+' '+remaining+' '+t.minuteUnit:t.until+' '+date(s.expires)
    const full=[
      s.environment+' '+p.symbol+' · '+p.account+' · '+p.side+' · '+s.id,
      statusName(s.status)+' · '+t.until+' '+date(s.expires),localize(s.message),
      t.volume+' '+fmt(p.volume,4)+' · '+t.leverage+' '+(p.leverage||'—')+'×',
      t.loss+' '+fmt(p.loss,6)+' USDT',
      t.stop+' '+p.stop+' · '+t.target+' '+(p.target||'—'),
      t.position+' '+position+' · '+t.observed+' '+(p.observedAt?date(p.observedAt):'—'),
      ...p.orders.map(o=>[o.link,orderStatus(o.state),o.price+' × '+o.qty,t.filledQty+' '+(o.filled??'—')].join(' · '))
    ].join('\n')
    return {brief,full,time}
  }
  const action=choice?.mode==='stop'?t.halt:choice?.mode==='delete'?t.deleteChat:t.archiveChat
  return <dialog ref={dialog} className="modal profileDialog historyDialog" aria-labelledby="history-heading"
    onCancel={event=>{event.preventDefault();dismiss()}}>
    <div className="profileHeading row">
      <History size={20}/><h2 id="history-heading">{choice?action:t.chats}</h2>
      <span className={'badge '+env}>{env}</span><span className="spacer"/>
      <button aria-label={t.close} disabled={busy} onClick={dismiss}><X size={18}/></button>
    </div>
    {!choice&&<div className="profileNav">
      {[false,true].map(value=><button key={String(value)} aria-pressed={value===closed}
        className={value===closed?'chosen':''} onClick={()=>setClosed(value)}>
        {value?t.archivedChats:t.openChats} · {chats?.filter(c=>c.closed===value).length??'—'}
      </button>)}
    </div>}
    <div className="profileContent stack" key={choice?.row.chatId||String(closed)}>
      {error&&<div role="alert" className="warning">{localize(error)}</div>}
      {choice?<div className="stack">
        <strong>{choice.row.symbol} · {choice.row.title||t.newChat}</strong>
        {changed?<div className="warning">{t.sessionChanged}</div>:selected&&<>
          <div className="warning">{t.activeChatWarning}</div>
          <div className="sessionInfo">{details(selected).full}</div>
          <button className="secondary wide" disabled={busy} onClick={()=>open(choice.row,true)}>{t.manageSession}</button>
        </>}
        {choice.mode!=='stop'&&<p>{choice.mode==='delete'?t.deleteChatWarning:t.archiveChatHint}</p>}
        <div className="row historyActions">
          <button className="subtle" disabled={busy} onClick={dismiss}>{t.cancel}</button>
          <button className={selected||choice.mode==='delete'?'danger':'secondary'} disabled={busy||!!changed}
            onClick={confirm}>{busy?t.checking:selected&&choice.mode!=='stop'?
              (choice.mode==='delete'?t.cancelAndDelete:t.cancelAndArchive):action}</button>
        </div>
      </div>:<>
        {!visible&&!error&&<small>{t.loadingChat}</small>}
        {!visible&&error&&<button className="secondary" onClick={()=>{setError('');refresh(v=>v+1)}}>{t.reloadChat}</button>}
        {visible?.length===0&&<small>{t.noChats}</small>}
        {visible?.map(row=>{
          const session=byChat.get(row.chatId)
          const info=session&&details(session)
          const title=row.title||t.newChat
          const when=t.createdAt+' '+date(row.created)
          const tooltip=[row.symbol+' · '+intervalName(row.interval),when,t.updatedAt+' '+date(row.updated),
            title,row.summary,info?.full].filter(Boolean).join('\n')
          function ask(mode:Choice['mode']){
            setError('')
            choose({row,mode,sessionId:session?.id})
          }
          return <article key={row.chatId} className={'historyItem'+(row.chatId===current?' selected':'')} title={tooltip}>
            <button className="historyOpen" disabled={busy} onClick={()=>open(row)}>
              <span className="row"><strong>{row.symbol}</strong>{intervalName(row.interval)}
                {row.chatId===current&&<i className="dot"/>}
                <small>{when}</small></span>
              <b>{title}</b>
              {row.status==='pending'?<small>{t.analyzing}</small>:row.summary&&row.summary!==title&&<p>{row.summary}</p>}
            </button>
            <div className="row historyControls">
              {session?<button className={['review','cancelling'].includes(session.status)?'negative':'positive'}
                disabled={busy} onClick={()=>open(row,true)}>
                {info?.brief} · {info?.time}
              </button>:<small>{row.closed?t.archived:t.idle}</small>}
              <span className="spacer"/>
              {session&&<button disabled={busy} className="negative" title={t.halt} aria-label={t.halt}
                onClick={()=>ask('stop')}><OctagonPause size={17}/></button>}
              {row.closed?<button disabled={busy} title={t.reopenChat} aria-label={t.reopenChat}
                onClick={()=>open(row)}><RotateCcw size={16}/></button>:
                <button disabled={busy||row.status==='pending'} title={t.archiveChat} aria-label={t.archiveChat}
                  onClick={()=>ask('archive')}><Archive size={16}/></button>}
              <button disabled={busy||row.status==='pending'} className="negative" title={t.deleteChat}
                aria-label={t.deleteChat} onClick={()=>ask('delete')}><Trash2 size={16}/></button>
            </div>
          </article>
        })}
      </>}
    </div>
  </dialog>
}
