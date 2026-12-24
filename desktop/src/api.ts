import {invoke} from '@tauri-apps/api/core'

export async function call<T>(action:string, data:unknown = {}):Promise<T> {
  const result = await invoke<{ok:boolean,value:T,error:string,reference?:string|null}>('request',{action,data})
  if (!result.ok) throw new Error(result.error+(result.reference?' · Код ошибки '+result.reference:''))
  return result.value
}
export const message = (e:unknown) => e instanceof Error ? e.message : String(e)
export type Env = 'Demo' | 'Live'
export type Candle = [number,string,string,string,string,string]
export type Market = {
  candles:Candle[]
  ticker:{lastPrice:string, markPrice:string,bid1Price:string, ask1Price:string,price24hPcnt:string}
}
export type Drawing = {kind:'level'|'fib'|'trend'|'zone', p1:number,p2:number,t1:number,t2:number}
export type Model = {id:string,name:string,efforts?:string[],defaultEffort?:string}
export type Proposal = {
  summary:string, drawings:Drawing[], prices:number[], side:'Buy'|'Sell'|null,
  factor:number|null,risk:number|null,stop:number|null,target:number|null,minutes:number|null
}
export type Workspace = {symbol:string,env:Env}
export type ChatTurn = {
  id:string
  sequence:number
  interval:string
  text:string
  hasImage:boolean
  status:'pending'|'completed'|'interrupted'|'failed'
  created:number
  answer:Proposal|null
  handled:Record<string,'accepted'|'rejected'>
  pinned:boolean
}
export type ChatPage = {turns:ChatTurn[],older:boolean}
export type Plan = {
  id:string, env:Env, symbol:string, side:'Buy'|'Sell', stop:string, target:string|null,
  capital:string, budget:string, rate:string, average:string, loss:string, volume:string,
  validUntil:number, connected:boolean, trigger:string, account:string|null, leverage?:string,
  minutes:number, signal:string, level:string|null, emergency:string,end:string,
  orders:{link:string,price:string,qty:string,state:string,filled?:string}[]
}
export type Session = {id:string,environment:Env,symbol:string,status:string,plan:Plan,expires:number,message:string}
export type UsageWindow = {
  bucket:string, name:string, minutes:300|10080, usedPercent:number,
  resetsAt:number|null, observedAt:number
}
export type State = {active:Session|null,events:{created:number,message:string,sequence:number}[],
                     accounts:Record<Env,string|null>,signed:boolean,nativeChat:boolean,models:Model[],model:string,effort:string|null,limits:UsageWindow[]}
export const initial: State = {active:null,events:[],accounts:{Demo:null,Live:null},signed:false,nativeChat:false,models:[],model:'',effort:null,limits:[]}
export const fibLevels = [0,.236,.382,.5,.618,.786,1]
export type Report = (e:unknown)=>void
export type Account = {equity:string,available:string,mask:string}
