import type {Candle} from './api'

export const contextKey='ai-trader.copilot.contextMinutes'

export function readContextMinutes(){
  try{
    const saved=Number(localStorage.getItem(contextKey))
    if(Number.isSafeInteger(saved)&&saved>0)return saved
  }catch{ /* Storage may be disabled in the webview. */ }
  return 60
}

export function candleCount(minutes:number,interval:string){
  return Math.ceil(minutes/(interval==='D'?1440:Number(interval)))
}

export function periodLabel(total:number,t:{hourShort:string,minShort:string}){
  const hours=Math.floor(total/60),minutes=total%60
  return [hours?hours+t.hourShort:'',minutes?minutes+t.minShort:''].filter(Boolean).join(' ')
}

export function estimateCandleTokens(count:number,candles:Candle[]){
  // Approximate json.dumps([unixTime, "open", "high", "low", "close", "volume"]).
  // Numeric runs usually split into groups of up to three digits.
  const sample=candles.slice(-Math.min(count,100))
  if(!sample.length)return count*35
  let tokens=0
  for(const row of sample){
    tokens+=13 // brackets, quotes and separators
    for(const value of row){
      for(const part of String(value).match(/\d+|\D+/g)??[]){
        tokens+=Math.ceil(part.length/3)
      }
    }
  }
  return Math.round(count*tokens/sample.length)
}
