import type {Candle} from './api'

export const defaults = {
  enabled: {
    volume:true, rsi:false, macd:false, oi:false,
    ema1:false, ema2:false, sma:false, bands:false
  },
  periods: {
    volume:20, rsi:14, fast:12, slow:26, signal:9, ema1:20, ema2:50, sma:200, bands:20
  }
}
export type Studies = typeof defaults
export type Study = keyof Studies['enabled']
export type Period = keyof Studies['periods']
export const storageKey = 'ai-trader.chart-indicators.v1'
export const palette = {
  volume:'#54d7bb', volAverage:'#ffca77', rsi:'#c4a3ff', macd:'#61b8ff', signal:'#ffb462',
  oi:'#6ad5e4', ema1:'#ffd168', ema2:'#70acff', sma:'#ff95bd', bands:'#99adcd',
}
export const supportsOI = (interval:string) => ['5','15','30','60','240','D'].includes(interval)

export function validPeriods(p:Studies['periods']){
  return Object.values(p).every(n=>Number.isInteger(n)&&n>=2&&n<=250)&&p.fast<p.slow
}

export function loadStudies():Studies{
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey) || 'null')
    if(!saved)return defaults
    const enabled = {...defaults.enabled}, periods = {...defaults.periods}
    for(const key of Object.keys(enabled) as Study[]){
      if(typeof saved.enabled?.[key] === 'boolean')enabled[key]=saved.enabled[key]
    }
    for(const key of Object.keys(periods) as Period[]){
      if(saved.periods?.[key]!==undefined)periods[key]=saved.periods[key]
    }
    return validPeriods(periods)?{enabled,periods}:defaults
  } catch {
    return defaults
  }
}

// All series are aligned to the candle index. Null denotes an incomplete window.
type Values = (number|null)[]
function sma(values:number[], period:number):Values{
  let sum = 0
  return values.map((value,i)=>{
    sum += value
    if(i>=period)sum -= values[i-period]
    return i+1<period ? null : sum/period
  })
}

// Initialize from a full SMA, including for the MACD signal and Wilder smoothing.
function smooth(values:Values, period:number, alpha=2/(period+1)):Values{
  let count=0, sum=0, average=0
  return values.map(value=>{
    if(value===null)return null
    if(count<period){
      sum+=value
      if(++count<period)return null
      average=sum/period
    }else{
      average+=alpha*(value-average)
    }
    return average
  })
}

function relativeStrength(close:number[],period:number):Values{
  const gains = smooth(close.map((v,i)=>i?Math.max(0,v-close[i-1]):null),period,1/period)
  const losses = smooth(close.map((v,i)=>i?Math.max(0,close[i-1]-v):null),period,1/period)
  return gains.map((gain,i)=>{
    const loss=losses[i]
    if(gain===null||loss===null)return null
    return gain+loss===0 ? 50 : 100*gain/(gain+loss)
  })
}

function difference(a:Values,b:Values):Values{
  return a.map((v,i)=>{
    const other=b[i]
    return v===null||other===null?null:v-other
  })
}

function bollinger(close:number[],period:number){
  const middle=sma(close,period)
  const spread=middle.map((mean,i)=>{
    if(mean===null)return null
    let variance=0
    for(let j=i-period+1;j<=i;j++)variance+=(close[j]-mean)**2
    return 2*Math.sqrt(variance/period)
  })
  return {middle, upper:middle.map((m,i)=>m===null?null:m+spread[i]!), lower:difference(middle,spread)}
}

export function calculateStudies(candles:Candle[],{enabled,periods:p}:Studies){
  const close=candles.map(row=>Number(row[4]))
  const volume=candles.map(row=>Number(row[5]))
  const macd=enabled.macd?difference(smooth(close,p.fast),smooth(close,p.slow)):[]
  const signal=smooth(macd,p.signal)
  const bands=enabled.bands?bollinger(close,p.bands):{middle:[],upper:[],lower:[]}
  return {
    volAverage:enabled.volume?sma(volume,p.volume):[],
    rsi:enabled.rsi?relativeStrength(close,p.rsi):[],
    macd, signal, histogram:difference(macd,signal),
    ema1:enabled.ema1?smooth(close,p.ema1):[],
    ema2:enabled.ema2?smooth(close,p.ema2):[],
    sma:enabled.sma?sma(close,p.sma):[],
    ...bands
  }
}

export type StudyValues = ReturnType<typeof calculateStudies>
