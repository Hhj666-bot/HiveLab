import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {mkdtemp,mkdir,writeFile,readFile,rm} from 'node:fs/promises';
import path from 'node:path';
import {Store} from '../src/backend/store';
import {FlowArtifacts} from '../src/backend/project-flow-artifacts';
import {beginCheckpoint,finishCheckpoint,checkpointInfo,undoCheckpoint} from '../src/backend/workspace-checkpoint';
import type {Session} from '../src/shared/types';

// Commits made here must not depend on the machine's git identity, signing or hooks.
const git=(cwd:string,...args:string[])=>execFileSync('git',['-c','user.name=t','-c','user.email=t@example.invalid','-c','commit.gpgsign=false','-c','core.hooksPath=',...args],{cwd,windowsHide:true,encoding:'utf8',stdio:['ignore','pipe','ignore']}).trim();
const tryGit=(cwd:string,...args:string[])=>{try{return git(cwd,...args);}catch{return undefined;}};

async function fixture(){
  const parent=path.resolve(process.env.TEMP!),root=await mkdtemp(path.join(parent,'flow-git-copy-')),data=path.join(root,'data'),project=path.join(root,'project');
  await mkdir(data,{recursive:true});const store=new Store(data);
  // The project record points elsewhere so capture copies directly instead of waiting on the project write queue.
  store.put('projects','p1',{id:'p1',directory:path.join(root,'project-record')});
  const session=(workspace:string):Session=>({id:randomUUID(),provider:'codex',memberId:'m1',projectId:'p1',title:'执行任务',createdAt:new Date().toISOString(),updatedAt:new Date().toISOString(),revision:1,writeMode:true,workspace,workspaceKind:'copy'} as Session);
  return {root,data,project,store,session,async close(){store.close();assert.equal(path.dirname(root),parent);await rm(root,{recursive:true,force:true});}};
}

test('a git project copy has a baseline commit, so execution checkpoints and undo work',async()=>{
  const f=await fixture();
  try{
    await mkdir(f.project,{recursive:true});git(f.project,'init','--quiet');
    await writeFile(path.join(f.project,'index.html'),'<h1>todo</h1>\n');await writeFile(path.join(f.project,'.gitignore'),'dist/\n');
    git(f.project,'add','.');git(f.project,'commit','--quiet','-m','init');
    const artifacts=new FlowArtifacts(f.store),flow={id:'flow1',projectId:'p1'};
    // Execution copies a copy: the project base, then each member's task base from it.
    const base=await artifacts.capture(flow,f.project,'base'),work=await artifacts.capture(flow,base.root,'task-base',base.id,base.fingerprint);
    for(const copy of [base,work]){
      assert.match(tryGit(copy.root,'rev-parse','--verify','HEAD')??'',/^[0-9a-f]{40,64}$/,'the copy has a HEAD');
      assert.equal(git(copy.root,'status','--porcelain'),'','members see a clean copy, not every file newly staged');
      assert.deepEqual(git(copy.root,'ls-tree','-r','--name-only','HEAD').split('\n').sort(),['.gitignore','index.html']);
    }
    assert.equal(work.fingerprint,base.fingerprint);
    const session=f.session(work.root);f.store.put('sessions',session.id,session);
    await beginCheckpoint(session,'run1',f.data);
    await writeFile(path.join(work.root,'index.html'),'<h1>todo list</h1>\n');await writeFile(path.join(work.root,'app.js'),'// app\n');
    const finished=await finishCheckpoint(session,'run1',f.data);
    assert.equal(finished.status,'available',finished.reason??'');
    assert.deepEqual(finished.changes,[{path:'app.js',kind:'added'},{path:'index.html',kind:'modified'}]);
    assert.equal(git(work.root,'diff','--name-only'),'index.html','git diff shows only this run’s edit');
    const undone=await undoCheckpoint(session,'run1',f.data);assert.equal(undone.status,'undone');
    assert.equal(await readFile(path.join(work.root,'index.html'),'utf8'),'<h1>todo</h1>\n');
  }finally{await f.close();}
});

test('checkpoints accept a git copy that has no commit yet (copies made before the fix)',async()=>{
  const f=await fixture();
  try{
    const root=path.join(f.data,'workspaces','flow-'+randomUUID());await mkdir(root,{recursive:true});
    await writeFile(path.join(root,'index.html'),'one\n');
    git(f.root,'init','--quiet','--template=',root);git(root,'add','-f','--','.');
    assert.equal(tryGit(root,'rev-parse','--verify','HEAD'),undefined,'fixture reproduces the unborn HEAD');
    const session=f.session(root);f.store.put('sessions',session.id,session);
    await beginCheckpoint(session,'run1',f.data);
    await writeFile(path.join(root,'index.html'),'two\n');
    const finished=await finishCheckpoint(session,'run1',f.data);
    assert.equal(finished.status,'available',finished.reason??'');assert.deepEqual(finished.changes,[{path:'index.html',kind:'modified'}]);
    assert.equal((await checkpointInfo(session,f.data)).canUndo,true);
    assert.equal((await undoCheckpoint(session,'run1',f.data)).status,'undone');
    assert.equal(await readFile(path.join(root,'index.html'),'utf8'),'one\n');
    // A member committing inside the copy changes HEAD: the run still finishes, only file undo is withheld.
    await beginCheckpoint(session,'run2',f.data);
    git(root,'commit','--quiet','-m','member commit');
    const committed=await finishCheckpoint(session,'run2',f.data);
    assert.equal(committed.status,'unavailable');assert.match(committed.reason??'',/Git 提交/);
  }finally{await f.close();}
});
