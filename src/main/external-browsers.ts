import {existsSync} from 'node:fs';
import path from 'node:path';
import {spawn} from 'node:child_process';

/** Microsoft Edge is the one named outside browser; any other goes through "选择其他浏览器…". */
export function edgeExecutable(env=process.env,platform=process.platform):string|undefined{
  const candidates=platform==='darwin'
    ?['/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge']
    :[env['ProgramFiles(x86)'],env.ProgramFiles,env.LOCALAPPDATA].filter((root):root is string=>!!root).map(root=>path.join(root,'Microsoft','Edge','Application','msedge.exe'));
  return candidates.find(candidate=>existsSync(candidate));
}

export async function launchBrowser(executable:string,url:string,start:typeof spawn=spawn):Promise<void>{
  const child=start(executable,[url],{detached:true,stdio:'ignore',windowsHide:false});
  await new Promise<void>((resolve,reject)=>{child.once('error',reject);child.once('spawn',()=>{child.unref();resolve();});});
}
