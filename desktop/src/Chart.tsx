import {useEffect, useMemo, useRef, useState, type PointerEvent, type RefObject} from 'react'
import {CandlestickSeries, ColorType, createChart, type IChartApi, type ISeriesApi, type Logical, type UTCTimestamp} from 'lightweight-charts'
import {Crosshair, Minus, TrendingUp, Square, ListFilter, Undo2, Trash2, Maximize, LoaderCircle, RefreshCw, SlidersHorizontal, Eye, ArrowRight} from 'lucide-react'
import {useLocale} from './locale'
import {call, fibLevels, message, type Candle, type Drawing, type Plan, type Report} from './api'
import {StudyDialog} from './StudyDialog'
import {calculateStudies, loadStudies, storageKey, supportsOI, type Studies} from './studies'
import {createStudySeries, type ChartStudies} from './studySeries'
import {observeLayout, StudyLabels, useOpenInterest, type PaneLayout} from './StudyLabels'
import {candleCount,periodLabel} from './candleContext'

type Tool = Drawing['kind']|'pointer'
type Point = {p:number,t:number}
export type ChartWindow = {from:number,to:number|null}
type Props = {
  symbol:string, report:Report, candles:Candle[], tick:string, interval:string, contextMinutes:number, drawings:Drawing[],
  initialWindow?:ChartWindow, setInterval:(v:string,view?:ChartWindow)=>void, prepend:(before:number,rows:Candle[])=>void,
  commit:(next:Drawing[])=>void, proposed:Drawing[], capture:RefObject<(()=>Promise<string>)|null>,
  undo:()=>void, canUndo:boolean, drawingEnabled:boolean, plan:Plan|null, error:string, retry:()=>void
}
const tools = {pointer:Crosshair,level:Minus,trend:TrendingUp,zone:Square,fib:ListFilter}
const colors = ['#b2c4cd','#ff8192','#f8bf60','#8fd6ad','#42daba','#69bdf7','#b2c4cd']

export function Chart({symbol,report,candles,tick,interval,contextMinutes,setInterval,initialWindow,prepend,drawings,commit,proposed,capture,undo,canUndo,drawingEnabled,plan,error,retry}:Props){
  const {t,fmt,names,steps,locale,localize}=useLocale()
  const host=useRef<HTMLDivElement>(null), svg=useRef<SVGSVGElement>(null)
  const api=useRef<IChartApi|null>(null)
  const prices=useRef<ISeriesApi<'Candlestick'>|null>(null)
  const charts=useRef<ChartStudies|null>(null)
  const [layout,setLayout]=useState<PaneLayout>({width:0,height:0,tops:[]})
  const [config,configure]=useState(loadStudies)
  const [menu,openMenu]=useState(false)
  const values=useMemo(()=>calculateStudies(candles,config),[candles,config])
  const oiAvailable=supportsOI(interval)
  const interest=useOpenInterest(symbol,interval,config.enabled.oi&&oiAvailable)
  const count=Object.entries(config.enabled).filter(([id,on])=>on&&(id!=='oi'||oiAvailable)).length
  const first=useRef<number>(0)
  const oldest=candles[0]?.[0]
  const [loadingOlder,setLoadingOlder]=useState(false)
  const [historyError,setHistoryError]=useState('')
  const [tool,setTool]=useState<Tool>('pointer')
  const [anchor,setAnchor]=useState<Point|null>(null)
  const [cursor,setCursor]=useState<Point|null>(null)
  const [selected,select]=useState(-1)
  const [drag,setDrag]=useState<{index:number,end:1|2,shape:Drawing}|null>(null)
  const [hover,setHover]=useState<number>()
  const [,paint]=useState(0)
  const seconds=interval==='D'?86400:Number(interval)*60
  const digits=tick.replace(/0+$/,'').split('.')[1]?.length||0
  const contextStart=useMemo(()=>{
    const latest=candles.at(-1)?.[0]
    if(latest===undefined)return
    const cutoff=latest-(candleCount(contextMinutes,interval)-1)*seconds
    return candles.find(row=>row[0]>=cutoff)?.[0]
  },[candles,interval,seconds,contextMinutes])

  function contextBand(){
    const scale=api.current?.timeScale()
    const latest=candles.at(-1)?.[0]
    if(!scale||!layout.width||contextStart===undefined||latest===undefined)return null
    const start=scale.timeToCoordinate(contextStart as UTCTimestamp)
    const end=scale.timeToCoordinate(latest as UTCTimestamp)
    if(start===null||end===null)return null
    // Cover the complete slots of both endpoint candles, including a one-bar window.
    const half=scale.options().barSpacing/2
    const left=start-half,right=end+half
    const offscreen=left>=layout.width
    const period=periodLabel(contextMinutes,t)
    const iconX=layout.width-(offscreen?43:25)
    return <g pointerEvents="none" role="img" aria-label={t.contextPeriod+' · '+period}>
      <rect x={left} y={1} width={right-left} height={7} rx={2} fill="#489fff" fillOpacity={.38}/>
      <path d={`M${left} 9V2H${right}V9`} fill="none" stroke="#75bbff" strokeOpacity={.9} strokeWidth={1.5}/>
      <Eye x={iconX} y={11} size={16} color="#89c5ff"/>
      {offscreen&&<ArrowRight x={iconX+19} y={12} size={14} color="#89c5ff"/>}
      {layout.width>=620&&<text x={iconX-6} y={23} textAnchor="end" fill="#9bceff"
        stroke="#0d131b" strokeWidth={3} paintOrder="stroke">Copilot · {period}</text>}
    </g>
  }

  function applyStudies(next:Studies){
    configure(next)
    openMenu(false)
    try{
      localStorage.setItem(storageKey,JSON.stringify(next))
    }catch{report(t.studiesNotSaved)}
  }

  function changeInterval(next:string){
    const range=api.current?.timeScale().getVisibleRange()
    const latest=candles.at(-1)?.[0]
    if(!range||!latest)return setInterval(next)
    setInterval(next,{from:Number(range.from),to:Number(range.to)===latest?null:Number(range.to)+seconds})
  }

  function reset(){
    api.current?.priceScale('right').applyOptions({autoScale:true})
    const end=candles.length
    if(end) api.current?.timeScale().setVisibleLogicalRange({from:Math.max(0,end-105),to:end+7})
    paint(n=>n+1)
  }
  useEffect(()=>{
    const chart=createChart(host.current!,{
      autoSize:true,layout:{background:{type:ColorType.Solid,color:'#0d131b'},textColor:'#8c9aaa',
        fontFamily:'Segoe UI, Ubuntu, sans-serif',fontSize:11,attributionLogo:true,
        panes:{enableResize:true,separatorColor:'#2b394b',separatorHoverColor:'#51dcb654'}},
      grid:{horzLines:{color:'#1a2330'},vertLines:{color:'#17212c'}},
      timeScale:{borderColor:'#212b37',timeVisible:true,rightOffset:6},
      rightPriceScale:{borderColor:'#212b37'},
      crosshair:{vertLine:{color:'#526174'},horzLine:{color:'#526174'}},
    })
    api.current=chart
    prices.current=chart.addSeries(CandlestickSeries,{
      upColor:'#39cfa8',downColor:'#f3697a',wickUpColor:'#39cfa8',wickDownColor:'#f3697a',
      borderVisible:false,priceFormat:{type:'price',precision:digits,minMove:Number(tick)}
    })
    charts.current=createStudySeries(chart,digits,Number(tick))
    const stopObserving=observeLayout(chart,host.current!,setLayout)
    const refresh=()=>paint(n=>n+1)
    chart.timeScale().subscribeVisibleLogicalRangeChange(refresh)
    chart.timeScale().subscribeSizeChange(refresh)
    chart.subscribeCrosshairMove(p=>setHover(p.time?Number(p.time):undefined))
    capture.current=async()=>{
      const canvas=chart.takeScreenshot()
      const layer=svg.current!.cloneNode(true) as SVGSVGElement
      layer.setAttribute('width',String(svg.current!.clientWidth))
      layer.setAttribute('height',String(svg.current!.clientHeight))
      const img=new Image()
      img.src='data:image/svg+xml;charset=utf-8,'+encodeURIComponent(new XMLSerializer().serializeToString(layer))
      await img.decode()
      canvas.getContext('2d')!.drawImage(img,0,0,canvas.width,canvas.height)
      return canvas.toDataURL('image/png')
    }
    return ()=>{stopObserving();capture.current=null;api.current=null;prices.current=null;charts.current=null;chart.remove()}
  },[])
  useEffect(()=>{
    api.current?.applyOptions({localization:{locale}})
  },[locale])
  useEffect(()=>{
    charts.current?.show(config.enabled,oiAvailable)
  },[config,oiAvailable])
  useEffect(()=>{
    if(!candles.length)return
    const initial=!first.current
    first.current=candles[0][0]
    // Refresh all rows since Bybit may revise the last few candles together.
    prices.current!.setData(candles.map(([t,o,h,l,c])=>({
      time:t as UTCTimestamp,open:+o,high:+h,low:+l,close:+c
    })))
    if(initial){
      if(initialWindow){
        const last=candles.length-1,latest=candles[last][0]
        const from=last+Math.floor((initialWindow.from-latest)/seconds)
        const to=initialWindow.to===null?last+8:last+Math.ceil((initialWindow.to-latest)/seconds)-1
        api.current!.timeScale().setVisibleLogicalRange({from:Math.min(from,to-12),to})
      }else reset()
    }
    paint(n=>n+1)
  },[candles])
  useEffect(()=>{
    if(!oldest||historyError)return
    const scale=api.current!.timeScale()
    // Each cursor is requested once. Prepending moves logical indices while
    // Lightweight Charts keeps the viewport anchored to the same timestamps.
    let requested=false,cancelled=false
    async function loadOlder(){
      const range=scale.getVisibleLogicalRange()
      if(requested||!range||range.from>120)return
      requested=true
      setLoadingOlder(true)
      try{
        const page=await call<Candle[]>('candleHistory',{symbol,interval,before:oldest})
        if(cancelled)return
        const rows=page.filter(row=>row[0]<oldest)
        if(rows.length)prepend(oldest,rows)
      }catch(e){
        if(!cancelled)setHistoryError(message(e))
      }finally{
        if(!cancelled)setLoadingOlder(false)
      }
    }
    scale.subscribeVisibleLogicalRangeChange(loadOlder)
    // An unusually wide window may need more than one page without a new gesture.
    const frame=requestAnimationFrame(loadOlder)
    return ()=>{
      cancelled=true
      cancelAnimationFrame(frame)
      scale.unsubscribeVisibleLogicalRangeChange(loadOlder)
    }
  },[symbol,interval,oldest,historyError,prepend])
  useEffect(()=>{
    charts.current?.render(candles,values,config.enabled)
    paint(n=>n+1)
  },[candles,values,config])
  useEffect(()=>{
    charts.current?.interest(candles,interest.samples)
  },[candles,interest.samples])

  function choose(mode:Tool){
    setTool(mode);setAnchor(null);setCursor(null);select(-1);setDrag(null)
  }
  function remove(){
    if(drawingEnabled&&selected>=0)commit(drawings.filter((_,i)=>i!==selected))
    choose('pointer')
  }
  useEffect(()=>{
    const key=(e:KeyboardEvent)=>{
      if(menu)return
      if(e.key==='Escape')choose('pointer')
      if(e.key==='Delete'&&e.target===document.body)remove()
    }
    window.addEventListener('keydown',key)
    return ()=>window.removeEventListener('keydown',key)
  })
  function point(e:PointerEvent):Point|null{
    const box=svg.current!.getBoundingClientRect()
    const x=e.clientX-box.left, y=e.clientY-box.top
    if(x<0||y<0||x>=layout.width||y>=layout.height)return null
    const logical=api.current?.timeScale().coordinateToLogical(x)
    const raw=prices.current?.coordinateToPrice(y)
    if(logical==null||raw==null||raw<=0)return null
    const p=Number((Math.round(raw/Number(tick))*Number(tick)).toFixed(digits))
    const index=Math.round(logical)
    const last=candles.length-1
    if(last<0)return null
    const t=candles[index]?.[0]??(index<0
      ? candles[0][0]+index*seconds
      : candles[last][0]+(index-last)*seconds)
    return {t,p}
  }
  function shape(a:Point,b:Point):Drawing{
    return {kind:tool==='pointer'?'level':tool,t1:a.t,t2:b.t,p1:a.p,p2:b.p}
  }
  function down(e:PointerEvent<SVGSVGElement>){
    if(!drawingEnabled||tool==='pointer'||!first.current)return
    const b=point(e)
    if(!b)return
    if(tool==='level'||anchor){
      commit([...drawings,shape(anchor||b,b)])
      choose('pointer');select(drawings.length)
    }else setAnchor(b)
  }
  function move(e:PointerEvent<SVGSVGElement>){
    const b=point(e)
    if(!b)return
    if(anchor)setCursor(b)
    if(drag){
      const shape={...drag.shape}
      if(drag.end===1||shape.kind==='level'){shape.t1=b.t;shape.p1=b.p}
      if(drag.end===2||shape.kind==='level'){shape.t2=b.t;shape.p2=b.p}
      setDrag({...drag,shape})
    }
  }
  function coordinateAt(timestamp:number){
    const scale=api.current?.timeScale()
    if(!scale||!candles.length)return null
    let low=0, high=candles.length
    while(low<high){
      const midpoint=(low+high)>>>1
      if(candles[midpoint][0]<timestamp)low=midpoint+1
      else high=midpoint
    }
    const last=candles.length-1
    let logical:number
    if(low===0)logical=(timestamp-candles[0][0])/seconds
    else if(low>last)logical=last+(timestamp-candles[last][0])/seconds
    else {
      const earlier=candles[low-1][0], later=candles[low][0]
      logical=low-1+(timestamp-earlier)/(later-earlier)
    }
    // Lightweight Charts accepts only integer logical indices. Interpolate the
    // positions of their bar centers to keep anchors from a finer timeframe.
    const base=Math.floor(logical)
    const x0=scale.logicalToCoordinate(base as Logical)
    const x1=scale.logicalToCoordinate((base+1) as Logical)
    return x0===null||x1===null?null:x0+(logical-base)*(x1-x0)
  }

  function render(d:Drawing,i:number,ghost=false){
    const x=coordinateAt
    const y=(p:number)=>prices.current?.priceToCoordinate(p)
    const x1=x(d.t1),x2=x(d.t2),y1=y(d.p1),y2=y(d.p2)
    if(x1==null||x2==null||y1==null||y2==null)return null
    const left=Math.min(x1,x2), right=Math.max(x1,x2), col=ghost?'#b59aff':'#57cefa'
    const interactive=drawingEnabled&&!ghost&&tool==='pointer'
    const handles=(end:1|2)=>(e:PointerEvent)=>{
      if(!interactive)return
      e.stopPropagation()
      svg.current!.setPointerCapture(e.pointerId)
      select(i);setDrag({index:i,end,shape:d})
    }
    return <g key={(ghost?'g':'d')+i} fill={col} stroke={col} strokeWidth={selected===i?1.8:1.2}
        strokeDasharray={ghost?'5 4':undefined} style={{pointerEvents:interactive?'visiblePainted':'none',cursor:'pointer'}}
        onPointerDown={e=>{if(interactive){e.stopPropagation();select(i)}}}>
      {d.kind==='level'&&<>
        <line x1={0} y1={y1} x2="100%" y2={y1}/>
        <line x1={0} y1={y1} x2="100%" y2={y1} stroke="transparent" strokeWidth={12} onPointerDown={handles(1)}/>
        <text x="12" y={y1-5} stroke="none">{fmt(d.p1,digits)}</text>
      </>}
      {d.kind==='zone'&&<rect x={left} y={Math.min(y1,y2)} width={right-left} height={Math.abs(y1-y2)} fillOpacity=".095"/>}
      {(d.kind==='trend'||d.kind==='fib')&&<line x1={x1} x2={x2} y1={y1} y2={y2} strokeDasharray={d.kind==='fib'?'4 5':undefined}/>}
      {d.kind==='fib'&&fibLevels.map((v,j)=>{
        const price=d.p2+(d.p1-d.p2)*v
        const fy=y(price)??0, prev=y(d.p2+(d.p1-d.p2)*(fibLevels[j-1]??v))??0
        const hue=ghost?col:colors[j]
        return <g key={v} stroke={hue} fill={hue}>
          <rect x={left} y={Math.min(fy,prev)} height={Math.abs(fy-prev)} width={right-left} fillOpacity=".065" stroke="none"/>
          <line x1={left} x2={right} y1={fy} y2={fy}/>
          <text x={Math.max(left+5,4)} y={fy-5} stroke="none">{v} · {fmt(price,digits)}</text>
        </g>
      })}
      {!ghost&&([1,2] as const).map(n=><circle key={n} cx={n===1?x1:x2} cy={n===1?y1:y2}
        fill="#101620" strokeWidth={2} style={{cursor:'grab'}} r={selected===i?6:4} onPointerDown={handles(n)}/>)}
    </g>
  }

  const hovered=hover===undefined?-1:candles.findIndex(r=>r[0]===hover)
  const index=hovered<0?candles.length-1:hovered
  const bar=candles[index]
  const guides=plan?[...plan.orders.map((o,i)=>({price:o.price,label:t.entry+' '+(i+1),color:'#f9c665'})),
    {price:plan.stop,label:'SL',color:'#ff7184'},...(plan.target?[{price:plan.target,label:'TP',color:'#44dcbb'}]:[])]:[]
  return <section className="plot">
    <div className="steps row">
      {steps.map(([k,label])=><button key={k} className={k===interval?'chosen':''} onClick={()=>changeInterval(k)}>{label}</button>)}
      <span className="spacer"/>
      <button className="studyButton" aria-haspopup="dialog" aria-expanded={menu}
        onClick={()=>{choose('pointer');openMenu(true)}}>
        <SlidersHorizontal size={15}/>{t.indicators}{count>0&&<span className="count">{count}</span>}
      </button>
      <button title={t.resetZoom} onClick={reset}><Maximize size={16}/></button>
    </div>
    {menu&&<StudyDialog initial={config} interval={interval} onApply={applyStudies} onClose={()=>openMenu(false)}/>}
    <div className="chartbody">
      <div className="tools">
        {(Object.keys(tools) as Tool[]).map(k=>{
          const Icon=tools[k]
          return <button key={k} className={k===tool?'chosen':''} title={k==='pointer'?t.cursor:names[k]} disabled={!drawingEnabled&&k!=='pointer'} onClick={()=>choose(k)}><Icon size={19}/></button>
        })}
        <i/>
        <button title={t.undo} disabled={!canUndo} onClick={()=>{choose('pointer');undo()}}><Undo2 size={17}/></button>
        <button title={t.deleteSelected} disabled={!drawingEnabled||!drawings[selected]} onClick={remove}><Trash2 size={17}/></button>
      </div>
      <div className="viewport" onPointerMove={e=>{if(e.buttons===1&&tool==='pointer')paint(n=>n+1)}} onPointerUp={()=>paint(n=>n+1)}>
        <div ref={host} className="canvas"/>
        {bar&&<div className="ohlc">{[t.open,t.high,t.low,t.closePrice,'V'].map((l,i)=>
          <span key={l}>{l} <b className={+bar[4]>=+bar[1]?'positive':'negative'}>{fmt(bar[i+1],i===4?1:digits)}</b></span>)}</div>}
        <svg ref={svg} className="overlay" pointerEvents="none"
          onPointerDown={down} onPointerMove={move} onPointerUp={()=>{
            if(drag&&drawingEnabled){commit(drawings.map((d,i)=>i===drag.index?drag.shape:d));setDrag(null)}
          }} onPointerCancel={()=>setDrag(null)}>
          <svg width={layout.width} height={layout.height} overflow="hidden">
            {contextBand()}
            {drawingEnabled&&tool!=='pointer'&&<rect width="100%" height="100%" fill="transparent" pointerEvents="all"/>}
            {drawings.map((d,i)=>render(drag?.index===i?drag.shape:d,i))}
            {proposed.map((d,i)=>render(d,i,true))}
            {anchor&&cursor&&render(shape(anchor,cursor),-1,true)}
            {guides.map(g=>{
              const y=prices.current?.priceToCoordinate(+g.price)
              return y==null?null:<g key={g.label} pointerEvents="none">
                <line x1="0" x2="100%" y1={y} y2={y} stroke={g.color} strokeDasharray="4 4"/>
                <text x="74%" y={y-5} fill={g.color}>{g.label} · {g.price}</text>
              </g>
            })}
          </svg>
          <StudyLabels layout={layout} config={config} data={values} candles={candles} index={index}
            digits={digits} interest={interest} unit={symbol.replace(/USDT$/,'')} hovering={hovered>=0}/>
        </svg>
        {tool!=='pointer'&&<div className="mode">{names[tool]} · {tool==='level'?t.choosePrice:anchor?t.secondPoint:t.firstPoint} · Esc</div>}
        {!bar&&!error&&<div className="empty row"><LoaderCircle className="spin"/> {t.loading}</div>}
        {!error&&tool==='pointer'&&loadingOlder&&<div className="mode row" role="status" style={{pointerEvents:'none'}}>
          <LoaderCircle size={14} className="spin"/>{t.olderCandles}
        </div>}
        {!error&&tool==='pointer'&&historyError&&<button className="mode negative" title={localize(historyError)}
          onClick={()=>setHistoryError('')}><RefreshCw size={14}/>{t.retryCandles}</button>}
        {error&&<button className="mode negative" onClick={retry}><RefreshCw size={14}/>{error}</button>}
      </div>
    </div>
  </section>
}
