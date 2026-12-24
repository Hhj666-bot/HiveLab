import assert from 'node:assert/strict';
import {tsImport} from 'tsx/esm/api';
import {chromium,expect} from '@playwright/test';
import {createServer} from '../../scripts/ui-test-server.mjs';
import {unfoldSettings} from '../helpers/settings-menu.mjs';

const {BackgroundLibrary}=await tsImport('../../src/main/background-library.ts',import.meta.url);
const server=await createServer({server:{host:'127.0.0.1',port:0},logLevel:'error'});
await server.listen();
const library=new BackgroundLibrary(process.env.HIVELAB_TEST_PROFILE);
const browser=await chromium.launch({channel:'msedge',headless:true});
try{
  const page=await browser.newPage({viewport:{width:1440,height:900}});
  const errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.exposeFunction('backgroundRpc',(method,p)=>{
    if(method==='background.get')return library.get(p.page);
    if(method==='background.save')return library.save(p,p.page);
    if(method==='background.apply')return library.apply(p,p.page,p.targets);
    throw Error(method);
  });
  await page.goto(server.resolvedUrls.local[0]+'tests/ui/appearance-notice-fixture.html');
  await page.getByRole('button',{name:'外观',exact:true}).waitFor();
  await page.evaluate(()=>{
    const invoke=window.hivelab.invoke;
    window.hivelab.invoke=(method,p)=>method.startsWith('background.')?window.backgroundRpc(method,p):invoke(method,p);
  });
  await page.getByRole('button',{name:'外观',exact:true}).click();
  await unfoldSettings(page);
  const dialog=page.getByRole('dialog',{name:'外观设置'});
  const pages=dialog.getByRole('combobox',{name:'背景设置页面'});
  const preset=dialog.getByRole('button',{name:'默认1',exact:true});
  const all=dialog.getByRole('checkbox',{name:'应用到所有界面',exact:true});
  const mode=dialog.getByRole('combobox',{name:'本页背景模式'});
  await pages.selectOption('home');
  await expect(preset).toHaveCount(0);
  await pages.selectOption('desk:sol');
  await expect.poll(()=>preset.locator('img').evaluate(img=>img.naturalWidth)).toBeGreaterThan(0);
  await preset.click();
  await expect(mode).toHaveValue('default1');
  await all.check();
  await expect(dialog.getByText('已同步 6 个界面。',{exact:true})).toBeVisible();
  assert.equal((await library.get('home')).preset,'GPT-Chibi.png');
  await dialog.getByRole('slider',{name:'背景模糊',exact:true}).fill('8');
  await expect.poll(async()=>(await library.get('collab')).blur).toBe(8);
  await all.uncheck();
  await mode.selectOption('plain');
  await expect.poll(async()=>(await library.get('desk:sol')).mode).toBe('plain');
  await pages.selectOption('desk:astra');
  await expect(all).not.toBeChecked();
  await expect(mode).toHaveValue('builtin');
  await preset.click();
  await expect.poll(async()=>(await library.get('desk:astra')).preset).toBe('GPT-Adult.png');
  await pages.selectOption('home');
  await expect(mode).toHaveValue('builtin');
  await expect(preset).toHaveCount(0);
  assert.deepEqual(errors,[]);
  console.log('PASS: page presets, thumbnail, apply all, live blur, opt out, home exception');
}finally{await browser.close();await server.close();}
