import {useEffect, useState, type ReactNode} from 'react'
import type {IChartApi} from 'lightweight-charts'
import {call, type Candle} from './api'
import {useLocale} from './locale'
import {palette, type Studies, type StudyValues} from './studies'

type Interest={samples:Map<number,number>, status:'idle'|'loading'|'ready'|'error'}

export function useOpenInterest(symbol:string, interval:string, enabled:boolean){
  const [data,setData]=useState<Interest>({samples:new Map(),status:'idle'})
  useEffect(()=>{
    if(!enabled||!symbol){
      setData({samples:new Map(),status:'idle'})
      return
    }
    let stopped=false, timer:number
    setData({samples:new Map(),status:'loading'})
    async function refresh(){
      try{
        const rows=await call<[number,string][]>('openInterest',{symbol,interval})
        const samples=new Map<number,number>()
        for(const [time,raw] of rows){
          const value=Number(raw)
          if(raw && Number.isFinite(value) && value>=0)samples.set(time,value)
        }
        if(!stopped)setData({samples,status:'ready'})
      }catch{
        if(!stopped)setData(prior=>({...prior,status:'error'}))
      }finally{
        if(!stopped)timer=window.setTimeout(refresh,60000)
      }
    }
    void refresh()
    return ()=>{stopped=true;clearTimeout(timer)}
  },[symbol,interval,enabled])
  return data
}

export type PaneLayout={width:number,height:number,tops:number[]}

// Native pane dividers are draggable. Follow their actual geometry, including
// the right-hand scale, rather than computing offsets from the initial ratios.
export function observeLayout(chart:IChartApi, host:HTMLElement, update:(layout:PaneLayout)=>void){
  const panes=chart.panes()
  const observer=new ResizeObserver(measure)
  const watched=new Set<HTMLElement>()
  function measure(){
    const base=host.getBoundingClientRect().top
    const tops=panes.map(pane=>{
      const element=pane.getHTMLElement()
      if(!element)return -1
      if(!watched.has(element)){
        observer.observe(element)
        watched.add(element)
      }
      return pane.visible() ? element.getBoundingClientRect().top-base : -1
    })
    update({...chart.paneSize(0),tops})
  }
  observer.observe(host)
  const frame=requestAnimationFrame(measure)
  chart.timeScale().subscribeSizeChange(measure)
  return ()=>{
    chart.timeScale().unsubscribeSizeChange(measure)
    observer.disconnect()
    cancelAnimationFrame(frame)
  }
}

type Props={
  layout:PaneLayout, data:StudyValues, config:Studies, candles:Candle[], index:number,
  digits:number, interest:Interest, unit:string, hovering:boolean
}

export function StudyLabels({layout,data,config,candles,index,digits,interest,unit,hovering}:Props){
  const {t,fmt,locale}=useLocale()
  const {enabled,periods:p}=config
  const bar=candles[index]
  const value=(key:keyof StudyValues,precision=digits)=>{
    const x=data[key][index]
    return x==null?'—':fmt(x,Math.min(14,precision))
  }
  const compact=(n:number)=>n>=10000
    ? n.toLocaleString(locale,{notation:'compact',maximumFractionDigits:2})
    : fmt(n,4)
  const metric=(color:string,text:string)=><tspan dx={9} fill={color}>{text}</tspan>
  function legend(pane:number,children:ReactNode){
    const y=layout.tops[pane]
    if(y===undefined||y<0)return null
    return <text x={4} y={y+(pane===0?39:16)} fontSize={11} fontFamily="Segoe UI, Ubuntu, Arial, sans-serif"
      stroke="#0d131b" strokeWidth={3} strokeLinejoin="round" paintOrder="stroke">{children}</text>
  }
  if(!bar)return null
  const avg=data.volAverage[index]
  const recent = !hovering && enabled.oi ? candles.findLast(c=>interest.samples.has(c[0])) : undefined
  const time=recent?.[0]??bar[0]
  const oi=interest.samples.get(time)
  const date=time!==bar[0]?new Date(time*1000).toISOString().slice(0,16).replace('T',' ')+' UTC':''
  const hint=interest.status==='error'?t.oiError:interest.status==='loading'?t.oiLoading:
    !interest.samples.size?t.oiEmpty:date
  const diffDigits=digits+2
  return <g className="chartLegend" pointerEvents="none">
    {legend(0,<>
      {enabled.ema1&&metric(palette.ema1,'EMA '+p.ema1+'  '+value('ema1'))}
      {enabled.ema2&&metric(palette.ema2,'EMA '+p.ema2+'  '+value('ema2'))}
      {enabled.sma&&metric(palette.sma,'SMA '+p.sma+'  '+value('sma'))}
      {enabled.bands&&metric(palette.bands,'BB '+p.bands+' × 2  '+value('upper')+' / '+value('lower'))}
    </>)}
    {enabled.volume&&legend(1,<>
      {metric(palette.volume,t.tradeVolume+' · '+unit+'  '+compact(+bar[5]))}
      {metric(palette.volAverage,'SMA '+p.volume+'  '+(avg==null?'—':compact(avg)))}
    </>)}
    {enabled.rsi&&legend(2,metric(palette.rsi,'RSI '+p.rsi+'  '+value('rsi',2)))}
    {enabled.macd&&legend(3,<>
      {metric('#b6c3d3','MACD '+[p.fast,p.slow,p.signal].join(' · '))}
      {metric(palette.macd,value('macd',diffDigits))}
      {metric(palette.signal,t.signalPeriod+'  '+value('signal',diffDigits))}
      {metric((data.histogram[index]??0)>=0?'#50e4be':'#ff7f8e','Δ '+value('histogram',diffDigits))}
    </>)}
    {enabled.oi&&legend(4,<>
      {metric(palette.oi,'OI · '+unit+'  '+(oi===undefined?'—':compact(oi)))}
      {hint&&metric(interest.status==='error'?'#ffbf6b':'#9badc1',hint)}
    </>)}
  </g>
}
