import {t} from './i18n';
import {createContext,useCallback,useContext,useEffect,useMemo,useRef,useState,type ReactNode} from 'react';
import {Bot,Compass,FileText,GitBranch,Globe,Maximize2,MessagesSquare,Minimize2,PanelRightClose,Plus,Terminal as TerminalIcon,X} from 'lucide-react';
import type {BrowserSidebarState} from '../shared/web-links';
import type {WorkspaceRoot} from '../shared/workspace-files';
import {useFilePreview} from './preview-context';
import {useSubagentPanel} from './subagent-panel';
import {SubagentTasks,useConversationSubagents} from './subagent-tree';
import {subagentActive} from '../shared/subagents';
import {BrowserPane} from './browser-sidebar';
import {GitPanel} from './git-panel';
import {SideChat,type SideChatSource} from './side-chat';
import {ErrorBoundary} from './ErrorBoundary';
import type {Invoke} from './ui';
import './tool-dock.css';

/** The right tool sidebar: one panel whose tabs hold the workspace tools, opened from its 开始 page. */
export type ToolId='files'|'terminal'|'git'|'tasks'|'browser'|'aside';
type DockState={shown:boolean;tabs:ToolId[];active:ToolId|'start'};
export type ToolDockApi=DockState&{open:(tool:ToolId)=>void;start:()=>void;select:(tool:ToolId|'start')=>void;close:(tool:ToolId)=>void;hide:()=>void;toggle:()=>void};
const Context=createContext<ToolDockApi|undefined>(undefined);
export const useToolDock=()=>useContext(Context);
type BrowserStore={state:BrowserSidebarState;set:(update:BrowserSidebarState|((previous:BrowserSidebarState)=>BrowserSidebarState))=>void};
const BrowserContext=createContext<BrowserStore|undefined>(undefined);

const EMPTY_BROWSER:BrowserSidebarState={shown:false,url:'',get title(){return t("网页浏览器")},loading:false,canGoBack:false,canGoForward:false};

export function ToolDockProvider({children}:{children:ReactNode}){
  const [state,setState]=useState<DockState>({shown:false,tabs:[],active:'start'});
  const open=useCallback((tool:ToolId)=>setState(old=>({shown:true,tabs:old.tabs.includes(tool)?old.tabs:[...old.tabs,tool],active:tool})),[]);
  const start=useCallback(()=>setState(old=>({...old,shown:true,active:'start'})),[]);
  const select=useCallback((tool:ToolId|'start')=>setState(old=>tool==='start'||old.tabs.includes(tool)?{...old,active:tool}:old),[]);
  // Closing the last tab leaves the 开始 page, as a browser leaves a new tab.
  const close=useCallback((tool:ToolId)=>setState(old=>{const index=old.tabs.indexOf(tool);if(index<0)return old;const tabs=old.tabs.filter(item=>item!==tool);return {...old,tabs,active:old.active===tool?(tabs[Math.min(index,tabs.length-1)]??'start'):old.active};}),[]);
  const hide=useCallback(()=>setState(old=>old.shown?{...old,shown:false}:old),[]);
  const toggle=useCallback(()=>setState(old=>({...old,shown:!old.shown})),[]);
  const value=useMemo(()=>({...state,open,start,select,close,hide,toggle}),[state,open,start,select,close,hide,toggle]);
  // The page view lives in the main process; its state is followed here so a link can open the tab while the dock is closed.
  const [browser,setBrowser]=useState(EMPTY_BROWSER);
  useEffect(()=>{
    if(!window.hivelab)return;
    const stop=window.hivelab.onEvent(event=>{if(event.type==='browser-state')setBrowser(event.state);});
    void window.hivelab.invoke<BrowserSidebarState>('browser.state').then(next=>{if(next)setBrowser(next);}).catch(()=>{});
    return stop;
  },[]);
  const browserStore=useMemo(()=>({state:browser,set:setBrowser}),[browser]);
  return <Context.Provider value={value}><BrowserContext.Provider value={browserStore}>{children}</BrowserContext.Provider></Context.Provider>;
}

type ToolInfo={id:ToolId;icon:ReactNode;label:string;hint:string;shortcut?:string};
function tools():ToolInfo[]{return [
  {id:'files',icon:<FileText size={16}/>,label:t("文件预览"),hint:t("查看和编辑从文件树或聊天中打开的文件")},
  {id:'terminal',icon:<TerminalIcon size={16}/>,label:t("终端"),hint:t("在当前工作区运行命令"),shortcut:'Ctrl + `'},
  {id:'git',icon:<GitBranch size={16}/>,label:'Git',hint:t("当前工作区的分支、改动和最近提交")},
  {id:'tasks',icon:<Bot size={16}/>,label:t("任务管理"),hint:t("主代理派出的子代理和它们的进度")},
  {id:'browser',icon:<Globe size={16}/>,label:t("浏览器"),hint:t("在工具栏里打开网页，也可转到 Edge")},
  {id:'aside',icon:<MessagesSquare size={16}/>,label:t("侧边对话"),hint:t("就当前对话单独提问，不写进主对话")},
];}

/** The dock's content. Tool tabs stay mounted while open, so a terminal or a page keeps its state between tabs. */
export function ToolDock({files,terminal,onTerminalOpen,invoke,root,aside,maximized,onMaximize,dragging}:{
  files:ReactNode;terminal?:(visible:boolean)=>ReactNode;onTerminalOpen?:()=>void;
  invoke?:Invoke;root?:WorkspaceRoot;aside?:SideChatSource;maximized:boolean;onMaximize:()=>void;dragging:boolean;
}){
  const dock=useToolDock()!,list=tools(),info=(id:ToolId)=>list.find(item=>item.id===id)!;
  const visible=(tool:ToolId)=>dock.shown&&dock.active===tool;
  const {state:browser,set:setBrowser}=useContext(BrowserContext)!;
  // The 任务管理 tab carries how many of this conversation's subagents are still at work.
  const running=useConversationSubagents(aside).all.filter(record=>subagentActive(record.status)).length;
  const tabbar=useRef<HTMLDivElement>(null);
  useEffect(()=>{tabbar.current?.querySelector('.tool-tab.selected')?.scrollIntoView({block:'nearest',inline:'nearest'});},[dock.active,dock.tabs.length]);
  return <>
    <header className="tool-dock-header">
      <div className="tool-tabs" ref={tabbar} role="tablist" aria-label={t("已打开的工具")} onWheel={event=>{if(Math.abs(event.deltaY)>Math.abs(event.deltaX))event.currentTarget.scrollLeft+=event.deltaY;}}>
        {dock.tabs.map(id=>{const tool=info(id),selected=dock.active===id;return <div key={id} className={'tool-tab'+(selected?' selected':'')}>
          <button type="button" role="tab" id={'tool-tab-'+id} aria-selected={selected} aria-controls={'tool-pane-'+id} title={id==='browser'&&browser.shown?browser.title:id==='tasks'&&running?t("当前对话有 {0} 个子代理在运行", running):tool.hint} onClick={()=>dock.select(id)}>{tool.icon}<span>{tool.label}</span>{id==='tasks'&&running>0&&<span className="tool-tab-badge" aria-hidden="true" key={running}>{running}</span>}</button>
          <button type="button" className="tool-tab-close" aria-label={t("关闭 {0}", tool.label)} onClick={()=>dock.close(id)}><X size={12}/></button>
        </div>;})}
      </div>
      <button type="button" className={'tool-tab-start'+(dock.active==='start'?' selected':'')} aria-label={t("打开工具")} title={t("开始")} aria-pressed={dock.active==='start'} onClick={dock.start}><Plus size={15}/></button>
      <div className="tool-dock-controls">
        <button type="button" className="preview-icon-button" aria-label={maximized?t("还原工具栏宽度"):t("最大化工具栏")} title={maximized?t("还原分栏"):t("最大化")} onClick={onMaximize}>{maximized?<Minimize2 size={15}/>:<Maximize2 size={15}/>}</button>
        <button type="button" className="preview-icon-button" aria-label={t("隐藏工具栏")} title={t("收起工具栏，保留标签")} onClick={dock.hide}><PanelRightClose size={16}/></button>
      </div>
    </header>
    <div className="tool-dock-body">
      <section className="tool-pane tool-start" hidden={dock.active!=='start'} aria-label={t("开始")}>
        <h2><Compass size={18} aria-hidden="true"/>{t("开始")}</h2>
        <div className="tool-launcher">{list.map(tool=><button type="button" key={tool.id} className={'tool-launch'+(dock.tabs.includes(tool.id)?' opened':'')} title={tool.shortcut?tool.hint+' · '+tool.shortcut:tool.hint} onClick={()=>{if(tool.id==='terminal'&&!dock.tabs.includes('terminal')&&onTerminalOpen)onTerminalOpen();else dock.open(tool.id);}}>
          <span className={'tool-launch-icon tool-icon-'+tool.id} aria-hidden="true">{tool.icon}</span>
          <strong className="tool-launch-label">{tool.label}</strong>
        </button>)}</div>
      </section>
      {dock.tabs.map(id=><section key={id} id={'tool-pane-'+id} className={'tool-pane tool-pane-'+id} role="tabpanel" aria-labelledby={'tool-tab-'+id} hidden={dock.active!==id}>
        <ErrorBoundary area={info(id).label}>
          {id==='files'?files
          :id==='terminal'?terminal?.(visible('terminal'))
          :id==='git'?<GitPanel invoke={invoke} root={root} visible={visible('git')}/>
          :id==='tasks'?<SubagentTasks invoke={invoke} scope={aside} visible={visible('tasks')}/>
          :id==='browser'?<BrowserPane state={browser} visible={visible('browser')&&!dragging} onState={setBrowser}/>
          :<SideChat invoke={invoke} source={aside} visible={visible('aside')}/>}
        </ErrorBoundary>
      </section>)}
    </div>
  </>;
}

/** Keeps the older open requests (a file, a terminal, a link, a subagent card) in step with the dock's tabs.
 *  It stays mounted while the dock is closed, so any of them can open it. */
export function DockSync({terminalShown,onTerminalHide}:{terminalShown?:boolean;onTerminalHide?:()=>void}){
  const dock=useToolDock()!,panel=useFilePreview(),subagents=useSubagentPanel(),browser=useContext(BrowserContext)!.state;
  const latest=useRef(dock);latest.current=dock;
  const filesVisible=dock.shown&&dock.active==='files',terminalVisible=dock.shown&&dock.active==='terminal',tasksVisible=dock.shown&&dock.active==='tasks';
  // A file opened anywhere brings the 文件预览 tab forward; the preview counts as shown only while that tab is.
  const filesShown=useRef(panel?.shown);
  useEffect(()=>{if(panel?.shown&&!filesShown.current)dock.open('files');filesShown.current=panel?.shown;},[panel?.shown]);// eslint-disable-line react-hooks/exhaustive-deps
  useEffect(()=>{if(!filesVisible&&panel?.shown)panel.hide();},[filesVisible]);// eslint-disable-line react-hooks/exhaustive-deps
  // The terminal shortcut and the sidebar's 终端 button open the tab; pressing the shortcut again closes the dock.
  const terminalWas=useRef(terminalShown);
  useEffect(()=>{
    const was=terminalWas.current;terminalWas.current=terminalShown;
    if(terminalShown&&!was)dock.open('terminal');
    else if(!terminalShown&&was&&latest.current.shown&&latest.current.active==='terminal')dock.hide();
  },[terminalShown]);// eslint-disable-line react-hooks/exhaustive-deps
  useEffect(()=>{if(!terminalVisible&&terminalShown)onTerminalHide?.();},[terminalVisible]);// eslint-disable-line react-hooks/exhaustive-deps
  // Each "open in the sidebar" from a link brings the browser forward, even when a page is already showing.
  const opened=useRef(browser.opened??0);
  useEffect(()=>{const count=browser.opened??0;if(browser.shown&&count!==opened.current)dock.open('browser');opened.current=count;},[browser.opened,browser.shown]);// eslint-disable-line react-hooks/exhaustive-deps
  useEffect(()=>{if(!dock.tabs.includes('browser')&&browser.shown)void window.hivelab?.invoke('browser.hide').catch(()=>{});},[dock.tabs]);// eslint-disable-line react-hooks/exhaustive-deps
  // A subagent card opens 任务管理 on that subagent; leaving the tab returns cards to their resting look.
  useEffect(()=>{if(subagents?.selected)dock.open('tasks');},[subagents?.selected?.id]);// eslint-disable-line react-hooks/exhaustive-deps
  useEffect(()=>{if(!tasksVisible&&subagents?.selected)subagents.close();},[tasksVisible]);// eslint-disable-line react-hooks/exhaustive-deps
  return null;
}
