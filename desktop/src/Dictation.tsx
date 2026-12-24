import {useEffect,useRef,useState} from 'react'
import {Mic, Square, LoaderCircle, X} from 'lucide-react'
import {call, type Report} from './api'
import {useLocale} from './locale'

type Recording = {
  chunks:Float32Array[], samples:number, context:AudioContext, stop:()=>void
}

function encodeWav(recording:Recording){
  const sampleRate=16000
  const ratio=recording.context.sampleRate/sampleRate
  const length=Math.floor(recording.samples/ratio)
  const pcm=new Float32Array(recording.samples)
  let offset=0
  for(const chunk of recording.chunks){
    pcm.set(chunk,offset)
    offset+=chunk.length
  }

  const bytes=new Uint8Array(44+length*2)
  const view=new DataView(bytes.buffer)
  const label=(index:number,name:string)=>bytes.set(new TextEncoder().encode(name),index)
  label(0,'RIFF')
  view.setUint32(4,bytes.byteLength-8,true)
  label(8,'WAVEfmt ')
  view.setUint32(16,16,true)
  view.setUint16(20,1,true)
  view.setUint16(22,1,true)
  view.setUint32(24,sampleRate,true)
  view.setUint32(28,sampleRate*2,true)
  view.setUint16(32,2,true)
  view.setUint16(34,16,true)
  label(36,'data')
  view.setUint32(40,length*2,true)
  for(let i=0;i<length;i++){
    const start=Math.floor(i*ratio), end=Math.max(start+1,Math.floor((i+1)*ratio))
    let sum=0
    for(let n=start;n<end;n++)sum+=pcm[n]
    const sample=Math.max(-1,Math.min(1,sum/(end-start)))
    view.setInt16(44+2*i,Math.round(sample*32767),true)
  }

  return new Promise<string>((resolve,reject)=>{
    const loader=new FileReader()
    loader.onerror=()=>reject(loader.error)
    loader.onload=()=>resolve(String(loader.result).split(',',2)[1])
    loader.readAsDataURL(new Blob([bytes],{type:'audio/wav'}))
  })
}

type Props={
  nativeChat:boolean, blocked:boolean, setBusy:(v:boolean)=>void,
  accept:(text:string)=>void, settings:()=>void, report:Report
}

export function Dictation({nativeChat,blocked,setBusy,accept,settings,report}:Props){
  const {t}=useLocale()
  const [stage,setStage]=useState<'ready'|'opening'|'recording'|'sending'>('ready')
  const capture=useRef<Recording|null>(null)
  const request=useRef(0)

  function cancel(){
    request.current++
    capture.current?.stop()
    capture.current=null
    setBusy(false)
    setStage('ready')
  }

  useEffect(()=>{
    if(!nativeChat)cancel()
  },[nativeChat])

  useEffect(()=>()=>{request.current++;capture.current?.stop();capture.current=null},[])

  async function start(){
    const id=++request.current
    setStage('opening')
    setBusy(true)
    let stream:MediaStream|undefined, context:AudioContext|undefined
    try{
      stream=await navigator.mediaDevices.getUserMedia({video:false,audio:{channelCount:1}})
      if(id!==request.current){stream.getTracks().forEach(track=>track.stop());return}
      context=new AudioContext({sampleRate:16000})
      const node=context.createScriptProcessor(4096,1,1)
      const source=context.createMediaStreamSource(stream)
      const item:Recording={chunks:[],samples:0,context,stop:()=>{
        node.onaudioprocess=null
        source.disconnect()
        node.disconnect()
        stream?.getTracks().forEach(track=>track.stop())
        void context?.close().catch(()=>{})
      }}
      capture.current=item
      source.connect(node)
      node.connect(context.destination)
      node.onaudioprocess=event=>{
        if(id!==request.current)return
        const chunk=event.inputBuffer.getChannelData(0).slice()
        item.chunks.push(chunk)
        item.samples+=chunk.length
        if(item.samples>=90*item.context.sampleRate)void finish()
      }
      await context.resume()
      if(id===request.current)setStage('recording')
    }catch{
      stream?.getTracks().forEach(track=>track.stop())
      if(id===request.current){
        if(!capture.current)void context?.close().catch(()=>{})
        cancel()
        report('Нет доступа к микрофону. Проверьте разрешения системы.')
      }
    }
  }

  async function finish(){
    const item=capture.current
    if(!item)return
    const id=request.current
    item.stop()
    capture.current=null
    setStage('sending')
    try{
      if(item.samples<item.context.sampleRate/4)return
      const audio=await encodeWav(item)
      if(id!==request.current)return
      const result=await call<string>('transcribe',{audio})
      if(id===request.current)accept(result)
    }catch(error){if(id===request.current)report(error)}
    finally{if(id===request.current){setStage('ready');setBusy(false)}}
  }

  if(stage==='recording')return <>
    <button className="negative" title={t.finishDictation} aria-label={t.finishDictation} onClick={finish}>
      <Square size={15}/>{t.recording}
    </button>
    <button title={t.cancel} aria-label={t.cancel} onClick={cancel}><X size={15}/></button>
  </>
  if(stage==='opening'||stage==='sending')return <>
    <button disabled title={stage==='opening'?t.micPermission:t.transcribing}>
      <LoaderCircle size={16} className="spin"/>{stage==='opening'?t.micPermission:t.transcribing}
    </button>
    {stage==='opening'&&<button title={t.cancel} aria-label={t.cancel} onClick={cancel}><X size={15}/></button>}
  </>
  return <button title={nativeChat?t.startDictation:t.dictationLogin}
    aria-label={nativeChat?t.startDictation:t.dictationLogin} disabled={blocked}
    onClick={()=>{if(!nativeChat){settings();return}void start()}}>
    <Mic size={17}/>
  </button>
}
