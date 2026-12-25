import {blank, type Form} from './Planner'
import type {ChatTurn, Workspace} from './api'

type Origin = Pick<ChatTurn,'id'|'interval'|'text'> & {summary:string}
export type SessionDraft = {form:Form, origin:Origin|null}

export function workspaceKey(workspace:Workspace) {
  return workspace.env+'/'+workspace.symbol+'/'+workspace.chatId
}

const draftPrefixes=['ai-trader.chat-draft/','ai-trader.session-draft/']

export function adoptLegacyDrafts(workspace:Workspace){
  for(const prefix of draftPrefixes){
    try{
      const old=prefix+workspace.env+'/'+workspace.symbol
      const value=localStorage.getItem(old)
      const key=prefix+workspaceKey(workspace)
      if(value!==null&&localStorage.getItem(key)===null){
        localStorage.setItem(key,value)
        localStorage.removeItem(old)
      }
    }catch{ /* Keep the original draft if local storage is unavailable. */ }
  }
}

export function removeDrafts(workspace:Workspace){
  for(const prefix of draftPrefixes)localStorage.removeItem(prefix+workspaceKey(workspace))
}

export function readDraft(workspace:Workspace):SessionDraft{
  const fallback={form:blank,origin:null}
  if(!workspace.chatId)return fallback
  try{
    const value=JSON.parse(localStorage.getItem('ai-trader.session-draft/'+workspaceKey(workspace))||'null')
    if(!value||!value.form)return fallback
    const form={...blank}
    for(const key of Object.keys(form) as (keyof Form)[]){
      if(typeof value.form[key]==='string')form[key]=value.form[key]
    }
    // Earlier drafts implicitly submitted immediately. Require a deliberate timing choice.
    if(!value.form.mode&&form.signal==='now')form.signal=''
    const source=value.origin
    const origin=source&&['id','interval','text','summary'].every(key=>typeof source[key]==='string')?source:null
    return {form,origin}
  }catch{return fallback}
}

export function writeDraft(workspace:Workspace,draft:SessionDraft) {
  if(!workspace.chatId)return
  try{localStorage.setItem('ai-trader.session-draft/'+workspaceKey(workspace),JSON.stringify(draft))}
  catch{ /* Keep the editable draft in the running application's state. */ }
}
