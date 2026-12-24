import {t} from './i18n';
import {useEffect,useLayoutEffect,useRef,useState} from 'react';
import {ArrowLeft,ArrowRight,RotateCw,Square,ExternalLink,Globe} from 'lucide-react';
import {externalWebUrl,type BrowserSidebarState,type BrowserViewport} from '../shared/web-links';
import './browser-sidebar.css';

const OVERLAYS='.attention-bubble-panel,.modal-overlay,.context-menu,.model-popover,.select-popover,.workspace-menu[open],.answer-export-menu,.reaction-picker,.room-mentions,.workspace-glass-drawer,.member-notice-stack';

/** The tool sidebar's 浏览器 tab. The page itself is a native view the main process places over the viewport box. */
export function BrowserPane({state,visible,onState}:{state:BrowserSidebarState;visible:boolean;onState:(update:(previous:BrowserSidebarState)=>BrowserSidebarState)=>void}){
  const [address,setAddress]=useState(state.url);
  const viewport=useRef<HTMLDivElement>(null),input=useRef<HTMLInputElement>(null);
  useEffect(()=>{setAddress(state.url);},[state.url]);
  useEffect(()=>{if(visible&&!state.shown)input.current?.focus();},[visible,state.shown]);
  useLayoutEffect(()=>{
    const node=viewport.current;if(!state.shown||!node||!window.hivelab)return;
    let frame=0,last='';
    const measure=()=>{
      frame=0;const r=node.getBoundingClientRect();
      const covered=[...document.querySelectorAll<HTMLElement>(OVERLAYS)].some(overlay=>overlay.checkVisibility({visibilityProperty:true}));
      const bounds:BrowserViewport={x:r.x,y:r.y,width:r.width,height:r.height,visible:visible&&r.width>0&&r.height>0&&!covered};
      const key=JSON.stringify(bounds);if(key===last)return;last=key;
      void window.hivelab.invoke('browser.bounds',bounds).catch(error=>onState(previous=>({...previous,error:error.message})));
    };
    const schedule=()=>{if(!frame)frame=requestAnimationFrame(measure);};
    const resize=new ResizeObserver(schedule);resize.observe(node);
    const changes=new MutationObserver(schedule);changes.observe(document.body,{subtree:true,childList:true,attributes:true,attributeFilter:['class','open','hidden']});
    // The page is a native view, so it follows the sliding panel by being placed again every frame.
    window.addEventListener('resize',schedule);window.addEventListener('hivelab:panel-frame',schedule);measure();
    return()=>{cancelAnimationFrame(frame);resize.disconnect();changes.disconnect();window.removeEventListener('resize',schedule);window.removeEventListener('hivelab:panel-frame',schedule);void window.hivelab.invoke('browser.bounds',{x:0,y:0,width:0,height:0,visible:false}).catch(()=>{});};
  },[state.shown,visible]);// eslint-disable-line react-hooks/exhaustive-deps
  async function action(method:string,params?:unknown){try{await window.hivelab.invoke(method,params);}catch(error){onState(previous=>({...previous,error:(error as Error).message}));}}
  function visit(){
    const text=address.trim(),url=externalWebUrl(text.includes('://')?text:'https://'+text);
    if(text&&url)void action('browser.open',{url});else onState(previous=>({...previous,error:t("请输入有效的网页地址。")}));
  }
  return <div className="browser-pane">
    <form className="browser-navigation" onSubmit={event=>{event.preventDefault();visit();}}>
      <button type="button" className="preview-icon-button" aria-label={t("网页后退")} disabled={!state.canGoBack} onClick={()=>void action('browser.back')}><ArrowLeft size={15}/></button>
      <button type="button" className="preview-icon-button" aria-label={t("网页前进")} disabled={!state.canGoForward} onClick={()=>void action('browser.forward')}><ArrowRight size={15}/></button>
      <button type="button" className="preview-icon-button" aria-label={state.loading?t("停止加载网页"):t("刷新网页")} disabled={!state.shown} onClick={()=>void action(state.loading?'browser.stop':'browser.reload')}>{state.loading?<Square size={14}/>:<RotateCw size={15}/>}</button>
      <input ref={input} aria-label={t("网页地址")} placeholder={t("输入网址后按 Enter")} value={address} spellCheck={false} onChange={event=>setAddress(event.target.value)}/>
      <button type="button" className="preview-icon-button" aria-label={t("在 Microsoft Edge 中打开")} title={t("在 Microsoft Edge 中打开")} disabled={!state.shown} onClick={()=>void action('link.open',{url:state.url,browser:'edge'})}><ExternalLink size={15}/></button>
    </form>
    {state.error&&<p className="browser-error" role="alert">{state.error}</p>}
    {state.shown?<div className="browser-viewport" ref={viewport} aria-label={t("网页内容")}/>
      :<div className="tool-empty"><Globe size={30} aria-hidden="true"/><strong>{t("在工具栏里浏览网页")}</strong><p>{t("在上方输入网址，或点击聊天中的链接。需要登录或下载时可转到 Microsoft Edge。")}</p></div>}
  </div>;
}
