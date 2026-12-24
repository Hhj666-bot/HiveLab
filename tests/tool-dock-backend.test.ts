import assert from 'node:assert/strict';
import {test} from 'node:test';
import {execFileSync} from 'node:child_process';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {gitDiff,gitStatus,parseLog,parseStatus} from '../src/main/workspace-git';
import {SideConversation,sidePrompt} from '../src/backend/side-conversation';

test('Git status parsing reads the branch line, renames and untracked files',()=>{
  const parsed=parseStatus(['## main...origin/main [ahead 2, behind 1]',' M src/a.ts','R  new.ts','old.ts','?? notes/x.md','UU both.ts',''].join('\0'));
  assert.equal(parsed.branch,'main');assert.equal(parsed.upstream,'origin/main');assert.equal(parsed.ahead,2);assert.equal(parsed.behind,1);
  assert.deepEqual(parsed.changes,[{path:'src/a.ts',index:' ',worktree:'M'},{path:'new.ts',index:'R',worktree:' ',from:'old.ts'},{path:'notes/x.md',index:'?',worktree:'?'},{path:'both.ts',index:'U',worktree:'U'}]);
  assert.equal(parseStatus('## No commits yet on trunk\0').branch,'trunk');
  assert.deepEqual(parseLog('abc\x1fAda\x1f2026-11-22 10:00\x1ffix: one\x1e\ndef\x1fBo\x1f2026-11-21 09:00\x1fsecond\x1e'),[{hash:'abc',author:'Ada',date:'2026-11-22 10:00',subject:'fix: one'},{hash:'def',author:'Bo',date:'2026-11-21 09:00',subject:'second'}]);
});

test('Git status and diff work on a real repository and report a plain folder as not a repository',async()=>{
  const root=await mkdtemp(path.join(tmpdir(),'hivelab-git-test-')),ceiling=process.env.GIT_CEILING_DIRECTORIES;
  // The test temp folder may sit inside another repository; stop Git's upward search at the fixture root.
  process.env.GIT_CEILING_DIRECTORIES=root;
  try{
    const plain=path.join(root,'plain'),repo=path.join(root,'repo');
    execFileSync('git',['init','-q',repo]);await import('node:fs/promises').then(fs=>fs.mkdir(plain));
    const git=(...args:string[])=>execFileSync('git',['-C',repo,'-c','user.name=t','-c','user.email=t@example.invalid','-c','commit.gpgsign=false',...args]);
    await writeFile(path.join(repo,'a.txt'),'one\n');git('add','a.txt');git('commit','-q','-m','first');
    await writeFile(path.join(repo,'a.txt'),'one\ntwo\n');await writeFile(path.join(repo,'b.txt'),'new\n');
    const status=await gitStatus(repo);
    assert.equal(status.repository,true);assert.equal(status.commits[0]?.subject,'first');
    assert.deepEqual(status.changes.map(c=>[c.path,c.index,c.worktree]).sort(),[['a.txt',' ','M'],['b.txt','?','?']]);
    assert.match((await gitDiff(repo,'a.txt',false)).text,/^\+two$/m);
    assert.match((await gitDiff(repo,'b.txt',false)).text,/^\+new$/m);
    await assert.rejects(gitDiff(repo,'',false),/文件路径无效/);
    assert.equal((await gitStatus(plain)).repository,false);
  }finally{if(ceiling===undefined)delete process.env.GIT_CEILING_DIRECTORIES;else process.env.GIT_CEILING_DIRECTORIES=ceiling;await rm(root,{recursive:true,force:true});}
});

test('a side question carries the topic and earlier turns, and its session is always removed',async()=>{
  const prompt=sidePrompt({userName:'小明',memberName:'Sol',title:'周报',transcript:'小明：写周报',truncated:false,turns:[{role:'user',text:'先问一句'},{role:'assistant',text:'好的'}],question:'第二点是什么？'});
  assert.match(prompt,/^\[HiveLab 合屋 侧边对话\]/);assert.match(prompt,/主对话「周报」的记录：\n小明：写周报/);assert.match(prompt,/Sol：好的/);assert.match(prompt,/第二点是什么？$/);
  const removed:string[]=[],sent:string[]=[];
  const member={id:'m1',name:'Sol',executor:'codex'} as never;
  const side=new SideConversation({
    members:()=>[member],userName:()=>'小明',
    history:async()=>({messages:[{id:'1',author:'user',text:'你好',at:''},{id:'2',author:'m1',text:'隐藏',at:'',system:true},{id:'3',author:'m1',text:'在呢',at:''}] as never}),
    lounge:async()=>({id:'lounge'}),createSession:()=>({id:'s1'} as never),
    send:async(_id,prompt)=>{sent.push(prompt);return {runId:'r1'};},
    waitForReply:async()=>({text:' 答案 ',status:'done'}),stopRun:async()=>{},settle:async()=>{},deleteSession:async id=>{removed.push(id);},
  });
  assert.deepEqual(await side.ask({memberId:'m1',question:'问题',roomId:'global'}),{text:'答案',memberId:'m1',memberName:'Sol'});
  assert.match(sent[0],/小明：你好\n\nSol：在呢/);assert.doesNotMatch(sent[0],/隐藏/);assert.deepEqual(removed,['s1']);
  await assert.rejects(side.ask({memberId:'nobody',question:'x'}),/请选择一位成员/);
  await assert.rejects(side.ask({memberId:'m1',question:'  '}),/请先写下问题/);
});
