import {t} from './i18n';
import {useEffect,useRef,useState} from 'react';
import {ArrowUp,Eraser,Link2,MessagesSquare,Square} from 'lucide-react';
import {useOptionalAppStore} from './app/store-context';
import {Markdown} from './Markdown';
import type {Invoke} from './ui';

/** The conversation a side question reads: a room or desk, its current topic, and who answers by default. */
export interface SideChatSource {roomId:string;label:string;memberId?:string;
  /** The topic on screen; a desk topic also names its own session. 任务管理 uses these to keep to this conversation. */
  threadId?:string;sessionId?:string}
type Turn={role:'user'|'assistant';text:string;memberName?:string;error?:boolean};

/** The tool sidebar's 侧边对话 tab: ask one member about the open conversation without adding to it. */
export function SideChat({invoke,source,visible}:{invoke?:Invoke;source?:SideChatSource;visible:boolean}){
  const members=useOptionalAppStore(state=>state.snapshot.members)??[];
  const [memberId,setMemberId]=useState(''),[turns,setTurns]=useState<Turn[]>([]),[draft,setDraft]=useState(''),[pending,setPending]=useState<string>();
  const list=useRef<HTMLOListElement>(null),input=useRef<HTMLTextAreaElement>(null);
  const member=members.find(item=>item.id===memberId)??members.find(item=>item.id===source?.memberId)??members[0];
  useEffect(()=>{if(source?.memberId&&!turns.length)setMemberId(source.memberId);},[source?.memberId]);// eslint-disable-line react-hooks/exhaustive-deps
  useEffect(()=>{if(visible)input.current?.focus();},[visible]);
  useEffect(()=>{const node=list.current;if(node)node.scrollTo({top:node.scrollHeight,behavior:'smooth'});},[turns.length,pending]);
  async function send(){
    const question=draft.trim();if(!question||pending||!invoke||!member)return;
    const requestId=crypto.randomUUID(),history=turns.filter(turn=>!turn.error).map(({role,text})=>({role,text}));
    setTurns(old=>[...old,{role:'user',text:question}]);setDraft('');setPending(requestId);
    try{
      const answer=await invoke<{text:string;memberName:string}>('aside.ask',{requestId,memberId:member.id,question,history,roomId:source?.roomId},undefined,{background:true});
      setTurns(old=>[...old,{role:'assistant',text:answer.text||t("（没有回答）"),memberName:answer.memberName}]);
    }catch(error){setTurns(old=>[...old,{role:'assistant',text:(error as Error).message,memberName:member.name,error:true}]);}
    finally{setPending(undefined);}
  }
  const stop=()=>{if(pending)void invoke?.('aside.stop',{requestId:pending},undefined,{background:true}).catch(()=>{});};
  return <div className="side-chat">
    <header className="side-chat-heading">
      <label className="side-chat-member"><span>{t("回答者")}</span>
        <select value={member?.id??''} disabled={!!pending||!members.length} onChange={event=>setMemberId(event.target.value)}>{members.map(item=><option key={item.id} value={item.id}>{item.name}</option>)}</select>
      </label>
      <button type="button" className="preview-icon-button" aria-label={t("清空侧边对话")} title={t("清空")} disabled={!turns.length||!!pending} onClick={()=>setTurns([])}><Eraser size={14}/></button>
    </header>
    <p className={'side-chat-source'+(source?'':' none')} title={source?.label}><Link2 size={12} aria-hidden="true"/>{source?t("已继承当前会话上下文：{0}", source.label):t("当前页面没有会话，回答不带上下文")}</p>
    {turns.length||pending?<ol className="side-chat-log" ref={list} aria-live="polite">
      {turns.map((turn,index)=><li key={index} className={'side-chat-turn '+turn.role+(turn.error?' error':'')}>
        {turn.role==='assistant'&&<small>{turn.memberName}</small>}
        {turn.role==='assistant'&&!turn.error?<div className="side-chat-answer"><Markdown text={turn.text}/></div>:<p>{turn.text}</p>}
      </li>)}
      {pending&&<li className="side-chat-turn assistant waiting"><small>{member?.name}</small><p className="side-chat-dots" aria-label={t("正在回答")}><span/><span/><span/></p></li>}
    </ol>:<div className="tool-empty"><MessagesSquare size={30} aria-hidden="true"/><strong>{t("问一个旁支问题")}</strong><p>{t("回答者会读到当前话题的记录，但侧边对话不会写进主对话，也不会打断正在进行的任务。")}</p></div>}
    <form className="side-chat-composer" onSubmit={event=>{event.preventDefault();void send();}}>
      <textarea ref={input} value={draft} rows={2} placeholder={member?t("问 {0}… Enter 发送，Shift + Enter 换行", member.name):t("还没有成员")} disabled={!member} onChange={event=>setDraft(event.target.value)} onKeyDown={event=>{if(event.key==='Enter'&&!event.shiftKey&&!event.nativeEvent.isComposing){event.preventDefault();void send();}}}/>
      {pending?<button type="button" className="side-chat-send" aria-label={t("停止回答")} onClick={stop}><Square size={13}/></button>
        :<button type="submit" className="side-chat-send" aria-label={t("发送")} disabled={!draft.trim()||!member||!invoke}><ArrowUp size={15}/></button>}
    </form>
  </div>;
}
