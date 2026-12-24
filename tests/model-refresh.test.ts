import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, utimesSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { ProviderRegistry } from '../src/backend/provider-registry';
import { claudeCatalogStamp, readClaudeModels } from '../src/backend/adapters/claude-models';
import type { ProviderId, ProviderInfo } from '../src/shared/types';

function fixture(id: ProviderId) {
  const home = mkdtempSync(path.join(process.env.TEMP!, 'catalog-'));
  const retired: ProviderId[] = [], saved: ProviderInfo[] = [];
  const host = {
    alive: true, maintenance: false, settings: {}, memberOperations: new Set<string>(), active: new Map(),
    invalidateRuntimes: async (provider: ProviderId) => { retired.push(provider); },
    broadcast() {},
    store: {
      put: (_: string, key: string, info: ProviderInfo) => saved.push(info),
      get: (entity: string, key: string) => entity === 'executors' && key === 'acp-claude02' ? { catalogId: 'claude' } : undefined,
    },
  };
  const registry = new ProviderRegistry(host as never);
  const info = (model: string): ProviderInfo => ({
    id, name: id, available: true, auth: 'subscription', detail: 'working', authDirectory: home,
    modelOptions: [{ id: 'opus', label: model, aliases: [model], efforts: [] }],
    configuration: { model: true, effort: 'reported' }, capabilities: { steer:false, cancel:'process', streaming:true, write:false, history:false },
  });
  const file = id === 'codex' ? path.join(home, 'models_cache.json') : path.join(home, 'cache', 'model-catalog', 'account-cc.json');
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, 'old');
  registry.publishProvider(info('5.5'));
  return { home, file, host, registry, info, saved, retired };
}

test('a delayed Claude catalog fetch is picked up by a second initialization without a user prompt', async () => {
  const { home, file } = fixture('claude');
  utimesSync(file, 1, 1);
  const before = claudeCatalogStamp(home);
  writeFileSync(path.join(path.dirname(file), 'account-cc.headless-failed.json'), '{}');
  assert.equal(claudeCatalogStamp(home), before);
  const cli = path.join(home, 'cli.cjs');
  writeFileSync(cli, `
    const fs=require('node:fs'),file=process.argv[2];
    process.stdin.once('data', chunk=>{
      const msg=JSON.parse(chunk);
      if(msg.type!=='control_request'||msg.request.subtype!=='initialize')process.exit(1);
      const stale=fs.readFileSync(file,'utf8')==='old';
      const models=[{value:'opus',displayName:'Opus',resolvedModel:stale?'claude-opus-5-5':'claude-opus-5-6'}];
      console.log(JSON.stringify({type:'control_response',response:{request_id:msg.request_id,response:{models}}}));
      if(stale)setTimeout(()=>fs.writeFileSync(file,'updated'),80);
    });
  `);
  const options = await readClaudeModels({ command: process.execPath, path: cli, prefix: [cli,file] },
    { ...process.env, CLAUDE_CONFIG_DIR: home },home);
  assert.equal(options[0]?.label,'Opus 5.6');
  assert.deepEqual(options[0].aliases,['claude-opus-5-6']);
  assert.notEqual(claudeCatalogStamp(home),before);
});

for (const id of ['claude','acp-claude02','codex'] as const) {
  test(id + ' notices a changed directory even after a successful reply and retires only that runtime', async () => {
    const { file, registry, host, info, saved, retired } = fixture(id);
    let calls = 0;
    registry.inspectProvider = async () => { calls++; return info('5.6'); };
    await registry.refreshModelOptions();
    assert.equal(calls,0);
    writeFileSync(file,'updated');
    registry.publishProvider({ ...registry.providers[0], checkedAt:new Date().toISOString(), connectionCheck:{ source:'run' } });
    host.active.set('running',{ctx:{run:{provider:id}}});
    await registry.refreshModelOptions();
    assert.equal(calls,0);
    host.active.clear();
    await Promise.all([registry.refreshModelOptions(),registry.refreshModelOptions()]);
    assert.equal(calls,1);
    assert.equal(saved.at(-1)?.modelOptions?.[0].label,'5.6');
    assert.equal(saved.at(-1)?.connectionCheck?.source,'run');
    assert.deepEqual(retired,[id]);
    await registry.refreshModelOptions();
    assert.equal(calls,1);
  });
}

test('a provider without a file refreshes on its own clock and keeps the last working list during outages',async t=>{
  t.mock.timers.enable({apis:['Date'],now:Date.now()});
  const { registry,info,retired } = fixture('acp-other123');
  let calls=0;
  registry.inspectProvider=async()=>++calls===1?{...info('error'),available:false}:info('new');
  t.mock.timers.tick(3600001);
  registry.publishProvider({...registry.providers[0],checkedAt:new Date().toISOString(),connectionCheck:{source:'run'}});
  await registry.refreshModelOptions();
  await registry.refreshModelOptions();
  assert.equal(calls,1);
  assert.equal(registry.providers[0].available,true);
  assert.equal(registry.providers[0].modelOptions?.[0].label,'5.5');
  t.mock.timers.tick(300001);
  await registry.refreshModelOptions();
  assert.equal(registry.providers[0].modelOptions?.[0].label,'new');
  assert.equal(retired.length,1);
});

test('a background response cannot overwrite a newer probe',async()=>{
  const {registry,file,info,retired}=fixture('claude');
  writeFileSync(file,'updated');
  registry.inspectProvider=async()=>{registry.probeRevisions.set('claude',2);registry.publishProvider(info('newer'));return info('older');};
  await registry.refreshModelOptions();
  assert.equal(registry.providers[0].modelOptions?.[0].label,'newer');
  assert.equal(retired.length,0);
});
