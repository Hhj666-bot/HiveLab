import {t} from './i18n';
import {createContext,useCallback,useContext,useEffect,useMemo,useState,type ReactNode} from 'react';
import {CheckCircle2,CircleSlash,LoaderCircle,TriangleAlert} from 'lucide-react';
import {subagentActive,type SubagentEntry,type SubagentRecord} from '../shared/subagents';
import type {Invoke} from './ui';
import './subagents.css';

type Selection={runId:string;id:string};
type PanelState={selected?:Selection;open:(runId:string,id:string,invoke:Invoke)=>void;close:()=>void;publish:(runId:string,records:SubagentRecord[])=>void};
const Context=createContext<PanelState|undefined>(undefined);
/** Cards open the 任务管理 tab of the tool sidebar on the chosen subagent. */
export const useSubagentPanel=()=>useContext(Context);
type Inner={selected?:Selection;invoke?:Invoke;published:Map<string,SubagentRecord[]>};
const InnerContext=createContext<Inner>({published:new Map()});
/** Records the chat cards have shown, and the invoke the last card supplied. */
export const useSubagentPublished=()=>useContext(InnerContext);

export function SubagentPanelProvider({children}:{children:ReactNode}){
  const [selected,setSelected]=useState<Selection>();const [invoke,setInvoke]=useState<{fn:Invoke}>();
  const [published,setPublished]=useState(()=>new Map<string,SubagentRecord[]>());
  const open=useCallback((runId:string,id:string,next:Invoke)=>{setSelected({runId,id});setInvoke({fn:next});},[]);
  const close=useCallback(()=>setSelected(undefined),[]);
  const publish=useCallback((runId:string,records:SubagentRecord[])=>setPublished(old=>old.get(runId)===records?old:new Map(old).set(runId,records)),[]);
  const state=useMemo(()=>({selected,open,close,publish}),[selected,open,close,publish]);
  const inner=useMemo(()=>({selected,invoke:invoke?.fn,published}),[selected,invoke,published]);
  return <Context.Provider value={state}><InnerContext.Provider value={inner}>{children}</InnerContext.Provider></Context.Provider>;
}

export const ENTRY_LABEL:Record<SubagentEntry['kind'],string>={get text(){return t("回答")},get reasoning(){return t("思考")},get tool(){return t("操作")},get status(){return t("状态")},get warning(){return t("提醒")},get error(){return t("错误")}};
export function subagentElapsed(record:SubagentRecord,at:number){
  const ms=Math.max(0,(record.completedAt?Date.parse(record.completedAt):at)-Date.parse(record.createdAt)),s=Math.round(ms/1000);
  return s<60?t("{0} 秒", s):t("{0} 分 {1} 秒", Math.floor(s/60), s%60);
}
export function useNow(live:boolean){const [now,setNow]=useState(()=>Date.now());useEffect(()=>{if(!live)return;setNow(Date.now());const timer=setInterval(()=>setNow(Date.now()),1000);return()=>clearInterval(timer);},[live]);return now;}
export function SubagentStatusIcon({status}:{status:SubagentRecord['status']}){
  return subagentActive(status)?<LoaderCircle size={14} className="subagent-spin" aria-hidden="true"/>:status==='completed'?<CheckCircle2 size={14} aria-hidden="true"/>:status==='failed'?<TriangleAlert size={14} aria-hidden="true"/>:<CircleSlash size={14} aria-hidden="true"/>;
}
export const subagentConfig=(record:SubagentRecord)=>[record.executorName,record.model??t("默认模型"),record.effort].filter(Boolean).join(' · ');
