import {t} from './i18n';
import {useCallback,useEffect,useState} from 'react';
import {ArrowDown,ArrowUp,ChevronRight,GitBranch,GitCommitHorizontal,RotateCw} from 'lucide-react';
import type {GitChange,GitDiff,GitStatus} from '../shared/workspace-git';
import type {WorkspaceRoot} from '../shared/workspace-files';
import type {Invoke} from './ui';

const LETTER:Record<string,string>={M:'M',A:'A',D:'D',R:'R',C:'C',U:'U','?':'U',T:'T'};
const KIND:Record<string,string>={get M(){return t("已修改")},get A(){return t("新增")},get D(){return t("已删除")},get R(){return t("重命名")},get C(){return t("复制")},get U(){return t("冲突")},get '?'(){return t("未跟踪")},get T(){return t("类型改变")}};
type Group={key:string;title:string;staged:boolean;items:{change:GitChange;code:string}[]};

function groups(changes:GitChange[]):Group[]{
  const conflict=(c:GitChange)=>c.index==='U'||c.worktree==='U'||c.index===c.worktree&&(c.index==='A'||c.index==='D');
  const list:Group[]=[
    {key:'conflict',title:t("冲突"),staged:false,items:changes.filter(conflict).map(change=>({change,code:'U'}))},
    {key:'staged',title:t("已暂存"),staged:true,items:changes.filter(c=>!conflict(c)&&c.index!==' '&&c.index!=='?').map(change=>({change,code:change.index}))},
    {key:'changed',title:t("更改"),staged:false,items:changes.filter(c=>!conflict(c)&&c.worktree!==' '&&c.worktree!=='?').map(change=>({change,code:change.worktree}))},
    {key:'untracked',title:t("未跟踪"),staged:false,items:changes.filter(c=>c.index==='?').map(change=>({change,code:'?'}))},
  ];
  return list.filter(group=>group.items.length);
}

function DiffView({diff}:{diff:GitDiff}){
  const lines=diff.text.split('\n');
  if(!diff.text.trim())return <p className="git-muted">{t("没有文本差异（可能是二进制文件或只改了权限）。")}</p>;
  return <pre className="git-diff" aria-label={t("{0} 的差异", diff.path)}>{lines.map((line,index)=><span key={index} className={line.startsWith('@@')?'hunk':line.startsWith('+++')||line.startsWith('---')||/^(diff|index|new file|deleted file|similarity|rename) /.test(line)?'meta':line.startsWith('+')?'add':line.startsWith('-')?'del':undefined}>{line+'\n'}</span>)}{diff.truncated&&<span className="meta">{t("……差异过长，只显示了前一部分。")}</span>}</pre>;
}

/** The tool sidebar's Git tab: a read-only look at the workspace's branch, changes and recent commits. */
export function GitPanel({invoke,root,visible}:{invoke?:Invoke;root?:WorkspaceRoot;visible:boolean}){
  const [status,setStatus]=useState<GitStatus>(),[error,setError]=useState(''),[loading,setLoading]=useState(false);
  const [open,setOpen]=useState<{key:string;diff?:GitDiff;error?:string}>();
  const refresh=useCallback(async()=>{
    if(!invoke||!root)return;
    setLoading(true);setError('');
    try{setStatus(await invoke<GitStatus>('git.status',{rootId:root.id},undefined,{background:true}));}
    catch(reason){setError((reason as Error).message);}
    finally{setLoading(false);}
  },[invoke,root?.id]);// eslint-disable-line react-hooks/exhaustive-deps
  // Refreshes whenever the tab comes forward or the workspace changes; it never polls in the background.
  useEffect(()=>{if(visible)void refresh();},[visible,refresh]);
  useEffect(()=>{setOpen(undefined);},[root?.id]);
  async function toggle(group:Group,change:GitChange){
    const key=group.key+'\0'+change.path;
    if(open?.key===key){setOpen(undefined);return;}
    setOpen({key});
    try{const diff=await invoke!<GitDiff>('git.diff',{rootId:root!.id,path:change.path,staged:group.staged},undefined,{background:true});setOpen(old=>old?.key===key?{key,diff}:old);}
    catch(reason){setOpen(old=>old?.key===key?{key,error:(reason as Error).message}:old);}
  }
  if(!root)return <div className="tool-empty"><GitBranch size={30} aria-hidden="true"/><strong>{t("还没有选择工作区")}</strong><p>{t("在左侧文件树选择一个工作区文件夹后，这里会显示它的 Git 状态。")}</p></div>;
  const head=<header className="git-heading">
    <div className="git-branch"><GitBranch size={15} aria-hidden="true"/><strong title={status?.top??root.directory}>{status?.repository?status.branch||t("（无分支）"):root.name}</strong>
      {status?.repository&&status.upstream&&<span className="git-sync" title={status.upstream}>{!!status.ahead&&<span><ArrowUp size={12} aria-hidden="true"/>{status.ahead}</span>}{!!status.behind&&<span><ArrowDown size={12} aria-hidden="true"/>{status.behind}</span>}{!status.ahead&&!status.behind&&t("已同步")}</span>}
    </div>
    <button type="button" className="preview-icon-button" aria-label={t("刷新 Git 状态")} title={t("刷新")} disabled={loading} onClick={()=>void refresh()}><RotateCw size={14} className={loading?'git-spin':undefined}/></button>
  </header>;
  if(error)return <div className="git-panel">{head}<p className="preview-error" role="alert">{error}</p></div>;
  if(!status)return <div className="git-panel">{head}<p className="git-muted">{t("正在读取……")}</p></div>;
  if(!status.repository)return <div className="git-panel">{head}<div className="tool-empty"><GitBranch size={30} aria-hidden="true"/><strong>{status.error??t("这个工作区不是 Git 仓库")}</strong><p title={status.directory}>{status.directory}</p></div></div>;
  const list=groups(status.changes);
  return <div className="git-panel">
    {head}
    <div className="git-scroll">
      {list.length?list.map(group=><section key={group.key} className="git-group" aria-label={group.title}>
        <h3>{group.title}<span>{group.items.length}</span></h3>
        <ul>{group.items.map(({change,code})=>{const key=group.key+'\0'+change.path,expanded=open?.key===key,slash=change.path.lastIndexOf('/');return <li key={key} className={expanded?'expanded':undefined}>
          <button type="button" className="git-file" aria-expanded={expanded} title={change.from?`${change.from} → ${change.path}`:change.path} onClick={()=>void toggle(group,change)}>
            <ChevronRight size={13} className="git-chevron" aria-hidden="true"/>
            <span className="git-file-name">{change.path.slice(slash+1)}</span><span className="git-file-dir">{slash>0?change.path.slice(0,slash):''}</span>
            <span className={'git-letter git-'+(LETTER[code]??code)} title={KIND[code]??code}>{LETTER[code]??code}</span>
          </button>
          {expanded&&<div className="git-diff-wrap">{open?.error?<p className="preview-error" role="alert">{open.error}</p>:open?.diff?<DiffView diff={open.diff}/>:<p className="git-muted">{t("正在读取差异……")}</p>}</div>}
        </li>;})}</ul>
      </section>):<p className="git-clean">{t("工作区很干净，没有未提交的改动。")}</p>}
      <section className="git-group git-log" aria-label={t("最近提交")}>
        <h3>{t("最近提交")}</h3>
        {status.commits.length?<ol>{status.commits.map(commit=><li key={commit.hash}><GitCommitHorizontal size={13} aria-hidden="true"/><span className="git-subject" title={commit.subject}>{commit.subject}</span><small><code>{commit.hash}</code> · {commit.author} · {commit.date}</small></li>)}</ol>:<p className="git-muted">{t("还没有提交。")}</p>}
      </section>
      <p className="git-note">{t("Git 面板只读，不会暂存、提交或推送；需要操作时请使用终端。")}</p>
    </div>
  </div>;
}
