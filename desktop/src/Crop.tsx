import {useLocale} from './locale'
import {useRef,useState, type PointerEvent} from 'react'

type Point = {x:number,y:number}
export function Crop({src,done}:{src:string,done:(image:string)=>void}){
  const {t}=useLocale()
  const image=useRef<HTMLImageElement>(null)
  const [a,start]=useState<Point>(),[b,end]=useState<Point>()
  const point=(e:PointerEvent)=>{
    const rect=image.current!.getBoundingClientRect()
    const clamp=(n:number)=>Math.max(0,Math.min(1,n))
    return {x:clamp((e.clientX-rect.left)/rect.width),y:clamp((e.clientY-rect.top)/rect.height)}
  }
  const x=a&&b?Math.min(a.x,b.x):0, y=a&&b?Math.min(a.y,b.y):0
  const w=a&&b?Math.abs(a.x-b.x):1, h=a&&b?Math.abs(a.y-b.y):1
  const save=()=>{
    const img=image.current!, canvas=document.createElement('canvas')
    const width=img.naturalWidth*w,height=img.naturalHeight*h
    if(width<10||height<10)return
    const scale=Math.min(1,2000/width,1400/height)
    canvas.width=width*scale;canvas.height=height*scale
    canvas.getContext('2d')!.drawImage(img,x*img.naturalWidth,y*img.naturalHeight,width,height,0,0,canvas.width,canvas.height)
    done(canvas.toDataURL('image/jpeg',.94))
  }
  return <div className="shade"><div className="modal crop stack">
    <h2>{t.crop}</h2>
    <p>{t.cropHint}</p>
    <div className="cropper" onPointerDown={e=>{e.currentTarget.setPointerCapture(e.pointerId);start(point(e));end(point(e))}}
      onPointerMove={e=>{if(e.buttons===1&&a)end(point(e))}}>
      <img src={src} ref={image} alt={t.sourceImage} draggable={false}/>
      <div style={{left:x*100+'%',top:y*100+'%',width:w*100+'%',height:h*100+'%'}}/>
    </div>
    <div className="row"><button onClick={()=>done('')}>{t.cancel}</button><button onClick={()=>{start(undefined);end(undefined)}}>{t.fullImage}</button>
      <span className="spacer"/><button className="primary" disabled={!w||!h} onClick={save}>{t.attach}</button></div>
  </div></div>
}
