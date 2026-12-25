import {useLayoutEffect,useRef,useState,type ReactNode} from 'react'
import {useLocale} from './locale'

const storageKey='ai-trader.sidebar-width'
const minPanel=340,minChart=600,divider=10

function savedWidth(){
  try{
    const width=Number(localStorage.getItem(storageKey))
    if(Number.isFinite(width)&&width>=minPanel)return width
  }catch{ /* The default layout also works without storage. */ }
}

export function WorkspaceLayout({children:[chart,panel]}:{children:[ReactNode,ReactNode]}){
  const {t}=useLocale()
  const layout=useRef<HTMLDivElement>(null)
  const drag=useRef<{id:number,x:number,width:number}|null>(null)
  const [available,setAvailable]=useState(window.innerWidth)
  const [preferred,setPreferred]=useState(savedWidth)
  const maxPanel=Math.max(minPanel,Math.floor(available)-minChart-divider)
  const clamp=(width:number)=>Math.round(Math.max(minPanel,Math.min(width,maxPanel)))
  const width=clamp(preferred??Math.max(354,Math.min(432,available*.28)))
  const [preview,setPreview]=useState<number>()
  const current=preview===undefined?width:clamp(preview)

  useLayoutEffect(()=>{
    const observer=new ResizeObserver(([entry])=>setAvailable(entry.contentRect.width))
    observer.observe(layout.current!)
    return ()=>observer.disconnect()
  },[])

  function apply(next?:number){
    const value=next===undefined?undefined:clamp(next)
    setPreferred(value)
    try{
      if(value===undefined)localStorage.removeItem(storageKey)
      else localStorage.setItem(storageKey,String(value))
    }catch{ /* Keep the width for this session. */ }
  }

  return <div ref={layout} className="layout"
    style={{gridTemplateColumns:`minmax(0,1fr) ${divider}px ${current}px`}}>
    {chart}
    <div className="panelDivider" role="separator" aria-orientation="vertical" tabIndex={0}
      aria-controls="side-panel" aria-label={t.panelWidth} title={t.resizePanel}
      aria-valuemin={minPanel} aria-valuemax={maxPanel} aria-valuenow={current}
      onPointerDown={e=>{
        if(e.button!==0||drag.current)return
        e.currentTarget.setPointerCapture(e.pointerId)
        drag.current={id:e.pointerId,x:e.clientX,width}
      }}
      onPointerMove={e=>{
        const start=drag.current
        if(start?.id===e.pointerId)setPreview(start.width+start.x-e.clientX)
      }}
      onPointerUp={e=>{
        const start=drag.current
        if(start?.id===e.pointerId&&start.x!==e.clientX)apply(start.width+start.x-e.clientX)
      }}
      onLostPointerCapture={e=>{
        if(drag.current?.id===e.pointerId){drag.current=null;setPreview(undefined)}
      }}
      onDoubleClick={()=>apply()}
      onKeyDown={e=>{
        if(e.key==='ArrowLeft')apply(width+16)
        else if(e.key==='ArrowRight')apply(width-16)
        else if(e.key==='Home')apply(minPanel)
        else if(e.key==='End')apply(maxPanel)
        else if(e.key==='Enter')apply()
        else return
        e.preventDefault()
      }}/>
    {panel}
  </div>
}
