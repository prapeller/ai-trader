import {blank, type Form} from './Planner'
import type {ChatTurn, Workspace} from './api'

type Origin = Pick<ChatTurn,'id'|'interval'|'text'> & {summary:string}
export type SessionDraft = {form:Form, origin:Origin|null}

export function workspaceKey(workspace:Workspace) {
  return workspace.env+'/'+workspace.symbol
}

export function readDraft(workspace:Workspace):SessionDraft{
  const fallback={form:blank,origin:null}
  if(!workspace.symbol)return fallback
  try{
    const value=JSON.parse(localStorage.getItem('ai-trader.session-draft/'+workspaceKey(workspace))||'null')
    if(!value||!value.form)return fallback
    const form={...blank}
    for(const key of Object.keys(form) as (keyof Form)[]){
      if(typeof value.form[key]==='string')form[key]=value.form[key]
    }
    const source=value.origin
    const origin=source&&['id','interval','text','summary'].every(key=>typeof source[key]==='string')?source:null
    return {form,origin}
  }catch{return fallback}
}

export function writeDraft(workspace:Workspace,draft:SessionDraft) {
  if(!workspace.symbol)return
  try{localStorage.setItem('ai-trader.session-draft/'+workspaceKey(workspace),JSON.stringify(draft))}
  catch{ /* Keep the editable draft in the running application's state. */ }
}
