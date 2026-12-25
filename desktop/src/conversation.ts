import {useEffect, useRef, useState} from 'react'
import {call, message, type ChatPage, type ChatTurn, type Report, type Workspace} from './api'

function merge(previous:ChatTurn[], incoming:ChatTurn[]) {
  const turns = new Map(previous.map(turn=>[turn.id,turn]))
  for(const turn of incoming) {
    const current=turns.get(turn.id)
    if(current && current.status!=='pending' && turn.status==='pending')continue
    turns.set(turn.id,turn)
  }
  return [...turns.values()].sort((a,b)=>a.sequence-b.sequence)
}

export function useConversation(workspace:Workspace, report:Report, decision?:string) {
  const [turns,setTurns]=useState<ChatTurn[]>([])
  const [older,setOlder]=useState(false)
  const [loading,setLoading]=useState(true)
  const [historyError,setHistoryError]=useState('')
  const [working,setWorking]=useState(false)
  const [sending,setSending]=useState(false)
  const mounted=useRef(false)
  const busyRef=useRef(false)
  const revision=useRef(0)
  const pending=turns.some(turn=>turn.status==='pending')

  const receive=(turn:ChatTurn)=>setTurns(prev=>merge(prev,[turn]))

  async function load(before?:number) {
    if(!workspace.symbol)return null
    const generation=revision.current
    const first=await call<ChatPage>('chatHistory',{...workspace,before})
    if(mounted.current && generation===revision.current){
      setTurns(prev=>merge(prev,first.turns))
      if(before || loading)setOlder(first.older)
      setHistoryError('')
    }
    return first
  }

  async function loadLatest() {
    setLoading(true)
    try{
      const latest=await load()
      if(mounted.current&&latest)setOlder(latest.older)
      return latest
    }catch(error){
      if(mounted.current)setHistoryError(message(error))
      return null
    }finally{if(mounted.current)setLoading(false)}
  }

  useEffect(()=>{
    mounted.current=true
    void loadLatest()
    return ()=>{mounted.current=false}
  },[])

  const previousDecision=useRef(decision)
  useEffect(()=>{
    if(previousDecision.current===decision)return
    previousDecision.current=decision
    void load().catch(e=>{if(mounted.current)setHistoryError(message(e))})
  },[decision])

  useEffect(()=>{
    if(!pending || sending || !workspace.symbol)return
    let cancelled=false
    let timer:number
    async function poll() {
      try { await load() }
      catch(error){ if(!cancelled&&mounted.current)setHistoryError(message(error)) }
      finally{ if(!cancelled)timer=window.setTimeout(poll,2300) }
    }
    timer=window.setTimeout(poll,1000)
    return ()=>{cancelled=true;clearTimeout(timer)}
  },[pending,sending])

  async function fetchOlder() {
    const before=turns[0]?.sequence
    if(!older||!before||working)return
    setWorking(true)
    try{await load(before)}
    catch(error){report(error)}
    finally{if(mounted.current)setWorking(false)}
  }

  async function send(input:{interval:string,contextMinutes:number,text:string,model:string,language:string,image:string,imageInterval:string|null}) {
    if(busyRef.current||pending||!workspace.symbol)return null
    busyRef.current=true
    setSending(true)
    const id=Array.from(crypto.getRandomValues(new Uint8Array(16)),byte=>byte.toString(16).padStart(2,'0')).join('')
    const display:ChatTurn={
      id,sequence:Number.MAX_SAFE_INTEGER,interval:input.interval,text:input.text,hasImage:!!input.image,
      status:'pending',created:Math.floor(Date.now()/1000),answer:null,handled:{},pinned:false,
    }
    receive(display)
    try{
      const saved=await call<ChatTurn>('analyze',{...workspace,...input,id})
      if(mounted.current)receive(saved)
      return saved
    }catch(error){
      if(!mounted.current)return null
      report(error)
      try{
        const latest=await load()
        const saved=latest?.turns.find(turn=>turn.id===id)
        if(saved)return saved
      }catch{
        // A subsequent history refresh can recover any turn written by the service.
      }
      if(mounted.current)setTurns(before=>before.filter(turn=>turn.id!==id))
      return null
    }finally{
      busyRef.current=false
      if(mounted.current)setSending(false)
    }
  }

  async function pin(turn:ChatTurn) {
    try {
      const updated=await call<ChatTurn>('chatPin',{...workspace,id:turn.id,pinned:!turn.pinned})
      revision.current++
      if(mounted.current)receive(updated)
    } catch(error){if(mounted.current)report(error)}
  }

  function handled(turn:ChatTurn, decisions:ChatTurn['handled']) {
    revision.current++
    if(mounted.current)setTurns(prior=>prior.map(item=>item.id===turn.id?{...item,handled:decisions}:item))
  }

  return {turns,older,loading,working,sending,pending,historyError,loadLatest,fetchOlder,send,pin,handled}
}
