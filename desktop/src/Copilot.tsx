
import {useEffect,useRef,useState, type RefObject} from 'react'
import {Camera, ImagePlus, Sparkles, ArrowUpRight, Check, X, Layers3, LoaderCircle, ScanLine, SlidersHorizontal, Pin, RotateCcw, Eye, EyeOff, History, Plus} from 'lucide-react'
import {useLocale} from './locale'
import {type ChatTurn, type Drawing, type Report, type Workspace} from './api'
import {DecisionCard,usePilotLabels} from './Pilot'
import {useConversation} from './conversation'
import {candleCount,periodLabel} from './candleContext'
import {workspaceKey} from './sessionDraft'
import {Crop} from './Crop'
import {Dictation} from './Dictation'

type Props=Workspace & {
  pilot?:import('./api').Run,clarify:(text:string)=>Promise<void>,
  interval:string,contextMinutes:number,drawings:Drawing[],commit:(v:Drawing[])=>void,drawingsReady:boolean,
  capture:RefObject<(()=>Promise<string>)|null>,model:string,modelName?:string,
  effort?:string|null,openHistory:()=>void,newChat:()=>void,opening:boolean,
  nativeChat:boolean,signed:boolean,settings:()=>void,previewDrawings:(rows:Drawing[])=>void,canPlan:boolean,
  resolve:(turn:ChatTurn,index:number,accepted:boolean)=>Promise<ChatTurn['handled']>,
  plan:(turn:ChatTurn)=>void,report:Report
}

function storedText(key:string){
  try{return localStorage.getItem(key)?.slice(0,8000)||''}
  catch{return ''}
}

export function Copilot({symbol,env,chatId,interval,contextMinutes,drawings,commit,drawingsReady,capture,model,modelName,
  effort,openHistory,newChat,opening,pilot,clarify,
  nativeChat,signed,settings,previewDrawings,canPlan,resolve,plan,report}:Props){
  const {t,language,fmt,names,locale,intervalName,localize}=useLocale()
  const draftKey='ai-trader.chat-draft/'+workspaceKey({env,symbol,chatId})
  const modelLabel=modelName?modelName+' ['+(effort||t.defaultEffort)+']':signed?t.pickModel:t.modelSignIn
  const [text,setText]=useState(()=>storedText(draftKey))
  const [image,setImage]=useState<{data:string,interval:string}|null>(null)
  const [crop,setCrop]=useState<{data:string,interval:string}|null>(null)
  const [dictating,setDictating]=useState(false)
  const [overlay,setOverlay]=useState<string|null>(null)
  const [resolving,setResolving]=useState(false)
  const file=useRef<HTMLInputElement>(null)
  const scroll=useRef<HTMLDivElement>(null)
  const follow=useRef(true)
  const mounted=useRef(false)
  const w=usePilotLabels()
  const conversation=useConversation({symbol,env,chatId},report,pilot?.history.at(-1)?.id)
  const {turns,pending,sending,loading,historyError}=conversation
  const [applying,setApplying]=useState(false)
  const busy=pending||sending||applying
  async function sendClarification(){
    if(!text.trim()||busy||dictating||image||text.trim().length>4000)return
    setApplying(true)
    try{
      await clarify(text.trim())
      if(mounted.current)setText('')
    }catch(error){report(error)}
    finally{if(mounted.current)setApplying(false)}
  }
  const activeReply=turns.find(turn=>turn.id===overlay)
  const dates=new Intl.DateTimeFormat(locale,{day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'})

  useEffect(()=>{
    mounted.current=true
    return ()=>{mounted.current=false}
  },[])

  useEffect(()=>{
    if(!symbol)return
    try {
      if(text)localStorage.setItem(draftKey,text)
      else localStorage.removeItem(draftKey)
    } catch { /* The draft remains available in the open workspace. */ }
  },[draftKey,symbol,text])

  useEffect(()=>{
    const visible=activeReply?.answer?.drawings.filter((_,index)=>!activeReply.handled[index])||[]
    previewDrawings(visible)
  },[activeReply])

  useEffect(()=>{
    if(follow.current&&scroll.current)scroll.current.scrollTop=scroll.current.scrollHeight
  },[turns,busy])

  async function older(){
    const node=scroll.current
    if(!node)return
    follow.current=false
    const before=node.scrollHeight
    const top=node.scrollTop
    await conversation.fetchOlder()
    requestAnimationFrame(()=>{if(scroll.current===node)node.scrollTop=top+node.scrollHeight-before})
  }

  function upload(f?:File){
    if(!f)return
    if(!['image/png','image/jpeg'].includes(f.type)||f.size>16*1024*1024){
      report('Нужен PNG или JPEG до 16 МБ.')
      return
    }
    const reader=new FileReader()
    reader.onload=()=>{if(mounted.current)setCrop({data:String(reader.result),interval})}
    reader.readAsDataURL(f)
  }

  async function snapshot(){
    try{
      if(!capture.current)return
      const data=await capture.current()
      if(mounted.current)setCrop({data,interval})
    }catch{report('Снимок недоступен. Прикрепите файл.')}
  }

  async function ask(){
    if(!model){settings();return}
    const prompt=text.trim()
    if(!prompt||busy||dictating||loading||!drawingsReady)return
    follow.current=true
    const answer=await conversation.send({text:prompt,interval,contextMinutes,model,language,
      image:image?.data||'',imageInterval:image?.interval||null})
    if(!mounted.current||!answer)return
    if(answer.status==='completed'){
      setText(previous=>previous.trim()===prompt?'':previous)
      setImage(previous=>previous===image?null:previous)
      setOverlay(answer.id)
    }
  }

  async function resolveChoice(turn:ChatTurn,index:number,accepted:boolean){
    if(resolving||!drawingsReady)return
    setResolving(true)
    try{
      const decisions=await resolve(turn,index,accepted)
      if(mounted.current)conversation.handled(turn,decisions)
    }catch(error){if(mounted.current)report(error)}
    finally{if(mounted.current)setResolving(false)}
  }

  return <div className="assistant">
    <div className="titleRow chatHeader">
      <h3><Sparkles className="lavender" size={17}/>Copilot</h3>
      <small className="chatModelLabel" title={modelLabel}>{modelLabel}</small>
      <button title={t.chats} aria-label={t.chats} onClick={openHistory} disabled={opening||dictating}><History size={17}/></button>
      <button title={t.newChat} aria-label={t.newChat} onClick={newChat} disabled={opening||dictating}><Plus size={18}/></button>
    </div>
    <div className="scroller stack chatHistory" ref={scroll} onScroll={event=>{
      const {scrollHeight,scrollTop,clientHeight}=event.currentTarget
      follow.current=scrollHeight-scrollTop-clientHeight<70
    }}>
      {historyError&&<div className="warning" role="alert">
        <span>{localize(historyError)}</span>
        <button onClick={conversation.loadLatest}>{t.reloadChat}</button>
      </div>}
      {loading&&symbol&&<div className="row"><LoaderCircle className="spin" size={16}/>{t.loadingChat}</div>}
      {conversation.older&&<button className="secondary" disabled={conversation.working} onClick={older}>{t.earlierTurns}</button>}
      {!turns.length&&!loading&&!historyError&&<>
        <div className="intro">
          <div className="orb"><ScanLine size={24}/></div>
          <h2>{t.intro}</h2>
          <p>{t.introText}</p>
        </div>
        <div className="prompts">
          {[t.support,t.fibonacci,t.scenarios].map(prompt=>
            <button key={prompt} onClick={()=>setText(prompt)}>{prompt}<ArrowUpRight size={15}/></button>)}
        </div>
      </>}
      {turns.map(turn=>{
        if(turn.answer?.decision)return <article className="pilotCard" key={turn.id}>
          <div className="row lavender"><Sparkles size={15}/> AI Autopilot · {dates.format(turn.created*1000)}</div>
          <DecisionCard item={turn.answer.decision}/>
        </article>
        const remaining=turn.answer?.drawings.map((d,index)=>({d,index})).filter(({index})=>!turn.handled[index])||[]
        return <article className="chatTurn" key={turn.id}>
          <div className="chatQuestion">
            <div className="row">
              <strong>{t.trader}</strong>
              <small>{intervalName(turn.interval)} · {dates.format(turn.created*1000)}</small>
              <span className="spacer"/>
              <button type="button" className={turn.pinned?'chosen':''}
                title={turn.pinned?t.unpinInstruction:t.pinInstruction}
                aria-label={turn.pinned?t.unpinInstruction:t.pinInstruction} aria-pressed={turn.pinned}
                disabled={turn.sequence===Number.MAX_SAFE_INTEGER} onClick={()=>conversation.pin(turn)}>
                <Pin size={14}/>
              </button>
            </div>
            <div className="chatText">{turn.text}</div>
            {turn.hasImage&&<small className="row"><ImagePlus size={13}/>{t.chartAttached}</small>}
          </div>
          {turn.answer&&<div className="chatReply">
            <div className="row"><Sparkles size={15} className="lavender"/><strong>Copilot</strong>
              <small>{intervalName(turn.interval)}</small></div>
            <div className="answer">{turn.answer.summary}</div>
            {!!remaining.length&&<details className="drawingSuggestions">
              <summary>{t.chartSuggestions} · {remaining.length}</summary>
              <button className="subtle" type="button" onClick={()=>setOverlay(overlay===turn.id?null:turn.id)}>
                {overlay===turn.id?<EyeOff size={15}/>:<Eye size={15}/>}
                {overlay===turn.id?t.hideDrawingPreview:t.showDrawingPreview}
              </button>
              {remaining.map(({d,index})=><div className="row item" key={index}>
                <span>{names[d.kind]}<small>{fmt(d.p1)} {d.kind==='level'?'':' → '+fmt(d.p2)}</small></span>
                <span className="spacer"/>
                <button title={t.addDrawing} aria-label={t.addDrawing} className="positive" disabled={resolving||!drawingsReady}
                  onClick={()=>resolveChoice(turn,index,true)}><Check size={16}/></button>
                <button title={t.reject} aria-label={t.reject} disabled={resolving||!drawingsReady}
                  onClick={()=>resolveChoice(turn,index,false)}><X size={15}/></button>
              </div>)}
            </details>}
            {!!turn.answer.prices.length&&<small>{t.entries} · {turn.answer.prices.map(price=>fmt(price)).join(' / ')}</small>}
            <button className="secondary wide" disabled={!canPlan} onClick={()=>plan(turn)}>
              <SlidersHorizontal size={15}/>{t.useDraft}
            </button>
          </div>}
          {turn.status==='pending'&&<div className="row lavender"><LoaderCircle className="spin" size={17}/>{t.analyzing}</div>}
          {(turn.status==='failed'||turn.status==='interrupted')&&<div className="row chatFailed">
            <small>{turn.status==='failed'?t.chatFailed:t.chatInterrupted}</small>
            <button title={t.restorePrompt} aria-label={t.restorePrompt} onClick={()=>setText(turn.text)}><RotateCcw size={15}/></button>
          </div>}
        </article>
      })}
      {!!drawings.length&&<details className="drawingSuggestions myDrawings">
        <summary><Layers3 size={15}/> {t.myDrawings} · {drawings.length}</summary>
        {drawings.map((d,i)=><div key={i} className="row item">{names[d.kind]}<span className="spacer"/>
          {fmt(d.p1)} {d.kind==='level'?'':' → '+fmt(d.p2)}
          <button title={t.remove} aria-label={t.remove} onClick={()=>commit(drawings.filter((_,k)=>k!==i))}><X size={14}/></button>
        </div>)}
      </details>}
    </div>
    <div className="compose">
      {nativeChat&&dictating&&<p>{t.voiceConsent}</p>}
      <div className="context"><i className="dot"/>{symbol} · {intervalName(interval)}
        <span title={t.contextPeriod+' · '+t.candleCount+' ≤ '+fmt(candleCount(contextMinutes,interval),0)}>
          <Eye size={14} color="#89c5ff"/>{periodLabel(contextMinutes,t)} · {t.drawingsCount} {drawings.length}
        </span>
      </div>
      <div className="inputBox">
        {image&&<div className="row previewImage">
          <img src={image.data} alt={t.analysisImage} onClick={()=>setCrop(image)}/>
          <small>{t.imageNotice} · {intervalName(image.interval)}</small>
          <button title={t.remove} aria-label={t.remove} onClick={()=>setImage(null)}><X size={15}/></button>
        </div>}
        <textarea disabled={busy} rows={3} value={text} maxLength={8000} placeholder={t.instruction}
          onChange={event=>setText(event.target.value)}
          onPaste={event=>{if(event.clipboardData.files[0]){event.preventDefault();upload(event.clipboardData.files[0])}}}
          onKeyDown={event=>{if(event.key==='Enter'&&event.ctrlKey){event.preventDefault();void ask()}}}/>
        <div className="row">
          <input ref={file} type="file" accept="image/png,image/jpeg" hidden
            onChange={event=>{upload(event.target.files?.[0]);event.target.value=''}}/>
          <button title={t.attachImage} onClick={()=>file.current?.click()}><ImagePlus size={17}/></button>
          <button title={t.capture} onClick={snapshot}><Camera size={17}/></button>
          <Dictation nativeChat={nativeChat} blocked={busy} setBusy={setDictating} settings={settings} report={report}
            accept={words=>setText(previous=>[previous.trim(),words].filter(Boolean).join('\n').slice(0,8000))}/>
          <span className="spacer"/>
          <button className="primary" disabled={busy||dictating||loading||!drawingsReady||!text.trim()||!symbol}
            onClick={ask}>{t.analyze}<ArrowUpRight size={15}/></button>
        </div>
      </div>
      {pilot&&!!text.trim()&&<button className="secondary wide" disabled={busy||dictating||!!image||text.trim().length>4000}
        onClick={sendClarification}>{w('apply')} · {text.trim().length}/4000</button>}
      <small>{pilot?w('chatHint'):t.chatPrivacy}</small>
    </div>
    {crop&&<Crop src={crop.data} done={result=>{setCrop(null);if(result)setImage({data:result,interval:crop.interval})}}/>}
  </div>
}
