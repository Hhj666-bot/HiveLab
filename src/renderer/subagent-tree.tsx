import {t} from './i18n';
import {useCallback,useEffect,useLayoutEffect,useMemo,useRef,useState,type CSSProperties,type PointerEvent as ReactPointerEvent} from 'react';
import {ArrowLeft,ArrowUp,Bot,ChevronDown,ChevronUp,ListTree,LocateFixed,Maximize,Minus,Plus,ScrollText,Square,X} from 'lucide-react';
import {SUBAGENT_STATUS_LABEL,subagentActive,type SubagentRecord} from '../shared/subagents';
import {useOptionalAppStore} from './app/store-context';
import {Markdown} from './Markdown';
import {ENTRY_LABEL,SubagentStatusIcon,subagentConfig,subagentElapsed,useNow,useSubagentPanel,useSubagentPublished} from './subagent-panel';
import type {SideChatSource} from './side-chat';
import type {Invoke} from './ui';
import './subagent-tree.css';

/** One main-agent turn that sent subagents, with the subagents it sent. */
type Group={runId:string;memberName:string;at:string;preview:string;records:SubagentRecord[]};
type Filter='all'|'running'|'completed'|'other';
type Box={x:number;y:number;w:number;h:number};
const ROOT={w:248,h:122},CHILD={w:200,h:126},GAP={x:16,row:28,below:52,tree:56},PER_ROW=4;
const PAD=24,ZOOM={min:.3,max:2};

const statusClass=(record:SubagentRecord)=>subagentActive(record.status)?'running':record.status;
const matches=(record:SubagentRecord,filter:Filter)=>filter==='all'||(filter==='running'?subagentActive(record.status):filter==='completed'?record.status==='completed':!subagentActive(record.status)&&record.status!=='completed');
const summary=(record:SubagentRecord)=>subagentActive(record.status)?(record.activity??t("正在启动")):record.status==='completed'?(record.result??'').replace(/[*_`#>|]+/g,'').replace(/\s+/g,' ').trim().slice(0,140):(record.error??SUBAGENT_STATUS_LABEL[record.status]);
const clock=(iso:string)=>{const d=new Date(iso);return Number.isNaN(d.getTime())?'':d.toLocaleString(undefined,{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'});};

/** Lays the turns out top to bottom, newest first; each turn is a small top-down tree whose children wrap in rows of four. */
function layout(groups:Group[],open:(runId:string)=>boolean){
  const trees=groups.map(group=>{
    const n=group.records.length,cols=Math.min(PER_ROW,n),rows=Math.ceil(n/PER_ROW);
    const rowWidth=cols*CHILD.w+(cols-1)*GAP.x,expanded=open(group.runId);
    // The width counts the unfolded children either way, so folding never moves a main agent sideways.
    const width=Math.max(ROOT.w,rowWidth),height=ROOT.h+(expanded?GAP.below+rows*CHILD.h+(rows-1)*GAP.row:0);
    return {group,width,height,rows,expanded};
  });
  const width=Math.max(ROOT.w,...trees.map(tree=>tree.width));
  const boxes=new Map<string,Box>(),hidden=new Set<string>();let y=PAD;
  for(const tree of trees){
    const root:Box={x:PAD+(width-ROOT.w)/2,y,w:ROOT.w,h:ROOT.h};boxes.set(tree.group.runId,root);
    tree.group.records.forEach((record,index)=>{
      const row=Math.floor(index/PER_ROW),inRow=Math.min(PER_ROW,tree.group.records.length-row*PER_ROW);
      const rowWidth=inRow*CHILD.w+(inRow-1)*GAP.x,left=PAD+(width-rowWidth)/2;
      // Folded subagents rest behind their main agent, so folding and unfolding travel along the branch.
      if(!tree.expanded){boxes.set(record.id,{x:root.x+(ROOT.w-CHILD.w)/2,y:root.y+ROOT.h-CHILD.h,w:CHILD.w,h:CHILD.h});hidden.add(record.id);return;}
      boxes.set(record.id,{x:left+(index%PER_ROW)*(CHILD.w+GAP.x),y:y+ROOT.h+GAP.below+row*(CHILD.h+GAP.row),w:CHILD.w,h:CHILD.h});
    });
    y+=tree.height+GAP.tree;
  }
  return {boxes,hidden,width:width+PAD*2,height:Math.max(y-GAP.tree+PAD,ROOT.h+PAD*2)};
}

/** Scrolls the conversation to a subagent's card in the chat, or to its turn's cards, and marks it briefly.
 *  Returns false when that reply is not in the loaded conversation. */
export function locateInChat(record:{id?:string;parentRunId:string}){
  const conversation=document.querySelector('.preview-conversation');
  const target=(record.id?conversation?.querySelector<HTMLElement>(`[data-subagent-id="${CSS.escape(record.id)}"]`):null)??conversation?.querySelector<HTMLElement>(`[data-subagent-run="${CSS.escape(record.parentRunId)}"]`);
  if(!target)return false;
  target.scrollIntoView({behavior:document.documentElement.dataset.motion==='off'?'auto':'smooth',block:'center'});
  target.classList.remove('focus-flash');void target.offsetWidth;target.classList.add('focus-flash');
  window.setTimeout(()=>target.classList.remove('focus-flash'),1900);
  return true;
}

/** The open conversation's subagents, grouped by the main-agent turn that sent them, newest turn first.
 *  Only this conversation: the desk topic's own session, or the member sessions of the room's current topic. */
export function useConversationSubagents(scope?:SideChatSource){
  const {published}=useSubagentPublished();
  const live=useOptionalAppStore(state=>state.snapshot.subagents),sessions=useOptionalAppStore(state=>state.snapshot.sessions),runs=useOptionalAppStore(state=>state.snapshot.runs),members=useOptionalAppStore(state=>state.snapshot.members);
  const allowed=useMemo(()=>{
    if(!scope)return new Set<string>();
    if(scope.sessionId)return new Set([scope.sessionId]);
    return new Set((sessions??[]).filter(session=>session.roomId===scope.roomId&&(!scope.threadId||(session.roomThreadId??scope.threadId)===scope.threadId)).map(session=>session.id));
  },[scope?.roomId,scope?.threadId,scope?.sessionId,sessions]);// eslint-disable-line react-hooks/exhaustive-deps
  const groups=useMemo(()=>{
    const byId=new Map<string,SubagentRecord>();
    for(const records of published.values())for(const record of records)byId.set(record.id,record);
    for(const record of live??[])byId.set(record.id,record);
    const byRun=new Map<string,SubagentRecord[]>();
    for(const record of byId.values())if(allowed.has(record.parentSessionId))byRun.set(record.parentRunId,[...(byRun.get(record.parentRunId)??[]),record]);
    const names=new Map((members??[]).map(member=>[member.id,member.name]));
    return [...byRun.entries()].map(([runId,records]):Group=>{
      const sorted=records.sort((a,b)=>a.index-b.index),run=runs?.find(item=>item.id===runId),session=sessions?.find(item=>item.id===sorted[0].parentSessionId);
      return {runId,records:sorted,at:run?.createdAt??sorted[0].createdAt,preview:(run?.inputPreview??'').replace(/\s+/g,' ').trim(),memberName:(session?.memberId&&names.get(session.memberId))||names.get(sorted[0].provider)||session?.title||sorted[0].provider};
    }).sort((a,b)=>b.at.localeCompare(a.at));
  },[live,published,allowed,runs,sessions,members]);
  const all=useMemo(()=>groups.flatMap(group=>group.records),[groups]);
  return {groups,all};
}

/** The tool sidebar's 任务管理 tab: the open conversation's subagents as a tree that folds, pans and zooms. */
export function SubagentTasks({invoke:fallback,scope,visible}:{invoke?:Invoke;scope?:SideChatSource;visible:boolean}){
  const panel=useSubagentPanel(),{invoke:chosen}=useSubagentPublished();
  const invoke=chosen??fallback;
  const {groups,all}=useConversationSubagents(scope);
  const now=useNow(all.some(record=>subagentActive(record.status)));
  const [filter,setFilter]=useState<Filter>('all'),[listOpen,setListOpen]=useState(true),[toggled,setToggled]=useState<Record<string,boolean>>({});
  const selected=panel?.selected?all.find(record=>record.id===panel.selected!.id):undefined;
  // The newest turn, a turn still at work and the turn of the chosen subagent start unfolded.
  const open=useCallback((runId:string)=>toggled[runId]??(runId===groups[0]?.runId||groups.find(group=>group.runId===runId)?.records.some(record=>subagentActive(record.status))||selected?.parentRunId===runId),[toggled,groups,selected?.parentRunId]);
  const placed=useMemo(()=>layout(groups,open),[groups,open]);
  const counts={all:all.length,running:all.filter(record=>matches(record,'running')).length,completed:all.filter(record=>matches(record,'completed')).length,other:all.filter(record=>matches(record,'other')).length};

  // Pan and zoom: dragging and the wheel follow the pointer directly; buttons ease.
  const canvas=useRef<HTMLDivElement>(null),[view,setView]=useState({x:0,y:0,k:1}),[easing,setEasing]=useState(false),drag=useRef<{x:number;y:number;vx:number;vy:number}|undefined>(undefined),[panning,setPanning]=useState(false);
  const ease=()=>{setEasing(true);window.setTimeout(()=>setEasing(false),260);};
  const fit=useCallback((smooth=true)=>{
    const node=canvas.current;if(!node||!node.clientWidth)return;
    const k=Math.max(.5,Math.min(1,(node.clientWidth-16)/placed.width,(node.clientHeight-16)/Math.min(placed.height,ROOT.h+GAP.below+CHILD.h*2+GAP.row+PAD*2)));
    if(smooth)ease();
    setView({k,x:(node.clientWidth-placed.width*k)/2,y:8});
  },[placed.width,placed.height]);
  const zoomAt=(k:number,px:number,py:number,smooth:boolean)=>{if(smooth)ease();setView(old=>{const next=Math.max(ZOOM.min,Math.min(ZOOM.max,k));return {k:next,x:px-(px-old.x)*next/old.k,y:py-(py-old.y)*next/old.k};});};
  const zoomBy=(factor:number)=>{const node=canvas.current;if(node)zoomAt(view.k*factor,node.clientWidth/2,node.clientHeight/2,true);};
  // A new conversation, or the first look at this tab, starts fitted to the newest turn.
  const fitted=useRef('');
  useLayoutEffect(()=>{const key=(scope?.roomId??'')+'|'+(scope?.threadId??'')+'|'+(scope?.sessionId??'')+'|'+(groups.length?1:0);if(visible&&fitted.current!==key&&canvas.current?.clientWidth){fitted.current=key;setToggled({});fit(false);}},[visible,scope?.roomId,scope?.threadId,scope?.sessionId,groups.length,fit]);
  useEffect(()=>{
    const node=canvas.current;if(!node)return;
    const wheel=(event:WheelEvent)=>{
      // The wheel belongs to whatever is under the pointer: over the node card it scrolls the card.
      if((event.target as Element|null)?.closest?.('.subagent-popover'))return;
      event.preventDefault();const r=node.getBoundingClientRect();
      if(event.ctrlKey||event.metaKey)setView(old=>{const k=Math.max(ZOOM.min,Math.min(ZOOM.max,old.k*Math.exp(-event.deltaY*.0018))),px=event.clientX-r.left,py=event.clientY-r.top;return {k,x:px-(px-old.x)*k/old.k,y:py-(py-old.y)*k/old.k};});
      else setView(old=>({...old,x:old.x-(event.shiftKey?event.deltaY:event.deltaX),y:old.y-(event.shiftKey?0:event.deltaY)}));
    };
    node.addEventListener('wheel',wheel,{passive:false});return()=>node.removeEventListener('wheel',wheel);
  },[!!scope]);// The canvas only exists once there is a conversation.
  function down(event:ReactPointerEvent<HTMLDivElement>){
    if(event.button!==0||(event.target as HTMLElement).closest('button,a,[role=button],.subagent-minimap,.subagent-popover'))return;
    setPopover(undefined);
    event.currentTarget.setPointerCapture(event.pointerId);drag.current={x:event.clientX,y:event.clientY,vx:view.x,vy:view.y};setPanning(true);
  }
  const centerOn=(id:string)=>{const box=placed.boxes.get(id),node=canvas.current;if(!box||!node)return;ease();setView(old=>({...old,x:node.clientWidth/2-(box.x+box.w/2)*old.k,y:node.clientHeight/2-(box.y+box.h/2)*old.k}));};
  const choose=(record:SubagentRecord,center=false)=>{if(!invoke)return;setToggled(old=>({...old,[record.parentRunId]:true}));panel?.open(record.parentRunId,record.id,invoke);if(center)requestAnimationFrame(()=>centerOn(record.id));};
  const foldAll=(value:boolean)=>setToggled(Object.fromEntries(groups.map(group=>[group.runId,value])));
  // 定位: show where the subagent was sent in the chat beside the sidebar.
  const [notice,setNotice]=useState(''),noticeTimer=useRef(0);
  const locate=(record:{id?:string;parentRunId:string})=>{
    window.clearTimeout(noticeTimer.current);
    setNotice(locateInChat(record)?'':t("这条回复不在已加载的聊天记录里，先在聊天中往上翻再定位。"));
    noticeTimer.current=window.setTimeout(()=>setNotice(''),4000);
  };
  useEffect(()=>()=>window.clearTimeout(noticeTimer.current),[]);
  // The canvas size, for the minimap's view frame and for deciding when the tree no longer fits.
  const [size,setSize]=useState({w:0,h:0});
  useEffect(()=>{const node=canvas.current;if(!node)return;const observer=new ResizeObserver(()=>setSize({w:node.clientWidth,h:node.clientHeight}));observer.observe(node);return()=>observer.disconnect();},[!!scope]);// eslint-disable-line react-hooks/exhaustive-deps
  const miniDrag=useRef(false);
  const MINI={w:150,h:96},mini=Math.min(MINI.w/placed.width,MINI.h/placed.height);
  const showMini=!!size.w&&(all.length>=6||placed.width*view.k>size.w+1||placed.height*view.k>size.h+1);
  const jump=(event:ReactPointerEvent<HTMLDivElement>)=>{const r=event.currentTarget.getBoundingClientRect(),cx=(event.clientX-r.left)/mini,cy=(event.clientY-r.top)/mini;setView(old=>({...old,x:size.w/2-cx*old.k,y:size.h/2-cy*old.k}));};
  // Two levels. A node opens a small solid card beside it (节点详情); 查看转录 opens the transcript, which sits in
  // its own column beside the tree when the sidebar is wide, or takes the whole tab with a way back when it is narrow.
  const [popover,setPopover]=useState<string>();
  const board=useRef<HTMLDivElement>(null),[boardWidth,setBoardWidth]=useState(0);
  useEffect(()=>{const node=board.current;if(!node)return;const observer=new ResizeObserver(()=>setBoardWidth(node.clientWidth));observer.observe(node);return()=>observer.disconnect();},[!!scope]);// eslint-disable-line react-hooks/exhaustive-deps
  const split=boardWidth>=760;
  const pop=popover?all.find(record=>record.id===popover&&!placed.hidden.has(record.id)):undefined;
  useEffect(()=>{if(popover&&!pop)setPopover(undefined);},[popover,pop]);
  const [stopping,setStopping]=useState('');
  const stopSubagent=async(record:SubagentRecord)=>{if(!invoke||stopping)return;setStopping(record.id);try{await invoke('subagent.stop',{id:record.id});}catch(error){window.clearTimeout(noticeTimer.current);setNotice((error as Error).message);noticeTimer.current=window.setTimeout(()=>setNotice(''),4000);}finally{setStopping('');}};
  const popBox=pop?placed.boxes.get(pop.id):undefined,POP={w:272,h:Math.max(160,Math.min(340,size.h-16))};
  // No room beside the node: bring it to the top of the field so the card sits below it, never on top of it.
  useEffect(()=>{
    const box=popover?placed.boxes.get(popover):undefined;if(!box||!size.w)return;
    const sx=view.x+box.x*view.k,sw=box.w*view.k;
    if(sx-POP.w-12>=8||sx+sw+12+POP.w<=size.w-8)return;
    const x=size.w/2-(box.x+box.w/2)*view.k,y=12-box.y*view.k;
    if(Math.abs(x-view.x)>2||Math.abs(y-view.y)>2){ease();setView(old=>({...old,x,y}));}
  },[popover]);// eslint-disable-line react-hooks/exhaustive-deps
  // A wide sidebar gives the transcript its own column; once the column has opened or closed, the node comes back to the middle.
  const lastSelected=useRef<string|undefined>(undefined);if(selected)lastSelected.current=selected.id;
  useEffect(()=>{if(!split||!lastSelected.current)return;const id=lastSelected.current,timer=window.setTimeout(()=>centerOn(id),300);return()=>window.clearTimeout(timer);},[!!selected,split]);// eslint-disable-line react-hooks/exhaustive-deps
  let popAt={x:8,y:8};
  if(popBox){
    const sx=view.x+popBox.x*view.k,sy=view.y+popBox.y*view.k,sw=popBox.w*view.k,sh=popBox.h*view.k;
    // Beside the node when there is room (left first, like a callout), otherwise just below it.
    let x=sx-POP.w-12,y=Math.max(8,Math.min(size.h-POP.h-8,sy));
    if(x<8)x=sx+sw+12;
    if(x+POP.w>size.w-8){x=Math.max(8,Math.min(size.w-POP.w-8,sx+sw/2-POP.w/2));y=Math.max(8,Math.min(size.h-POP.h-8,sy+sh+10));}
    popAt={x,y};
  }

  if(!scope)return <div className="tool-empty"><ListTree size={30} aria-hidden="true"/><strong>{t("打开一个对话")}</strong><p>{t("任务管理只显示当前对话里主代理派出的子代理。进入工位、茶歇室、项目会议室或合作对话后会显示在这里。")}</p></div>;
  const edges=groups.flatMap(group=>{const root=placed.boxes.get(group.runId)!;return group.records.map(record=>{const box=placed.boxes.get(record.id)!,x1=root.x+root.w/2,y1=root.y+root.h,x2=box.x+box.w/2,y2=box.y,mid=(y1+y2)/2;return {id:record.id,folded:placed.hidden.has(record.id),dim:!matches(record,filter),d:`M ${x1} ${y1} C ${x1} ${mid}, ${x2} ${mid}, ${x2} ${y2}`};});});
  const transcriptOpen=!!selected;
  return <div ref={board} className={'subagent-board'+(split?' split':' stacked')+(transcriptOpen?' transcript-open':'')} onKeyDown={event=>{if(event.key!=='Escape')return;if(popover){event.preventDefault();setPopover(undefined);}else if(panel?.selected){event.preventDefault();panel.close();}}}>
    <div className="subagent-board-main" inert={transcriptOpen&&!split?true:undefined}>
    <header className="subagent-board-heading">
      <strong title={scope.label}><Bot size={14} aria-hidden="true"/>{t("任务管理")} · {scope.label}</strong>
      <span>{t("{0} 个子代理", all.length)}</span>
    </header>
    {notice&&<p className="subagent-board-notice" role="status">{notice}</p>}
    <section className={'subagent-board-list'+(listOpen?' open':'')} aria-label={t("子代理列表")}>
      <div className="subagent-board-bar">
        <button type="button" className="subagent-board-toggle" aria-expanded={listOpen} onClick={()=>setListOpen(value=>!value)}>{listOpen?<ChevronUp size={13}/>:<ChevronDown size={13}/>}{t("子代理列表")}</button>
        <div className="subagent-filters" role="radiogroup" aria-label={t("按状态筛选")}>
          {([['all',t("全部")],['running',t("运行中")],['completed',t("已完成")],['other',t("失败或停止")]] as [Filter,string][]).map(([id,label])=><button key={id} type="button" role="radio" aria-checked={filter===id} className={filter===id?'selected':undefined} onClick={()=>setFilter(id)}>{label}<span>{counts[id]}</span></button>)}
        </div>
      </div>
      <div className="subagent-board-rows" hidden={!listOpen}>
        {all.filter(record=>matches(record,filter)).map(record=><button key={record.id} type="button" className={'subagent-board-row '+statusClass(record)+(selected?.id===record.id?' selected':'')} onClick={()=>choose(record,true)} disabled={!invoke}>
          <SubagentStatusIcon status={record.status}/><span className="subagent-board-row-title">#{record.index} {record.title}</span><small>{subagentConfig(record)}</small><em>{SUBAGENT_STATUS_LABEL[record.status]}</em>
        </button>)}
        {!all.length&&<p className="subagent-board-none">{t("这个对话还没有派出子代理。")}</p>}
      </div>
    </section>
    <div ref={canvas} className={'subagent-canvas'+(panning?' panning':'')} role="application" aria-label={t("子代理树状图，拖动平移，Ctrl + 滚轮缩放")} tabIndex={0}
      onPointerDown={down} onPointerMove={event=>{const start=drag.current;if(start)setView(old=>({...old,x:start.vx+event.clientX-start.x,y:start.vy+event.clientY-start.y}));}}
      onPointerUp={()=>{drag.current=undefined;setPanning(false);}} onPointerCancel={()=>{drag.current=undefined;setPanning(false);}} onLostPointerCapture={()=>{drag.current=undefined;setPanning(false);}}
      onKeyDown={event=>{if(event.target!==event.currentTarget)return;if(event.key==='+'||event.key==='='){event.preventDefault();zoomBy(1.2);}else if(event.key==='-'){event.preventDefault();zoomBy(1/1.2);}else if(event.key==='0'){event.preventDefault();fit();}}}>
      {all.length?<div className={'subagent-tree'+(easing?' easing':'')} style={{width:placed.width,height:placed.height,transform:`translate(${view.x}px,${view.y}px) scale(${view.k})`}}>
        <svg className="subagent-edges" width={placed.width} height={placed.height} aria-hidden="true">{edges.map(edge=><path key={edge.id} className={(edge.folded?'folded':'')+(edge.dim?' dim':'')} style={{d:`path("${edge.d}")`} as CSSProperties}/>)}</svg>
        {groups.map(group=>{const box=placed.boxes.get(group.runId)!,expanded=!placed.hidden.has(group.records[0].id),running=group.records.filter(record=>subagentActive(record.status)).length;return <div key={group.runId} className={'subagent-node root'+(running?' running':'')} style={{transform:`translate(${box.x}px,${box.y}px)`,width:box.w,height:box.h}}>
          <div className="subagent-node-head"><span className="subagent-node-chip">{t("主代理")}</span><strong>{group.memberName}</strong><small>{clock(group.at)}</small>
            <button type="button" className="subagent-node-locate" aria-label={t("在聊天中定位这一轮")} title={t("在聊天中定位")} onClick={()=>locate({parentRunId:group.runId})}><LocateFixed size={13}/></button></div>
          <p className="subagent-node-text" title={group.preview}>{group.preview||t("（没有记录这一轮的请求）")}</p>
          <button type="button" className="subagent-node-fold" aria-expanded={expanded} onClick={()=>setToggled(old=>({...old,[group.runId]:!expanded}))}>
            <span>{running?t("{0} 个子代理 · {1} 个运行中", group.records.length, running):t("{0} 个子代理", group.records.length)}</span>{expanded?<ChevronUp size={13}/>:<ChevronDown size={13}/>}<span className="sr-hint">{expanded?t("收起"):t("展开")}</span>
          </button>
        </div>;})}
        {all.map(record=>{const box=placed.boxes.get(record.id)!,folded=placed.hidden.has(record.id);return <div key={record.id} className={'subagent-node child '+statusClass(record)+(selected?.id===record.id||popover===record.id?' selected':'')+(folded?' folded':'')+(matches(record,filter)?'':' dim')} style={{transform:`translate(${box.x}px,${box.y}px)${folded?' scale(.7)':''}`,width:box.w,height:box.h}} aria-hidden={folded||undefined}>
          <button type="button" className="subagent-node-locate corner" tabIndex={folded?-1:0} aria-label={t("在聊天中定位子代理 #{0}", record.index)} title={t("在聊天中定位")} onClick={()=>locate(record)}><LocateFixed size={13}/></button>
          <button type="button" className="subagent-node-open" tabIndex={folded?-1:0} aria-haspopup="dialog" aria-expanded={popover===record.id} aria-label={t("子代理 #{0}：{1}，{2}", record.index, record.title, SUBAGENT_STATUS_LABEL[record.status])} onClick={()=>setPopover(old=>old===record.id?undefined:record.id)}>
          <span className="subagent-node-head"><span className="subagent-node-chip">#{record.index}</span><span className={'subagent-node-state '+statusClass(record)}><SubagentStatusIcon status={record.status}/>{SUBAGENT_STATUS_LABEL[record.status]}</span></span>
          <strong className="subagent-node-title" title={record.title}>{record.title}</strong>
          <span className="subagent-node-text">{summary(record)}</span>
          <span className="subagent-node-meta"><span>{subagentConfig(record)}</span>{record.write&&<span>{t("可写入")}</span>}<span>{subagentElapsed(record,now)}</span></span>
          </button>
        </div>;})}
      </div>:<div className="tool-empty"><Bot size={30} aria-hidden="true"/><strong>{t("这个对话还没有子代理")}</strong><p>{t("主代理派出子代理后，会在这里按轮次画成树状图。")}</p></div>}
      {pop&&<div className="subagent-popover" role="dialog" aria-label={t("节点详情")} style={{left:popAt.x,top:popAt.y,width:POP.w,maxHeight:POP.h}}>
        <header className="subagent-popover-head"><span className="subagent-node-chip">#{pop.index}</span><strong title={pop.title}>{pop.title}</strong>
          <button type="button" className="subagent-popover-close" aria-label={t("关闭节点详情")} onClick={()=>setPopover(undefined)}><X size={14}/></button></header>
        <dl className="subagent-popover-facts">
          <dt>{t("状态")}</dt><dd className={'subagent-node-state '+statusClass(pop)}><SubagentStatusIcon status={pop.status}/>{SUBAGENT_STATUS_LABEL[pop.status]}</dd>
          {pop.executorName&&<><dt>{t("执行端")}</dt><dd>{pop.executorName}</dd></>}
          <dt>{t("模型")}</dt><dd>{pop.model??t("默认模型")}</dd>
          <dt>{t("思考程度")}</dt><dd>{pop.effort??t("默认")}</dd>
          <dt>{t("权限")}</dt><dd>{pop.write?t("可写入"):t("只读")}</dd>
          <dt>{t("用时")}</dt><dd>{subagentElapsed(pop,now)}</dd>
          {!subagentActive(pop.status)&&<><dt>{t("主代理")}</dt><dd>{pop.delivered?t("已取回结果"):t("尚未取回结果")}</dd></>}
        </dl>
        <section className="subagent-popover-text"><h4>{t("任务")}</h4><p>{pop.task}</p></section>
        <section className="subagent-popover-text"><h4>{subagentActive(pop.status)?t("最近动作"):t("结果")}</h4><p>{summary(pop)}</p></section>
        <footer className="subagent-popover-actions">
          <button type="button" className="subagent-popover-primary" disabled={!invoke} onClick={()=>{setPopover(undefined);choose(pop);}}><ScrollText size={14} aria-hidden="true"/>{t("查看转录")}</button>
          <button type="button" className="subagent-popover-icon" aria-label={t("在聊天中定位")} title={t("在聊天中定位")} onClick={()=>locate(pop)}><LocateFixed size={14}/></button>
          {subagentActive(pop.status)&&<button type="button" className="subagent-popover-icon danger" aria-label={t("停止子代理")} title={t("停止")} disabled={!!stopping||pop.status==='stopping'} onClick={()=>void stopSubagent(pop)}><Square size={12}/></button>}
        </footer>
      </div>}
      {showMini&&<div className="subagent-minimap" role="img" aria-label={t("小地图：点按或拖动跳到树状图的该处")} title={t("小地图：点按或拖动跳转")} style={{width:placed.width*mini,height:placed.height*mini}}
        onPointerDown={event=>{if(event.button!==0)return;event.stopPropagation();event.currentTarget.setPointerCapture(event.pointerId);miniDrag.current=true;jump(event);}}
        onPointerMove={event=>{if(miniDrag.current)jump(event);}} onPointerUp={()=>{miniDrag.current=false;}} onLostPointerCapture={()=>{miniDrag.current=false;}}>
        <svg width={placed.width*mini} height={placed.height*mini} aria-hidden="true">
          {groups.map(group=>{const box=placed.boxes.get(group.runId)!;return <rect key={group.runId} className="root" x={box.x*mini} y={box.y*mini} width={box.w*mini} height={box.h*mini} rx={2}/>;})}
          {all.filter(record=>!placed.hidden.has(record.id)).map(record=>{const box=placed.boxes.get(record.id)!;return <rect key={record.id} className={statusClass(record)+(selected?.id===record.id?' selected':'')} x={box.x*mini} y={box.y*mini} width={box.w*mini} height={box.h*mini} rx={2}/>;})}
          <rect className="frame" x={-view.x/view.k*mini} y={-view.y/view.k*mini} width={size.w/view.k*mini} height={size.h/view.k*mini} rx={2}/>
        </svg>
      </div>}
      {!!all.length&&<div className="subagent-canvas-controls" role="toolbar" aria-label={t("树状图视图")}>
        <button type="button" aria-label={t("全部展开")} title={t("全部展开")} onClick={()=>foldAll(true)}><ChevronDown size={14}/></button>
        <button type="button" aria-label={t("全部收起")} title={t("全部收起")} onClick={()=>foldAll(false)}><ChevronUp size={14}/></button>
        <span className="subagent-canvas-sep" aria-hidden="true"/>
        <button type="button" aria-label={t("缩小")} title={t("缩小（-）")} disabled={view.k<=ZOOM.min+.001} onClick={()=>zoomBy(1/1.2)}><Minus size={14}/></button>
        <button type="button" className="subagent-zoom-value" aria-label={t("缩放 {0}%，点按恢复 100%", Math.round(view.k*100))} onClick={()=>{const node=canvas.current;if(node)zoomAt(1,node.clientWidth/2,node.clientHeight/2,true);}}>{Math.round(view.k*100)}%</button>
        <button type="button" aria-label={t("放大")} title={t("放大（+）")} disabled={view.k>=ZOOM.max-.001} onClick={()=>zoomBy(1.2)}><Plus size={14}/></button>
        <button type="button" aria-label={t("适应窗口")} title={t("适应窗口（0）")} onClick={()=>fit()}><Maximize size={14}/></button>
      </div>}
    </div>
    </div>
    <SubagentTranscript record={selected} split={split} invoke={invoke} siblings={selected?groups.find(group=>group.runId===selected.parentRunId)?.records??[]:[]} now={now} onClose={()=>panel?.close()} onChoose={record=>choose(record,true)} onLocate={locate}/>
  </div>;
}

/** Level two: the conversation with one subagent, which you can continue. Beside the tree when wide, over the whole tab
 *  (with a way back) when narrow. It keeps the last subagent while it leaves, so it can slide out. */
function SubagentTranscript({record,split,siblings,invoke,now,onClose,onChoose,onLocate}:{record?:SubagentRecord;split:boolean;siblings:SubagentRecord[];invoke?:Invoke;now:number;onClose:()=>void;onChoose:(record:SubagentRecord)=>void;onLocate:(record:SubagentRecord)=>void}){
  const [last,setLast]=useState(record),[stopError,setStopError]=useState(''),[stopping,setStopping]=useState(false);
  const [draft,setDraft]=useState(''),[sending,setSending]=useState(false),[sendError,setSendError]=useState('');
  const log=useRef<HTMLDivElement>(null),input=useRef<HTMLTextAreaElement>(null);
  useEffect(()=>{if(record)setLast(record);},[record]);
  useEffect(()=>{setStopError('');setSendError('');},[record?.id]);
  const current=record??last;
  const active=!!current&&subagentActive(current.status);
  // New turns and live steps keep the conversation scrolled to its end, as a chat does.
  const tail=`${current?.id}|${current?.turns?.length??0}|${current?.entries.length??0}|${current?.status}`;
  useEffect(()=>{const node=log.current;if(node)node.scrollTo({top:node.scrollHeight,behavior:document.documentElement.dataset.motion==='off'?'auto':'smooth'});},[tail]);
  useEffect(()=>{if(record&&!subagentActive(record.status))input.current?.focus({preventScroll:true});},[record?.id]);// eslint-disable-line react-hooks/exhaustive-deps
  const stop=async()=>{if(!invoke||!current)return;setStopping(true);setStopError('');try{await invoke('subagent.stop',{id:current.id});}catch(error){setStopError((error as Error).message);}finally{setStopping(false);}};
  async function send(){
    const said=draft.trim();if(!said||!invoke||!current||active||sending)return;
    setSending(true);setSendError('');
    try{await invoke('subagent.reply',{id:current.id,text:said},undefined,{background:true});setDraft('');}
    catch(error){setSendError((error as Error).message);}
    finally{setSending(false);}
  }
  return <aside className={'subagent-transcript'+(record?' open':'')} aria-label={t("子代理转录")} aria-hidden={!record||undefined} inert={!record}>
    {current&&<>
      <header className="subagent-sidebar-heading">
        {!split&&<button type="button" className="subagent-back" onClick={onClose}><ArrowLeft size={14} aria-hidden="true"/>{t("返回树状图")}</button>}
        <strong><ScrollText size={14} aria-hidden="true"/>{t("子代理 #{0}：{1}", current.index, current.title)}</strong>
        <button type="button" className="preview-icon-button" aria-label={t("在聊天中定位")} title={t("在聊天中定位")} onClick={()=>onLocate(current)}><LocateFixed size={14}/></button>
        {split&&<button type="button" className="preview-icon-button" aria-label={t("关闭转录")} title={t("关闭转录")} onClick={onClose}><X size={15}/></button>}
      </header>
      {siblings.length>1&&<div className="subagent-tabs" role="tablist" aria-label={t("本轮子代理")}>{siblings.map(r=><button key={r.id} type="button" role="tab" aria-selected={r.id===current.id} className={'subagent-tab '+r.status+(r.id===current.id?' selected':'')} onClick={()=>onChoose(r)}><SubagentStatusIcon status={r.status}/>#{r.index} {r.title}</button>)}</div>}
      <div className="subagent-sidebar-title">
        <div><span className={`subagent-state ${current.status}`}><SubagentStatusIcon status={current.status}/>{SUBAGENT_STATUS_LABEL[current.status]} · {subagentConfig(current)} · {current.write?t("可写入"):t("只读")} · {subagentElapsed(current,now)}</span></div>
        {active&&<button type="button" className="subagent-stop" disabled={stopping||current.status==='stopping'} onClick={()=>void stop()}><Square size={12} aria-hidden="true"/>{t("停止")}</button>}
      </div>
      {stopError&&<p className="subagent-panel-error" role="alert">{stopError}</p>}
      {/* The whole exchange as a conversation: the main agent's task, the subagent's answer, then your follow-ups. */}
      <div className="subagent-chat" ref={log} role="log" aria-label={t("与子代理 #{0} 的对话", current.index)}>
        <article className="subagent-msg from-main"><small><Bot size={12} aria-hidden="true"/>{t("主代理交给它的任务")}</small><p>{current.task}</p></article>
        {!!current.entries.length&&<details className="subagent-process"><summary>{t("过程 · {0} 条", current.entries.length)}</summary>
          <ol className="subagent-log" aria-label={t("子代理操作记录")}>{current.entries.map((entry,index)=><li key={index} className={`subagent-entry ${entry.kind}`}><small>{ENTRY_LABEL[entry.kind]}</small><p>{entry.text}</p></li>)}</ol>
        </details>}
        <article className="subagent-msg from-sub"><small>#{current.index} {current.title}</small>
          {current.result?<div className="subagent-result"><Markdown text={current.result}/></div>
            :<p className="subagent-muted">{active&&!current.turns?.length?t("完成后在这里显示最终回答，主代理也会收到同样的内容。"):current.error??t("没有返回回答。")}</p>}
          {current.result&&current.error&&current.status!=='completed'&&!current.turns?.length&&<p className="subagent-muted">{current.error}</p>}
          {current.result&&<p className="subagent-muted">{current.delivered?t("主代理已取回这个结果。"):t("主代理尚未取回这个结果。")}</p>}
        </article>
        {(current.turns??[]).map((turn,index)=>turn.role==='user'
          ?<article key={index} className="subagent-msg from-user"><small>{t("你")}</small><p>{turn.text}</p></article>
          :<article key={index} className={'subagent-msg from-sub'+(turn.error?' error':'')}><small>#{current.index} {current.title}</small>{turn.error?<p>{turn.text}</p>:<div className="subagent-result"><Markdown text={turn.text}/></div>}</article>)}
        {active&&<p className="subagent-activity" role="status"><SubagentStatusIcon status={current.status}/>{current.activity??t("正在处理")}</p>}
      </div>
      <form className="subagent-composer" onSubmit={event=>{event.preventDefault();void send();}}>
        {sendError&&<p className="subagent-panel-error" role="alert">{sendError}</p>}
        <div className="subagent-composer-box">
          <textarea ref={input} rows={2} value={draft} disabled={!invoke} aria-label={t("继续和子代理对话")}
            placeholder={active?t("子代理正在运行，完成后可以继续对话"):t("继续和子代理 #{0} 对话… Enter 发送，Shift + Enter 换行", current.index)}
            onChange={event=>setDraft(event.target.value)} onKeyDown={event=>{if(event.key==='Enter'&&!event.shiftKey&&!event.nativeEvent.isComposing){event.preventDefault();void send();}}}/>
          {active?<button type="button" className="subagent-composer-send" aria-label={t("停止子代理")} title={t("停止")} disabled={stopping||current.status==='stopping'} onClick={()=>void stop()}><Square size={13}/></button>
            :<button type="submit" className="subagent-composer-send" aria-label={t("发送")} disabled={!draft.trim()||!invoke||sending}><ArrowUp size={15}/></button>}
        </div>
        <small className="subagent-composer-note">{t("每条消息单独运行一次，带上原任务和之前的对话；不会申请新权限，也不会写进主对话。")}</small>
      </form>
    </>}
  </aside>;
}
