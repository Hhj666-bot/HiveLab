import {execFile} from 'node:child_process';
import type {GitChange,GitCommit,GitDiff,GitStatus} from '../shared/workspace-git';

/** Read-only Git views for the tool sidebar: nothing here stages, commits or rewrites anything. */
type Run=(cwd:string,args:string[])=>Promise<string>;
const MAX_DIFF=400_000;
export const runGit:Run=(cwd,args)=>new Promise((resolve,reject)=>{
  execFile('git',['-c','core.quotepath=false','--no-optional-locks',...args],{cwd,windowsHide:true,maxBuffer:8*1024*1024,timeout:20000},(error,stdout,stderr)=>{
    if(error)reject(Object.assign(error,{stdout:String(stdout??''),stderr:String(stderr??'')}));else resolve(String(stdout));
  });
});

function missing(error:unknown){
  const value=error as {code?:string;stderr?:string};
  if(value?.code==='ENOENT')return '没有找到 git 程序，请先安装 Git 并加入 PATH。';
  return /not a git repository/i.test(value?.stderr??'')?'':undefined;
}

/** Parses `git status --porcelain=v1 -b -z`. */
export function parseStatus(text:string):Pick<GitStatus,'branch'|'upstream'|'ahead'|'behind'|'changes'>{
  const items=text.split('\0');let branch='',upstream:string|undefined,ahead=0,behind=0;const changes:GitChange[]=[];
  for(let i=0;i<items.length;i++){
    const item=items[i];if(!item)continue;
    if(item.startsWith('## ')){
      const head=item.slice(3),info=/\[(.*)\]$/.exec(head)?.[1]??'';
      const names=head.replace(/\s*\[.*\]$/,'');
      if(names.startsWith('No commits yet on '))branch=names.slice(18);
      else{const [local,remote]=names.split('...');branch=local==='HEAD (no branch)'?'HEAD':local;upstream=remote||undefined;}
      ahead=Number(/ahead (\d+)/.exec(info)?.[1]??0);behind=Number(/behind (\d+)/.exec(info)?.[1]??0);
      continue;
    }
    const index=item[0],worktree=item[1],path=item.slice(3);
    // A rename or copy carries its original path in the next field.
    const from=index==='R'||index==='C'?items[++i]:undefined;
    changes.push({path,index,worktree,...(from?{from}:{})});
  }
  return {branch,upstream,ahead,behind,changes};
}

export function parseLog(text:string):GitCommit[]{
  return text.split('\x1e').map(line=>line.replace(/^\n/,'')).filter(Boolean).map(line=>{const [hash,author,date,subject]=line.split('\x1f');return {hash,author,date,subject:subject??''};});
}

export async function gitStatus(directory:string,run:Run=runGit):Promise<GitStatus>{
  let top:string;
  try{top=(await run(directory,['rev-parse','--show-toplevel'])).trim();}
  catch(error){const reason=missing(error);if(reason===undefined)throw error;return {repository:false,directory,branch:'',ahead:0,behind:0,changes:[],commits:[],...(reason?{error:reason}:{})};}
  const [status,log]=await Promise.all([run(directory,['status','--porcelain=v1','-b','-z','--untracked-files=all']),run(directory,['log','-n','30','--date=format:%Y-%m-%d %H:%M','--pretty=format:%h%x1f%an%x1f%cd%x1f%s%x1e']).catch(()=>'')]);
  return {repository:true,directory,top,...parseStatus(status),commits:parseLog(log)};
}

/** The diff of one changed file, against the index (worktree) or HEAD (staged). Untracked files show as all added. */
export async function gitDiff(directory:string,file:unknown,staged:unknown,run:Run=runGit):Promise<GitDiff>{
  if(typeof file!=='string'||!file||file.length>4096||file.includes('\0'))throw Error('文件路径无效。');
  const top=(await run(directory,['rev-parse','--show-toplevel'])).trim();
  const tracked=await run(top,['ls-files','--error-unmatch','--',file]).then(()=>true,()=>false);
  let text=tracked||staged===true
    ?await run(top,['diff','--no-color','--no-ext-diff',...(staged===true?['--cached']:[]),'--',file])
    :await run(top,['diff','--no-color','--no-ext-diff','--no-index','--',process.platform==='win32'?'NUL':'/dev/null',file]).catch(error=>{const out=(error as {stdout?:string}).stdout;if(typeof out==='string')return out;throw error;});
  const truncated=text.length>MAX_DIFF;if(truncated)text=text.slice(0,MAX_DIFF);
  return {path:file,staged:staged===true,text,truncated};
}
