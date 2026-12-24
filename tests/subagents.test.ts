import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import path from 'node:path';
import {Engine} from '../src/backend/engine';
import {latestPersona} from '../src/backend/native-context';
import {SUBAGENT_BRIEF,SUBAGENT_BRIEF_MARK,subagentCapable,subagentWaitCap,type SubagentRecord} from '../src/shared/subagents';
import {DeepseekAdapter} from '../src/backend/adapters/deepseek';
import {DEFAULT_SETTINGS} from '../src/shared/defaults';
import {existsSync} from 'node:fs';

test('subagent brief passes through adapters unchanged, member cards stay wrapped',()=>{
  assert.equal(latestPersona(SUBAGENT_BRIEF),SUBAGENT_BRIEF);
  assert.match(latestPersona('人设：Sol'),/人物与记忆更新/);
  assert.equal(subagentWaitCap('dsh'),50);assert.equal(subagentWaitCap('codex'),600);assert.equal(subagentWaitCap('claude'),600);assert.equal(subagentWaitCap('deepseek'),600);
  // ZCode's bridge (and GLM API, a ZCode catalogue entry) waits long; programs with unpublished limits get short waits.
  assert.equal(subagentWaitCap('acp-z','zcode'),600);for(const catalog of ['gemini','qwen','qoder','qodercn','cursor','kimi','opencode','antigravity'])assert.equal(subagentWaitCap('acp-x',catalog),50);
  // Every connected executor can send and run subagents, signed in on this machine or not.
  for(const id of ['claude','codex','dsh','deepseek','acp-0a1b2c3d4e5f'])assert.equal(subagentCapable(id),true);
});

test('main agent sends subagents through the shared tool bridge without the member card',async()=>{
  const root=mkdtempSync(path.join(process.env.TEMP!,'subagents-'));
  let main:any,releaseMain!:()=>void;const mainDone=new Promise<void>(r=>releaseMain=r);
  const subs:any[]=[];const hold=new Map<string,()=>void>();
  const engine=new Engine(root,()=>{},()=>{},id=>{
    let ctx:any,stopRelease:(()=>void)|undefined;
    return {
      async probe(){return {id,name:id,auth:'subscription',available:true,detail:'isolated',capabilities:{steer:false,cancel:'native',streaming:true,write:true,history:true},modelOptions:[{id:'fast-model',label:'Fast',efforts:['low','high']},{id:'deep-model',label:'Deep',efforts:['high'],isDefault:true}]};},
      async start(context,text){
        ctx=context;
        if(!context.persona?.startsWith(SUBAGENT_BRIEF_MARK)){main=context;context.markDelivery('confirmed');await mainDone;context.emit('message','主回答',{source:'assistant'});return {};}
        subs.push({context,text});
        if(text.includes('挂起')){await new Promise<void>(r=>{stopRelease=r;hold.set(context.run.id,r);});return {stopped:true};}
        context.emit('delta','我先看看',undefined);context.emit('tool','调用：Read',{name:'Read'});context.emit('delta','答案：',undefined);context.emit('delta','42',undefined);
        return {summary:'答案：42'};
      },
      async stop(){stopRelease?.();},
    };
  },{maintenanceOnly:true});
  const until=async(read:()=>boolean)=>{for(let i=0;i<300;i++){if(read())return;await new Promise(r=>setTimeout(r,10));}throw Error('did not settle');};
  const call=async(env:any,name:string,args:any={})=>{const r=await fetch(env.HIVELAB_CONTROL_URL,{method:'POST',headers:{Authorization:'Bearer '+env.HIVELAB_CONTROL_TOKEN},body:JSON.stringify({name,arguments:args})});const data=await r.json() as any;if(r.status!==200)throw Error(data.error);return data.result;};
  try{
    engine.store.put('members','sol',{id:'sol',executor:'codex',name:'Sol',color:'#339966',motto:'',persona:'Sol 的独特人设'});
    await engine.probe('codex');await engine.invoke('desk.open',{memberId:'sol'});await engine.invoke('desk.topic',{memberId:'sol'});await engine.invoke('room.send',{roomId:'desk:sol',text:'主任务'});
    await until(()=>!!main);
    assert.match(main.persona,/subagent_start/);
    const listed=await fetch(main.env.HIVELAB_CONTROL_URL,{method:'POST',headers:{Authorization:'Bearer '+main.env.HIVELAB_CONTROL_TOKEN},body:JSON.stringify({name:'list'})}).then(r=>r.json()) as any;
    assert.ok(['subagent_models','subagent_start','subagent_wait','subagent_stop'].every(n=>listed.tools.some((t:any)=>t.name===n)));
    const models=await call(main.env,'subagent_models');assert.deepEqual(models.models.map((m:any)=>m.id),['fast-model','deep-model']);
    await assert.rejects(call(main.env,'subagent_start',{task:'x',model:'nope'}),/没有模型/);
    await assert.rejects(call(main.env,'subagent_start',{task:'x',model:'deep-model',effort:'low'}),/不支持思考程度/);
    const started=await call(main.env,'subagent_start',{task:'查找配置项的默认值',title:'检索配置',model:'fast-model',effort:'low'});
    assert.equal(started.status,'running');assert.equal(started.index,1);
    const waited=await call(main.env,'subagent_wait',{seconds:5});
    assert.equal(waited.subagents.length,1);assert.equal(waited.subagents[0].status,'completed');assert.equal(waited.subagents[0].result,'答案：42');
    const sub=subs[0];
    assert.equal(sub.context.persona,SUBAGENT_BRIEF);assert.doesNotMatch(sub.context.persona,/Sol/);
    assert.match(sub.text,/查找配置项的默认值/);assert.match(sub.text,/只读/);
    assert.equal(sub.context.settings.models.codex,'fast-model');assert.equal(sub.context.settings.efforts.codex,'low');
    assert.equal(sub.context.cwd,main.cwd);assert.equal(sub.context.session.writeMode,false);
    assert.notEqual(sub.context.env.HIVELAB_CONTROL_TOKEN,main.env.HIVELAB_CONTROL_TOKEN);
    const record=engine.snapshot().subagents!.find((r:SubagentRecord)=>r.id===started.id)!;
    assert.equal(record.status,'completed');assert.equal(record.delivered,true);assert.ok(record.entries.some(e=>e.kind==='tool'&&/Read/.test(e.text)));
    // Already delivered results are not waited on again.
    assert.equal((await call(main.env,'subagent_wait',{seconds:1})).subagents.length,0);
    // A subagent of a read-only session cannot write, and runs at most four at a time.
    if(!main.session.writeMode)await assert.rejects(call(main.env,'subagent_start',{task:'改文件',write:true}),/只读/);
    const hung=await call(main.env,'subagent_start',{task:'挂起等待'});
    await until(()=>subs.length===2);
    const subEnv=subs[1].context.env;
    const subTools=await fetch(subEnv.HIVELAB_CONTROL_URL,{method:'POST',headers:{Authorization:'Bearer '+subEnv.HIVELAB_CONTROL_TOKEN},body:JSON.stringify({name:'list'})}).then(r=>r.json()) as any;
    assert.ok(!subTools.tools.some((t:any)=>t.name.startsWith('subagent_')||t.name==='ask_user'||t.name==='update_persona'));
    await assert.rejects(call(subEnv,'subagent_start',{task:'嵌套'}),/子代理只能使用|工具未知/);
    await assert.rejects(call(subEnv,'members'),/子代理只能使用|工具未知/);
    const partial=await call(main.env,'subagent_wait',{ids:[hung.id],seconds:0});assert.equal(partial.subagents[0].status,'running');
    const stopped=await call(main.env,'subagent_stop',{id:hung.id});assert.equal(stopped.status,'stopped');
    // Ending the main turn stops subagents that are still running.
    const orphan=await call(main.env,'subagent_start',{task:'挂起直到主任务结束'});
    await until(()=>subs.length===3);
    releaseMain();
    await until(()=>engine.store.get<SubagentRecord>('subagents',orphan.id)?.status==='stopped');
    assert.match(engine.store.get<SubagentRecord>('subagents',orphan.id)!.error!,/主代理/);
    // After the main turn, the user continues with a finished subagent from 任务管理: a turn of its own, with the history.
    const before=subs.length;
    await assert.rejects(engine.invoke('subagent.reply',{id:started.id,text:'  '}),/请先写下/);
    await engine.invoke('subagent.reply',{id:started.id,text:'再确认一下单位'});
    await until(()=>engine.store.get<SubagentRecord>('subagents',started.id)?.turns?.length===2&&engine.store.get<SubagentRecord>('subagents',started.id)?.status!=='running');
    const replied=engine.store.get<SubagentRecord>('subagents',started.id)!;
    assert.equal(replied.status,'completed');assert.equal(replied.result,'答案：42');assert.equal(replied.delivered,true);
    assert.deepEqual(replied.turns!.map(turn=>[turn.role,turn.text]),[['user','再确认一下单位'],['assistant','答案：42']]);
    const follow=subs[before];
    assert.match(follow.text,/\[最初的任务\]\n查找配置项的默认值/);assert.match(follow.text,/\[你当时交回的结果\]\n答案：42/);assert.match(follow.text,/\[用户现在说\]\n再确认一下单位$/);
    assert.equal(follow.context.cwd,main.cwd);assert.equal(follow.context.settings.models.codex,'fast-model');assert.equal(follow.context.persona,SUBAGENT_BRIEF);
  }finally{releaseMain();for(const r of hold.values())r();await engine.close();rmSync(root,{recursive:true,force:true});}
});

test('Antigravity (Gemini over ACP) sends subagents through the same bridge with a short wait cap',async()=>{
  const root=mkdtempSync(path.join(process.env.TEMP!,'subagents-ag-'));
  let main:any,releaseMain!:()=>void;const mainDone=new Promise<void>(r=>releaseMain=r);const subs:any[]=[];
  const engine=new Engine(root,()=>{},()=>{},id=>id==='acp-0a1b2c3d4e5f'||id==='acp-0f0e0d0c0b0a'?{
    async probe(){return {id,name:'Antigravity',auth:'subscription',available:true,detail:'acp',capabilities:{steer:false,cancel:'native',streaming:true,write:true,history:true},modelOptions:[{id:'gemini-3.8-flash',label:'Flash',efforts:['low','high']},{id:'gemini-4-argon',label:'Argon',efforts:[]}]} as any;},
    async start(context,text){
      if(!context.persona?.startsWith(SUBAGENT_BRIEF_MARK)){main=context;context.markDelivery('confirmed');await mainDone;return {};}
      subs.push({context,text});context.emit('delta','Gemini 子代理答案',undefined);return {summary:'Gemini 子代理答案'};
    },async stop(){}}:undefined as any,{maintenanceOnly:true});
  const until=async(read:()=>boolean)=>{for(let i=0;i<300;i++){if(read())return;await new Promise(r=>setTimeout(r,10));}throw Error('did not settle');};
  const call=async(env:any,name:string,args:any={})=>{const r=await fetch(env.HIVELAB_CONTROL_URL,{method:'POST',headers:{Authorization:'Bearer '+env.HIVELAB_CONTROL_TOKEN},body:JSON.stringify({name,arguments:args})});const data=await r.json() as any;if(r.status!==200)throw Error(data.error);return data.result;};
  try{
    assert.equal(subagentWaitCap('acp-0a1b2c3d4e5f','antigravity'),50);assert.equal(subagentWaitCap('acp-x','claude'),600);
    engine.store.put('executors','acp-0a1b2c3d4e5f',{id:'acp-0a1b2c3d4e5f',name:'Antigravity',catalogId:'antigravity',command:'agy_acp_server.exe',args:[],env:{},permissions:{commands:'ask',fileScope:'workspace',network:true}});
    engine.store.put('members','gem',{id:'gem',executor:'acp-0a1b2c3d4e5f',name:'Gemini',color:'#8866cc',motto:'',persona:'Gemini 的人设'});
    await engine.probe('acp-0a1b2c3d4e5f' as any);await engine.invoke('desk.open',{memberId:'gem'});await engine.invoke('desk.topic',{memberId:'gem'});await engine.invoke('room.send',{roomId:'desk:gem',text:'主任务'});
    await until(()=>!!main);
    assert.match(main.persona,/subagent_start/);
    assert.deepEqual((await call(main.env,'subagent_models')).models.map((m:any)=>m.id),['gemini-3.8-flash','gemini-4-argon']);
    const started=await call(main.env,'subagent_start',{task:'统计 src 下的文件数',model:'gemini-3.8-flash',effort:'low'});
    const waited=await call(main.env,'subagent_wait',{seconds:600});
    assert.equal(waited.subagents[0].status,'completed');assert.equal(waited.subagents[0].result,'Gemini 子代理答案');
    const sub=subs[0];assert.equal(sub.context.persona,SUBAGENT_BRIEF);assert.doesNotMatch(sub.context.persona,/Gemini 的人设/);
    assert.equal(sub.context.run.provider,'acp-0a1b2c3d4e5f');assert.equal(sub.context.run.requestedConfig.model,'gemini-3.8-flash');assert.equal(sub.context.session.writeMode,false);
    assert.equal(engine.snapshot().subagents!.find((r:SubagentRecord)=>r.id===started.id)!.provider,'acp-0a1b2c3d4e5f');
    // Every other ACP program sends subagents the same way.
    engine.store.put('executors','acp-0f0e0d0c0b0a',{id:'acp-0f0e0d0c0b0a',name:'Kimi',catalogId:'kimi',command:'kimi',args:[],env:{},permissions:{commands:'ask',fileScope:'workspace',network:true}});
    assert.equal((engine as any).subagents.eligible({...[...engine['active'].values()][0],ctx:{...main,run:{...main.run,provider:'acp-0f0e0d0c0b0a'}}} as any),true);
  }finally{releaseMain();await engine.close();rmSync(root,{recursive:true,force:true});}
});

test('a real ACP adapter run: the Antigravity main agent reaches subagent tools over MCP, the subagent prompt has no member brief',async()=>{
  const root=mkdtempSync(path.join(process.env.TEMP!,'subagents-acp-'));
  const engine=new Engine(root,()=>{},()=>{},undefined,{maintenanceOnly:true});
  const until=async(read:()=>boolean,ms=30000)=>{const end=Date.now()+ms;while(Date.now()<end){if(read())return;await new Promise(r=>setTimeout(r,50));}throw Error('did not settle');};
  try{
    const id='acp-0a1b2c3d4e6f';
    engine.store.put('executors',id,{id,name:'Antigravity',catalogId:'antigravity',command:path.resolve('tests/fixtures/subagent-acp.mjs'),args:[],env:{},permissions:{mode:'full',commands:'auto',fileScope:'any',network:true},createdAt:new Date(0).toISOString()});
    engine.store.put('members','gem',{id:'gem',executor:id,name:'Gemini',color:'#8866cc',motto:'',persona:'Gemini 的人设：说话带星星'});
    await engine.probe(id as any);await engine.invoke('desk.open',{memberId:'gem'});await engine.invoke('desk.topic',{memberId:'gem'});await engine.invoke('room.send',{roomId:'desk:gem',text:'派一个子代理'});
    // The read-only subagent's command waits for the user even under full access; its edit is refused outright.
    await until(()=>engine.snapshot().approvals.some(a=>a.state==='pending'));
    const asked=engine.snapshot().approvals.filter(a=>a.state==='pending');
    assert.equal(asked.length,1);assert.equal(asked[0].category,'subagent-readonly-command');assert.match(asked[0].title,/子代理 #1/);assert.match(asked[0].detail,/只读子代理/);
    // "本话题都允许" covers the later read-only commands of this topic.
    await engine.invoke('approval.answer',{id:asked[0].id,choice:'hivelab:allow-category'});
    await until(()=>engine.snapshot().runs.some(r=>r.provider===id&&!!r.completedAt));
    const room=await engine.invoke('room.get',{roomId:'desk:gem'}) as any,reply=room.messages.filter((m:any)=>m.author==='gem').at(-1)?.text??'';
    assert.match(reply,/MAIN models=.* status=completed result=cmd=allow edit=deny again=allow SUB brief=clean card=no task=ok/);
    assert.match(engine.snapshot().approvals.find(a=>/dir \/a/.test(a.detail))?.autoApproved??'',/只读子代理的命令/);
    const record=engine.snapshot().subagents!.at(-1)!;assert.equal(record.provider,id);assert.equal(record.status,'completed');
  }finally{await engine.close();rmSync(root,{recursive:true,force:true});}
});

test('合作: a commander sends subagents to another signed-in executor the user allowed for its topic',async()=>{
  const root=mkdtempSync(path.join(process.env.TEMP!,'subagents-collab-'));
  let main:any,releaseMain!:()=>void;const mainDone=new Promise<void>(r=>releaseMain=r);const subs:any[]=[];
  const engine=new Engine(root,()=>{},()=>{},id=>({
    async probe(){return {id,name:id==='claude'?'Claude':id==='dsh'?'DSH':'Codex',auth:'subscription',available:true,detail:'isolated',capabilities:{steer:false,cancel:'native',streaming:true,write:true,history:true},modelOptions:id==='claude'?[{id:'sonnet',label:'Sonnet',efforts:['low','high'],isDefault:true}]:[{id:'gpt',label:'GPT',efforts:['minimal','low','high'],isDefault:true}]} as any;},
    async start(context,text){
      if(!context.persona?.startsWith(SUBAGENT_BRIEF_MARK)){main=context;context.markDelivery('confirmed');await mainDone;return {};}
      subs.push({id,context,text});context.emit('delta',`${id} 的答案`,undefined);return {summary:`${id} 的答案`};
    },async stop(){}}),{maintenanceOnly:true});
  const until=async(read:()=>boolean)=>{for(let i=0;i<300;i++){if(read())return;await new Promise(r=>setTimeout(r,10));}throw Error('did not settle');};
  const call=async(env:any,name:string,args:any={})=>{const r=await fetch(env.HIVELAB_CONTROL_URL,{method:'POST',headers:{Authorization:'Bearer '+env.HIVELAB_CONTROL_TOKEN},body:JSON.stringify({name,arguments:args})});const data=await r.json() as any;if(r.status!==200)throw Error(data.error);return data.result;};
  try{
    engine.store.put('members','sol',{id:'sol',executor:'codex',name:'Sol',color:'#339966',motto:'',persona:'Sol 的独特人设'});
    for(const id of ['codex','claude','dsh'] as const)await engine.probe(id);
    // The executor's usual thinking level, which workers keep even though the commander runs lower.
    engine.settings={...engine.settings,efforts:{...engine.settings.efforts,codex:'high'}};
    await engine.invoke('desk.open',{memberId:'sol'});
    await assert.rejects(engine.invoke('collab.start',{memberId:'sol',executors:[]}),/至少选择/);
    await assert.rejects(engine.invoke('collab.start',{memberId:'nobody',executors:['claude']}),/总指挥/);
    const started=await engine.invoke('collab.start',{memberId:'sol',executors:['claude','codex'],title:'重构合作'}) as any;
    const session=engine.store.get<any>('sessions',started.sessionId);
    assert.deepEqual(session.subagentExecutors,['claude']);assert.equal(session.title,'重构合作');assert.equal(session.memberId,'sol');
    // The commander only coordinates: a 合作 topic at the lowest thinking level its model offers.
    assert.equal(session.coordinator,true);assert.equal(session.effort,'minimal');
    // The collaboration lives in the commander's 合作 room: the desk neither lists it nor switches to it.
    assert.equal(started.roomId,'desk:sol.collab');
    const desk=await engine.invoke('room.get',{roomId:'desk:sol'}) as any;
    assert.ok(!desk.threads.some((t:any)=>t.id===started.threadId));assert.notEqual(desk.currentThreadId,started.threadId);
    assert.deepEqual(await engine.invoke('collab.open',{sessionId:started.sessionId}),{roomId:'desk:sol.collab',threadId:started.threadId});
    await engine.invoke('room.send',{roomId:'desk:sol.collab',text:'总任务'});
    await until(()=>!!main);
    assert.equal(main.session.id,started.sessionId);
    assert.match(main.persona,/总指挥/);assert.match(main.persona,/executor=claude/);assert.doesNotMatch(main.persona,/executor=dsh/);
    assert.match(main.persona,/只做三件事/);assert.match(main.persona,/不要自己做复杂的思考/);assert.match(main.persona,/executor=codex，你自己的执行端/);
    assert.equal(main.settings.efforts.codex,'minimal');
    const models=await call(main.env,'subagent_models');
    assert.equal(models.executorId,'codex');assert.equal(models.current.effort,'high');assert.equal(models.chooseRequired,true);assert.match(models.note,/由你为每个子代理决定模型和思考程度/);assert.deepEqual(models.executors.map((e:any)=>[e.id,e.signedIn,e.models.map((m:any)=>m.id).join()]),[['claude',true,'sonnet']]);
    await assert.rejects(call(main.env,'subagent_start',{task:'x',executor:'dsh'}),/没有允许本话题调用执行端 dsh/);
    await assert.rejects(call(main.env,'subagent_start',{task:'x',executor:'claude',model:'gpt'}),/没有模型/);
    // The commander decides every subagent's model and thinking level; leaving either out is refused with the choices.
    assert.match(main.persona,/每个子代理的模型和思考程度由你决定/);
    await assert.rejects(call(main.env,'subagent_start',{task:'x'}),/请写 model。Codex 可选：gpt/);
    await assert.rejects(call(main.env,'subagent_start',{task:'x',executor:'claude',model:'sonnet'}),/请写 effort。Sonnet 可选：low、high/);
    const own=await call(main.env,'subagent_start',{task:'自己的执行端',model:'gpt',effort:'low'});
    const cross=await call(main.env,'subagent_start',{task:'交给 Claude 的任务',executor:'Claude',model:'sonnet',effort:'high'});
    assert.equal(own.executor,'codex');assert.equal(cross.executor,'claude');
    const waited=await call(main.env,'subagent_wait',{seconds:5});
    assert.deepEqual(waited.subagents.map((s:any)=>[s.executor,s.result]),[['codex','codex 的答案'],['claude','claude 的答案']]);
    const sub=subs.find(s=>s.id==='claude')!;
    assert.equal(sub.context.session.provider,'claude');assert.equal(sub.context.run.provider,'claude');assert.equal(sub.context.session.memberId,undefined);
    assert.equal(sub.context.settings.models.claude,'sonnet');assert.equal(sub.context.settings.efforts.claude,'high');
    assert.equal(sub.context.persona,SUBAGENT_BRIEF);assert.equal(sub.context.cwd,main.cwd);
    const record=engine.store.get<SubagentRecord>('subagents',cross.id)!;assert.equal(record.executorName,'Claude');assert.equal(record.provider,'claude');
    assert.equal(engine.store.get<SubagentRecord>('subagents',own.id)!.executorName,undefined);
    assert.equal(engine.store.get<SubagentRecord>('subagents',own.id)!.effort,'low','the commander chose this level, not the topic or the usual setting');
    assert.equal(subs.find(s=>s.id==='codex')!.context.settings.efforts.codex,'low');assert.equal(subs.find(s=>s.id==='codex')!.context.settings.models.codex,'gpt');
    // A signed-out executor stays listed but cannot take work.
    (engine as any).providerRegistry.loginLost('claude');
    await assert.rejects(call(main.env,'subagent_start',{task:'x',executor:'claude'}),/未登录/);
    // The user adjusts the allowed executors on the 合作 page; an unknown or unsupported one is refused.
    await assert.rejects(engine.invoke('session.subagentExecutors',{sessionId:started.sessionId,executors:['nope']}),/找不到执行端 nope/);
    await engine.invoke('session.subagentExecutors',{sessionId:started.sessionId,executors:['dsh']});
    assert.deepEqual(engine.store.get<any>('sessions',started.sessionId).subagentExecutors,['dsh']);
    await engine.invoke('session.subagentExecutors',{sessionId:started.sessionId,executors:[]});
    assert.equal(engine.store.get<any>('sessions',started.sessionId).subagentExecutors,undefined);
    await assert.rejects(call(main.env,'subagent_start',{task:'x',executor:'dsh'}),/没有为本话题允许其他执行端/);
  }finally{releaseMain();await engine.close();rmSync(root,{recursive:true,force:true});}
});

test('an API member (GLM API) sends subagents through in-process tools; its own subagents read only',async()=>{
  const root=mkdtempSync(path.join(process.env.TEMP!,'subagents-api-'));const GLM='acp-glmapitest';
  let main:any,releaseMain!:()=>void;const mainDone=new Promise<void>(r=>releaseMain=r);const subs:any[]=[];const seen:any={};
  const engine=new Engine(root,()=>{},()=>{},id=>({
    async probe(){return {id,name:id===GLM?'GLM API':'Codex',auth:'api',available:true,detail:'isolated',capabilities:{steer:false,cancel:'request',streaming:true,write:id!==GLM,history:true}} as any;},
    async start(context,text){
      if(context.persona?.startsWith(SUBAGENT_BRIEF_MARK)){
        subs.push({id,context,text});seen.subTools=context.operationTools?.().map((t:any)=>t.name);
        seen.subEdit=await context.callOperation!('edit_file',{path:'a.txt'}).then(()=>'allowed',(e:Error)=>e.message);
        context.emit('delta','子代理结论',undefined);return {summary:'子代理结论'};
      }
      main=context;context.markDelivery('confirmed');
      // The in-process tool list is the bridge's list: shared tools plus the subagent tools.
      seen.mainTools=context.operationTools!().map((t:any)=>t.name);
      seen.write=await context.callOperation!('subagent_start',{task:'改文件',write:true}).then(()=>'allowed',(e:Error)=>e.message);
      const started:any=await context.callOperation!('subagent_start',{task:'只读检索'});
      seen.waited=await context.callOperation!('subagent_wait',{seconds:5});seen.started=started;
      await mainDone;return {};
    },async stop(){}}),{maintenanceOnly:true});
  const until=async(read:()=>boolean)=>{for(let i=0;i<300;i++){if(read())return;await new Promise(r=>setTimeout(r,10));}throw Error('did not settle');};
  try{
    engine.store.put('executors',GLM,{id:GLM,name:'GLM API',catalogId:'zcode',authentication:'glm-api-cn',command:'zcode',args:[],env:{},permissions:{commands:'ask',fileScope:'workspace',network:true}});
    engine.store.put('members','ds',{id:'ds',executor:GLM,name:'DS',color:'#335577',motto:'',persona:'DS 的人设'});
    await engine.probe(GLM as any);await engine.invoke('desk.open',{memberId:'ds'});await engine.invoke('desk.topic',{memberId:'ds'});
    const desk=engine.store.list<any>('sessions').find(s=>s.memberId==='ds')!;engine.store.put('sessions',desk.id,{...desk,writeMode:true});
    await engine.invoke('room.send',{roomId:'desk:ds',text:'主任务'});
    await until(()=>!!seen.waited);
    assert.ok(['subagent_models','subagent_start','subagent_wait','subagent_stop'].every(n=>seen.mainTools.includes(n)));
    assert.match(main.persona,/subagent_start/);
    // GLM API cannot write files, so it may only send read-only subagents.
    assert.match(seen.write,/GLM API 不能修改文件，只能派出只读子代理/);
    assert.equal(seen.waited.subagents[0].status,'completed');assert.equal(seen.waited.subagents[0].result,'子代理结论');
    assert.equal(subs[0].id,GLM);assert.equal(subs[0].context.persona,SUBAGENT_BRIEF);
    // Its subagent sees only reading tools in process too, and the bridge refuses anything else.
    assert.ok(seen.subTools.length>0&&seen.subTools.every((n:string)=>['read_file','skills','read_skill','read_skill_asset'].includes(n)),JSON.stringify(seen.subTools));
    assert.match(seen.subEdit,/子代理只能使用读取文件和技能的工具/);
  }finally{releaseMain();await engine.close();rmSync(root,{recursive:true,force:true});}
});

test('the DeepSeek/GLM transport sends a subagent its brief and keeps its history file name valid on Windows',async()=>{
  const root=mkdtempSync(path.join(process.env.TEMP!,'subagents-ds-'));
  try{
    const bodies:any[]=[];
    const fetcher=async(_url:string,options:any)=>{bodies.push(JSON.parse(options.body));return new Response('data: '+JSON.stringify({choices:[{delta:{content:'结论'}}]})+'\n\ndata: [DONE]\n\n');};
    const adapter=new DeepseekAdapter(()=>'mock-deepseek-key-not-real',root,fetcher as any);
    const events:any[]=[];
    await adapter.start({settings:{...DEFAULT_SETTINGS,networkMode:'tun',models:{...DEFAULT_SETTINGS.models,deepseek:'deepseek-chat'}},cwd:root,session:{id:'subagent:abc-123',writeMode:false},run:{id:'abc-123'},persona:SUBAGENT_BRIEF,emit:(kind:string,text:string)=>events.push({kind,text}),recordConfig:()=>{},markDelivery:()=>{},persistNativeSession:()=>{},registerProcess:()=>{},approve:async()=>({choice:''})} as any,'本任务只读\n\n[任务]\n查一下');
    assert.match(bodies[0].messages[0].content,/\[HiveLab 合屋 子代理\]/);
    assert.ok(existsSync(path.join(root,'api-history','subagent_abc-123.json')));assert.ok(!existsSync(path.join(root,'api-history','subagent')));
  }finally{rmSync(root,{recursive:true,force:true});}
});

test('合作 topics made before collab rooms move off the commander desk on upgrade, messages kept',async()=>{
  const root=mkdtempSync(path.join(process.env.TEMP!,'subagents-move-'));
  const factory=(id:string)=>({async probe(){return {id,name:'Codex',auth:'subscription',available:true,detail:'isolated',capabilities:{steer:false,cancel:'native',streaming:true,write:true,history:true}} as any;},async start(){return {};},async stop(){}});
  let engine=new Engine(root,()=>{},()=>{},factory as any,{maintenanceOnly:true});
  try{
    engine.store.put('members','sol',{id:'sol',executor:'codex',name:'Sol',color:'#339966',motto:'',persona:''});
    await engine.invoke('desk.open',{memberId:'sol'});
    const own=await engine.invoke('desk.topic',{memberId:'sol',title:'平常的话题'}) as any;
    // An old collaboration: a desk topic of the commander, current on its desk, with a message.
    const old=await engine.invoke('desk.topic',{memberId:'sol',title:'老合作'}) as any;
    const sessionId=old.id.replace(/^desk-topic-/,'');
    engine.store.put('sessions',sessionId,{...engine.store.get<any>('sessions',sessionId),coordinator:true,subagentExecutors:['claude']});
    engine.store.put('room_messages','old-message',{id:'old-message',author:'user',text:'之前的合作消息',threadId:old.id,at:new Date().toISOString(),status:'done'});
    assert.equal((await engine.invoke('room.get',{roomId:'desk:sol'}) as any).currentThreadId,old.id);
    await engine.close();
    engine=new Engine(root,()=>{},()=>{},factory as any,{maintenanceOnly:true});
    const desk=await engine.invoke('room.get',{roomId:'desk:sol'}) as any;
    assert.equal(desk.currentThreadId,own.id,'the desk returns to its own topic');assert.ok(!desk.threads.some((t:any)=>t.id===old.id));
    assert.equal(engine.store.get<any>('desk_topics',old.id).roomId,'desk:sol.collab');
    await engine.invoke('collab.open',{sessionId});
    const collab=await engine.invoke('room.get',{roomId:'desk:sol.collab'}) as any;
    assert.equal(collab.currentThreadId,old.id);assert.ok(collab.messages.some((m:any)=>m.text==='之前的合作消息'));
    // The member's sidebar signal ignores its 合作 room.
    assert.ok(engine.snapshot().rooms!.some(r=>r.roomId==='desk:sol.collab'));
  }finally{await engine.close();rmSync(root,{recursive:true,force:true});}
});
