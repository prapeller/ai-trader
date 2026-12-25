import {useCallback,useEffect,useMemo,useRef,useState} from 'react'
import {createRoot} from 'react-dom/client'
import {getCurrentWindow} from '@tauri-apps/api/window'
import {Activity, BookOpen, CandlestickChart, Check, ChevronDown, ClipboardList, Clock3, PanelBottomClose, PanelBottomOpen, Radio, RefreshCw, Search, Sparkles, TriangleAlert, UserRound, X} from 'lucide-react'
import mark from '../mark.svg'
import {Chart,type ChartWindow} from './Chart'
import {WorkspaceLayout} from './WorkspaceLayout'
import {Copilot} from './Copilot'
import {ChatHistory} from './ChatHistory'
import {Planner,applyProposal} from './Planner'
import {Settings,type ProfileSection} from './Settings'
import {call,initial,message,type Candle,type Drawing,type Env,type State,type Market,type Plan,type ChatTurn,type Workspace,type ChatInfo} from './api'
import {LanguageProvider, useLocale} from './locale'
import {readContextMinutes} from './candleContext'
import {adoptLegacyDrafts,removeDrafts,readDraft,writeDraft,workspaceKey,type SessionDraft} from './sessionDraft'
import './style.css'

function App(){
  const {t,fmt,stamp,localize,statusName,intervalName}=useLocale()
  const [state,setState]=useState<State>(initial)
  const [symbol,pick]=useState(''),[interval,period]=useState('15'),[env,mode]=useState<Env>('Demo')
  const [catalog,setCatalog]=useState<Record<string,string>>({})
  const [quotes,setMarket]=useState<Market & {symbol:string,interval:string}>(),[last,setLast]=useState(0)
  const market=quotes?.symbol===symbol&&quotes.interval===interval?quotes:undefined
  const [chartWindow,setChartWindow]=useState<ChartWindow>()
  const [contextMinutes,setContextMinutes]=useState(readContextMinutes)
  const [fault,setFault]=useState(''),[offline,setOffline]=useState(''),[error,notice]=useState('')
  const [retry,refresh]=useState(0)
  const [search,query]=useState(''),[picker,showPicker]=useState(false)
  const [settings,open]=useState<ProfileSection|null>(null),[leaving,leave]=useState(false)
  const {model}=state
  const selectedModel=state.models.find(item=>item.id===model)
  const modelName=selectedModel?.name,effort=state.effort||selectedModel?.defaultEffort
  const profileButton=useRef<HTMLButtonElement>(null)
  const [drawings,draw]=useState<Drawing[]>([]),[undo,history]=useState<Drawing[][]>([])
  const [ghosts,setGhosts]=useState<Drawing[]>([])
  const [drawnSymbol,markDrawn]=useState('')
  const [resolvingSymbol,markResolving]=useState('')
  const drawQueue=useRef<Promise<unknown>>(Promise.resolve())
  const resolving=useRef('')
  const [chat,setChat]=useState<Workspace|null>(null)
  const [historyOpen,showHistory]=useState(false),[opening,setOpening]=useState(false)
  const [chatError,setChatError]=useState('')
  const chatId=chat?.symbol===symbol&&chat.env===env?chat.chatId:''
  const workspace={symbol,env,chatId}
  const scope=workspaceKey(workspace)
  const currentScope=useRef(scope)
  currentScope.current=scope
  const currentSymbol=useRef(symbol)
  currentSymbol.current=symbol
  const [drafts,setDrafts]=useState<Record<string,SessionDraft>>({})
  const persisted=useMemo(()=>readDraft({symbol,env,chatId}),[symbol,env,chatId])
  const draft=drafts[scope]||persisted
  const {form}=draft
  const currentForm=useRef(form)
  currentForm.current=form
  const [preview,show]=useState<Plan|null>(null)
  const ready=!!symbol&&drawnSymbol===symbol
  const canEditDrawings=ready&&resolvingSymbol!==symbol
  const chartDrawings=ready?drawings:[]
  const [panel,switchPanel]=useState<'ai'|'plan'>('ai')
  const [expanded,expand]=useState(true)
  const capture=useRef<(()=>Promise<string>)|null>(null)
  const connected=!!state.accounts[env]
  const active=state.sessions.find(s=>s.chat_id===chatId)??null
  const attention=state.sessions.filter(s=>s.status==='review'||s.status==='cancelling'||s.plan.run?.paused).length
  const report=(e:unknown)=>notice(message(e))
  const reload=async()=>{
    try{
      const data=await call<State>('state')
      setState(data);setOffline('')
      return data
    }catch(e){setOffline(message(e))}
  }
  function closeProfile(){
    open(null)
    requestAnimationFrame(()=>profileButton.current?.focus())
  }
  useEffect(()=>{
    let mounted=true
    void reload().then(s=>{
      if(!mounted)return
      const session=s?.sessions[0]
      if(session){
        const selected={symbol:session.symbol,env:session.environment,chatId:session.chat_id}
        adoptLegacyDrafts(selected)
        pick(selected.symbol);mode(selected.env);setChat(selected);switchPanel('plan')
      }
      if(s?.signed)call('models').then(reload).catch(report)
    })
    const timer=setInterval(reload,2500)
    const listen=getCurrentWindow().onCloseRequested(event=>{
      event.preventDefault()
      void call<State>('state').then(s=>{
        if(s.sessions.length)leave(true)
        else void getCurrentWindow().destroy()
      }).catch(()=>leave(true))
    })
    return ()=>{mounted=false;clearInterval(timer);void listen.then(fn=>fn())}
  },[])
  useEffect(()=>{
    let cancelled=false
    setFault('')
    call<Record<string,string>>('catalog').then(list=>{
      if(cancelled)return
      setCatalog(list)
      pick(current=>current||(list.BTCUSDT?'BTCUSDT':Object.keys(list).sort()[0]))
    }).catch(e=>{if(!cancelled)setFault(message(e))})
    return ()=>{cancelled=true}
  },[retry])
  useEffect(()=>{
    if(!symbol||chatId)return
    let cancelled=false
    setChatError('')
    call<string>('openChat',{symbol,env,interval}).then(id=>{
      if(cancelled)return
      const selected={symbol,env,chatId:id}
      adoptLegacyDrafts(selected)
      setChat(selected)
    }).catch(e=>{if(!cancelled)setChatError(message(e))})
    return ()=>{cancelled=true}
  },[symbol,env,chatId,retry])

  async function newChat(){
    if(opening||!symbol)return
    setOpening(true)
    try{
      const id=await call<string>('openChat',{symbol,env,interval,fresh:true})
      if(currentScope.current!==scope)return
      setChat({symbol,env,chatId:id});setGhosts([]);show(null)
    }catch(e){report(e)}
    finally{setOpening(false)}
  }

  function selectChat(row:ChatInfo,plan:boolean){
    if(row.chatId!==chatId){
      change(row.symbol,row.interval)
      setChat({symbol:row.symbol,env:row.env,chatId:row.chatId})
      setGhosts([]);show(null)
    }
    switchPanel(plan?'plan':'ai')
    showHistory(false)
  }

  function finishChat(row:ChatInfo,deleted:boolean){
    if(row.chatId===chatId){
      setChat(null);setGhosts([]);show(null);switchPanel('ai')
    }
    if(deleted){
      setDrafts(previous=>{
        const next={...previous}
        delete next[workspaceKey(row)]
        return next
      })
      try{removeDrafts(row)}catch{notice(t.draftRemovalFailed)}
    }
  }
  useEffect(()=>{
    if(!symbol)return
    let cancelled=false,timer:number,previous=0
    const fetch=async()=>{
      try{
        const history=Date.now()-previous>60000
        const update=await call<Market>('market',{symbol,interval,history})
        if(cancelled)return
        previous=Date.now()
        setMarket(old=>{
          const next={...update,symbol,interval}
          if(!old||old.symbol!==symbol||old.interval!==interval)return next
          const start=update.candles[0][0]
          // A long disconnection can leave a gap even after a full refresh.
          if(history&&start>old.candles.at(-1)![0])return next
          const rows=old.candles.filter(r=>r[0]<start)
          return {...next,candles:rows.concat(update.candles)}
        })
        setLast(Math.floor(previous/1000));setFault('')
      }catch(e){if(!cancelled)setFault(message(e))}
      finally{if(!cancelled)timer=window.setTimeout(fetch,4000)}
    }
    void fetch()
    return ()=>{cancelled=true;clearTimeout(timer)}
  },[symbol,interval,retry])
  const prepend=useCallback((before:number,rows:Candle[])=>{
    setMarket(old=>{
      if(!old||old.symbol!==symbol||old.interval!==interval||old.candles[0][0]!==before)return old
      return {...old,candles:rows.concat(old.candles)}
    })
  },[symbol,interval])
  useEffect(()=>{
    let cancelled=false
    if(symbol)drawQueue.current
      .then(()=>call<Drawing[]>('drawings',{symbol}))
      .then(rows=>{
        if(cancelled)return
        draw(rows)
        history([])
        markDrawn(symbol)
      })
      .catch(error=>{if(!cancelled)report(error)})
    return ()=>{cancelled=true}
  },[symbol,retry])

  function serializeDrawings<T,>(action:()=>Promise<T>){
    const next=drawQueue.current.then(action)
    drawQueue.current=next.catch(()=>{})
    return next
  }

  const persist=(next:Drawing[])=>{
    if(!ready||resolving.current===symbol)return
    if(next.length>800){report(t.tooManyDrawings);return}
    draw(next)
    void serializeDrawings(()=>call('save',{symbol,drawings:next})).catch(report)
    show(null)
  }

  function commit(next:Drawing[]){
    if(!ready||resolving.current===symbol)return
    history(old=>old.slice(-29).concat([drawings]))
    persist(next)
  }

  async function resolve(turn:ChatTurn,index:number,accepted:boolean){
    if(resolving.current)throw new Error(t.drawingBusy)
    resolving.current=symbol
    markResolving(symbol)
    try{
      const data=await serializeDrawings(()=>call<{drawings:Drawing[],handled:ChatTurn['handled']}>(
        'resolveDrawing',{...workspace,id:turn.id,index,accepted}))
      if(currentSymbol.current===symbol&&accepted){
        history(old=>old.slice(-29).concat([drawings]))
        draw(data.drawings)
        show(null)
      }
      return data.handled
    }finally{
      resolving.current=''
      markResolving('')
    }
  }

  function updateDraft(next:SessionDraft){
    if(scope!==currentScope.current)return
    currentForm.current=next.form
    setDrafts(previous=>({...previous,[scope]:next}))
    writeDraft(workspace,next)
  }

  function useReply(turn:ChatTurn){
    if(active||!turn.answer||scope!==currentScope.current)return
    updateDraft({
      form:applyProposal(form,turn.answer,turn.text,turn.interval),
      origin:{id:turn.id,interval:turn.interval,text:turn.text,summary:turn.answer.summary},
    })
    show(null)
    switchPanel('plan')
  }

  function change(s:string,v:string,view?:ChartWindow){
    showPicker(false);query('')
    if(s===symbol&&v===interval)return
    if(symbol!==s){markDrawn('');draw([]);history([]);setGhosts([]);show(null)}
    setChartWindow(view)
    setMarket(undefined);setLast(0);setFault('')
    pick(s);period(v)
  }
  function changeMode(v:Env){
    if(v===env||state.sessions.length)return
    mode(v);show(null);setGhosts([]);notice('')
  }
  const ticker=market?.ticker
  const growth=Number(ticker?.price24hPcnt)*100
  const pairs=Object.keys(catalog).filter(k=>k.toUpperCase().includes(search.toUpperCase())).sort()
  const plan=active?.plan||preview
  return <main className={env}>
    <header>
      <div className="brand"><img src={mark} alt=""/>AI Trader</div>
      <div className="workspace"><CandlestickChart size={17}/>{t.terminal}</div>
      <span className="spacer"/>
      {!!state.sessions.length&&<button className={'monitor'+(attention?' negative':'')} onClick={()=>showHistory(true)}>
        <Radio size={16}/>{t.tradingSessions} · {state.sessions.length}{attention>0&&' · '+t.review+' '+attention}
      </button>}
      <button ref={profileButton} className="profileButton" aria-haspopup="dialog"
        aria-expanded={settings!==null} aria-label={t.profile+' · '+env} title={t.profile}
        onClick={()=>open('bybit')}>
        <span className={'profileMode '+env}>{env}</span>
        <UserRound size={20} aria-hidden="true"/>
      </button>
    </header>
    <WorkspaceLayout>
      <section className="left">
        <div className="quote">
          <div className="marketName">
            <button disabled={opening} onClick={()=>showPicker(!picker)}>
              <div><strong>{symbol||t.contract}</strong><small>Bybit · {t.perpetual}</small></div>
              <ChevronDown size={16}/>
            </button>
            {picker&&<><div className="outside" onClick={()=>showPicker(false)}/><div className="picker stack">
              <div className="row"><Search size={16}/><input autoFocus placeholder={t.search} value={search} onChange={e=>query(e.target.value)}
                onKeyDown={e=>{if(e.key==='Escape')showPicker(false);if(e.key==='Enter'&&pairs.length)change(pairs[0],interval)}}/></div>
              <small>USDT · {t.contracts} · {pairs.length}</small>
              <div className="pairs">{pairs.map(k=><button key={k} onClick={()=>change(k,interval)}>{k}{k===symbol&&<Check size={15}/>}</button>)}</div>
            </div></>}
          </div>
          <div><strong className={growth<0?'negative':'positive'}>{ticker?fmt(ticker.lastPrice,12):'—'}</strong>
            <small className={growth<0?'negative':'positive'}>{ticker?(growth>=0?'+':'')+fmt(growth,2)+'%':'—'} · {t.dayChange}</small></div>
          <div><small>{t.markPrice}</small><b>{ticker?fmt(ticker.markPrice,12):'—'}</b></div>
          <div className="bid"><small>{t.bid}</small><b>{ticker?fmt(ticker.bid1Price,12):'—'}</b></div>
          <div className="bid"><small>{t.ask}</small><b>{ticker?fmt(ticker.ask1Price,12):'—'}</b></div>
          <span className="spacer"/>
          <button title={t.refreshMarket} onClick={()=>refresh(retry+1)}><RefreshCw size={16}/></button>
        </div>
        <Chart key={symbol+':'+interval+':'+catalog[symbol]} symbol={symbol} report={report} candles={market?.candles||[]} tick={catalog[symbol]||'0.01'}
          interval={interval} setInterval={(v,view)=>change(symbol,v,view)} initialWindow={chartWindow} prepend={prepend}
          contextMinutes={contextMinutes}
          drawings={chartDrawings} commit={commit} capture={capture} proposed={panel==='ai'?ghosts:[]}
          drawingEnabled={canEditDrawings}
          undo={()=>{if(canEditDrawings&&undo.length){persist(undo.at(-1)!);history(undo.slice(0,-1))}}}
          canUndo={canEditDrawings&&!!undo.length} plan={plan?.symbol===symbol?plan:null}
          error={localize(fault)} retry={()=>refresh(retry+1)}/>
        <div className="journal">
          <button onClick={()=>expand(!expanded)} className="journalTitle"><BookOpen size={15}/>{t.journal} <span className="count">{state.events.length}</span>
            <span className="spacer"/>{expanded?<PanelBottomClose size={16}/>:<PanelBottomOpen size={16}/>}</button>
          {expanded&&<div className="log">
            {state.events.length===0&&<div className="row"><Clock3 size={14}/>{t.emptyLog}</div>}
            {state.events.map(e=><div className="row" key={e.sequence}><time>{stamp(e.created)}</time>{e.environment} {e.symbol} · {localize(e.message)}</div>)}
          </div>}
        </div>
      </section>

      <aside id="side-panel">
        <div className="tabs">
          <button className={panel==='ai'?'current':''} onClick={()=>switchPanel('ai')}><Sparkles size={16}/>{t.assistant}</button>
          <button className={panel==='plan'?'current':''} onClick={()=>switchPanel('plan')}><ClipboardList size={16}/>{t.sessionPlan}{plan&&<i className="dot"/>}</button>
        </div>
        {!chatId?<div className="scroller stack">
          {chatError?<><p>{localize(chatError)}</p><button className="secondary" onClick={()=>refresh(retry+1)}>{t.reloadChat}</button></>:t.loadingChat}
        </div>:<>
        <div className="tab" hidden={panel!=='ai'}>
          <Copilot key={scope} {...{symbol,env,chatId,interval,commit,capture,model,modelName,effort,report,resolve,opening,newChat}}
            openHistory={()=>showHistory(true)}
            contextMinutes={contextMinutes} drawings={chartDrawings} drawingsReady={canEditDrawings} canPlan={!active}
            previewDrawings={setGhosts} nativeChat={state.nativeChat} signed={state.signed}
            settings={()=>open('chatgpt')} plan={useReply} pilot={active?.plan.run}
            clarify={async text=>{
              if(!active?.plan.run||scope!==currentScope.current)return
              await call('pilotControl',{...workspace,id:active.id,operation:'clarify',text})
              await reload()
              if(scope===currentScope.current)switchPanel('plan')
            }}/>
        </div>
        <div className="tab scroller" hidden={panel!=='plan'}>
          {!active&&draft.origin&&<details className="draftOrigin">
            <summary>{t.planOrigin} · {intervalName(draft.origin.interval)}</summary>
            <p className="chatText">{draft.origin.text}</p>
            <p className="chatText">{draft.origin.summary}</p>
            <button type="button" onClick={()=>switchPanel('ai')}>{t.backToChat}</button>
          </details>}
          <Planner key={scope} {...{symbol,env,chatId,form,preview,active,connected,report,model,interval,contextMinutes}}
            update={next=>updateDraft({...draft,form:next})} show={p=>{
              if(scope!==currentScope.current||(p&&currentForm.current!==form))return
              show(p);document.querySelector('.tab.scroller')?.scrollTo(0,0)
            }}
            backToChat={()=>switchPanel('ai')} reload={async()=>{await reload()}} settings={()=>open('bybit')}/>
        </div>
        </>}
      </aside>
    </WorkspaceLayout>
    <footer><i className={'dot '+(fault||!ticker?'dim':'')}/>{fault?t.noQuotes:ticker?'Bybit · '+stamp(last):t.connecting}
      <span className="divider"/> <Activity size={14}/> {active?localize(active.message):state.sessions.length?t.tradingSessions+' · '+state.sessions.length:env==='Live'?t.liveIdle:t.idle}
      <span className="spacer"/><span>UTC · {t.chart}</span><span className="divider"/>v0.2.1</footer>
    {historyOpen&&<ChatHistory env={env} current={chatId} sessions={state.sessions} select={selectChat}
      finished={finishChat} reload={reload} close={()=>showHistory(false)}/>}
    {settings&&<Settings key={settings} section={settings} state={state} env={env} changeMode={changeMode}
      context={{symbol,interval,candles:market?.candles||[],contextMinutes,setContextMinutes}}
      close={closeProfile} credentialsChanged={()=>show(null)} reload={async()=>{await reload()}}/>}
    {(offline||error)&&<div className="toast"><TriangleAlert size={18}/>{localize(offline||error)}
      {!offline&&<button aria-label={t.close} onClick={()=>notice('')}><X size={15}/></button>}</div>}
    {leaving&&<div className="shade"><div className="modal stack"><h2>{t.stopMonitoring}</h2>
      <p>{t.exitWarning}</p>
      <div className="row"><button className="secondary" onClick={()=>leave(false)}>{t.stay}</button><button className="danger" onClick={()=>getCurrentWindow().destroy()}>{t.quit}</button></div></div></div>}
  </main>
}

createRoot(document.getElementById('root')!).render(<LanguageProvider><App/></LanguageProvider>)
