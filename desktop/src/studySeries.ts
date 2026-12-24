import {HistogramSeries, LineSeries, LineStyle, type IChartApi, type UTCTimestamp} from 'lightweight-charts'
import {palette, type Studies, type StudyValues} from './studies'
import type {Candle} from './api'

export function createStudySeries(chart:IChartApi, digits:number, tick:number){
  const main=chart.panes()[0]
  main.setStretchFactor(4)
  const price = {type:'price' as const, precision:digits, minMove:tick}
  const decimal = {type:'price' as const, precision:2, minMove:.01}
  const volume = {type:'volume' as const, precision:2}
  const diffPrecision = Math.min(12,digits+2)
  const diff = {type:'price' as const, precision:diffPrecision, minMove:10**(-diffPrecision)}
  const common = {priceLineVisible:false, lastValueVisible:false}
  const line = (color:string, pane=0, priceFormat:typeof price|typeof volume=price) =>
    chart.addSeries(LineSeries,{...common,color,lineWidth:1,priceFormat,
      crosshairMarkerRadius:3,lastValueVisible:false},pane)
  const averages={
    ema1:line(palette.ema1), ema2:line(palette.ema2), sma:line(palette.sma),
    upper:line(palette.bands), middle:line(palette.bands), lower:line(palette.bands)
  }
  averages.middle.applyOptions({lineStyle:LineStyle.Dashed})
  const panels = {
    volume:chart.addPane(true), rsi:chart.addPane(true),
    macd:chart.addPane(true), oi:chart.addPane(true)
  }
  const bars=chart.addSeries(HistogramSeries,{...common,priceFormat:volume},1)
  const volAverage=line(palette.volAverage,1,volume)
  const rsi=line(palette.rsi,2,decimal)
  rsi.applyOptions({lineWidth:2,autoscaleInfoProvider:()=>({priceRange:{minValue:0,maxValue:100}})})
  for(const price of [30,70]){
    rsi.createPriceLine({price,color:'#8878b9',lineWidth:1,lineStyle:LineStyle.Dashed,
      axisLabelVisible:true,axisLabelColor:'#302944',axisLabelTextColor:'#d8caff'})
  }
  const histogram=chart.addSeries(HistogramSeries,{...common,priceFormat:diff},3)
  const macd=line(palette.macd,3,diff)
  const signal=line(palette.signal,3,diff)
  const oi=line(palette.oi,4,volume)
  oi.applyOptions({lineWidth:2})
  for(const [key,pane] of Object.entries(panels)){
    pane.setStretchFactor(key==='volume'?.95:1.12)
    pane.priceScale('right').applyOptions({scaleMargins:{top:key==='rsi'?.13:.24,bottom:key==='volume'?.02:.09}})
  }

  function show(enabled:Studies['enabled'],oiAvailable:boolean){
    panels.volume.setVisible(enabled.volume)
    panels.rsi.setVisible(enabled.rsi)
    panels.macd.setVisible(enabled.macd)
    panels.oi.setVisible(enabled.oi && oiAvailable)
    const hasOverlays=enabled.ema1||enabled.ema2||enabled.sma||enabled.bands
    main.priceScale('right').applyOptions({scaleMargins:{top:hasOverlays?.23:.15,bottom:.1}})
  }

  function render(candles:Candle[], values:StudyValues, enabled:Studies['enabled']){
    const time=(i:number)=>candles[i][0] as UTCTimestamp
    const points=(key:keyof StudyValues)=>values[key].flatMap((value,i)=>
      value===null?[]:[{time:time(i),value}])
    for(const key of Object.keys(averages) as (keyof typeof averages)[]){
      averages[key].setData(points(key))
    }
    bars.setData(enabled.volume?candles.map(([,open,,,close,qty],i)=>({
      time:time(i),value:Number(qty),color:+close>=+open?'#228873':'#b54f61'
    })):[])
    volAverage.setData(points('volAverage'))
    rsi.setData(points('rsi'))
    histogram.setData(points('histogram').map(point=>({
      ...point,color:point.value>=0?'#29a289':'#d36276'
    })))
    macd.setData(points('macd'))
    signal.setData(points('signal'))
  }

  function interest(candles:Candle[], samples:Map<number,number>){
    // Use matching exchange timestamps only. Extra points would shift drawing anchors.
    oi.setData(candles.flatMap(([timestamp])=>{
      const value=samples.get(timestamp)
      return value===undefined?[]:[{time:timestamp as UTCTimestamp,value}]
    }))
  }
  return {panels, show, render, interest}
}

export type ChartStudies=ReturnType<typeof createStudySeries>
