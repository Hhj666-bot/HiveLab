import {test} from 'node:test';
import assert from 'node:assert/strict';
import {ProviderRegistry} from '../src/backend/provider-registry';
import type {ProviderInfo} from '../src/shared/types';

const run={id:'r1',sessionId:'s1',provider:'acp-92d9d835acff',status:'ended',delivery:'confirmed',revision:'1',createdAt:'2026-11-23T17:48:35.000Z'};
function confirmed(executor:Record<string,unknown>|undefined,auth:ProviderInfo['auth']){
 const records:Record<string,unknown>={'runs:r1':run,'sessions:s1':{id:'s1',revision:'1'},...(executor?{'executors:acp-92d9d835acff':executor}:{})};
 const host={alive:true,maintenance:false,settings:{},broadcast:()=>{},
  store:{dataDirectory:'data',get:(entity:string,id:string)=>records[entity+':'+id],put:()=>{},
   runEvents:()=>[{runId:'r1',fidelity:'native',kind:'delta',text:'在呢'}]}};
 const registry=new ProviderRegistry(host as never);
 // A startup check that failed on the network leaves the connection unavailable with an unknown sign-in.
 registry.providers.push({id:'acp-92d9d835acff',name:'Antigravity',available:false,auth,detail:'',capabilities:{},checkedAt:'2026-11-23T17:45:23.000Z'} as unknown as ProviderInfo);
 return registry.confirmProvider({run:{id:'r1',provider:'acp-92d9d835acff'},settings:{}} as never).then(()=>registry.providers[0]);
}

test('A confirmed reply restores the sign-in an earlier failed check left unknown',async()=>{
 const info=await confirmed({id:'acp-92d9d835acff',catalogId:'antigravity'},'unknown');
 assert.equal(info.available,true);
 assert.equal(info.auth,'account','the composer treats an ACP connection with an unknown sign-in as unusable');
});

test('A manually added connection and an API-key connection get their own sign-in kind',async()=>{
 assert.equal((await confirmed({id:'acp-92d9d835acff'},'unknown')).auth,'account');
 assert.equal((await confirmed({id:'acp-92d9d835acff',catalogId:'zcode',authentication:'glm-api-cn'},'unknown')).auth,'api');
});

test('A sign-in a check already observed is kept',async()=>{
 const info=await confirmed({id:'acp-92d9d835acff',catalogId:'zcode',authentication:'glm-api-cn'},'account');
 assert.equal(info.available,true);
 assert.equal(info.auth,'account');
});
