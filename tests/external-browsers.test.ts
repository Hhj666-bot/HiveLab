import assert from 'node:assert/strict';
import {test} from 'node:test';
import {EventEmitter} from 'node:events';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import type {ChildProcess,spawn} from 'node:child_process';
import {edgeExecutable,launchBrowser} from '../src/main/external-browsers';

test('Edge is found in machine and user install directories',async()=>{
  const root=await mkdtemp(path.join(tmpdir(),'hivelab-browser-test-'));
  try{
    const machine=path.join(root,'machine'),user=path.join(root,'user'),edge=path.join(user,'Microsoft/Edge/Application/msedge.exe');
    await mkdir(path.dirname(edge),{recursive:true});await writeFile(edge,'fixture');
    assert.equal(edgeExecutable({ProgramFiles:machine,LOCALAPPDATA:user},'win32'),edge);
    assert.equal(edgeExecutable({},'win32'),undefined);
  }finally{await rm(root,{recursive:true,force:true});}
});
test('selected browser receives the URL as one argument without a shell',async()=>{
  const calls:unknown[]=[];let released=false;
  const child=new EventEmitter() as ChildProcess;child.unref=()=>{released=true;};
  const start=((...args:unknown[])=>{calls.push(args);queueMicrotask(()=>child.emit('spawn'));return child;}) as typeof spawn;
  await launchBrowser('C:/Browser/msedge.exe','https://example.com/path?a=1&b=2',start);
  assert.deepEqual(calls,[['C:/Browser/msedge.exe',['https://example.com/path?a=1&b=2'],{detached:true,stdio:'ignore',windowsHide:false}]]);assert.equal(released,true);
});
