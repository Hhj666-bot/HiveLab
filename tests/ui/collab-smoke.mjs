import assert from 'node:assert/strict';
import path from 'node:path';
import {mkdirSync} from 'node:fs';
import {chromium,expect} from '@playwright/test';
import {createServer} from '../../scripts/ui-test-server.mjs';
const server=await createServer({server:{host:'127.0.0.1',port:5199},logLevel:'error'});await server.listen();
const browser=await chromium.launch({channel:'msedge',headless:true});
const shots=process.env.HIVELAB_TEST_SHOTS??path.resolve('tests/ui/results');mkdirSync(shots,{recursive:true});
try{
 const page=await browser.newPage({viewport:{width:1000,height:720}}),errors=[];page.on('pageerror',error=>errors.push(error.message));
 await page.goto(server.resolvedUrls.local[0]+'tests/ui/collab-fixture.html');
 await expect(page.getByRole('heading',{name:'合作',exact:true})).toBeVisible();
 const leaders=page.getByRole('radiogroup',{name:'总指挥'}),executors=page.getByRole('group',{name:'可调用的执行端'}).first();
 // Every executor can lead, the API member included; only one that is signed out cannot.
 await expect(leaders.getByRole('radio')).toHaveCount(4);
 await expect(leaders.getByRole('radio',{name:/闲聊丙/})).toBeEnabled();
 await expect(leaders.getByRole('radio',{name:/离线丁/})).toBeDisabled();await expect(leaders.getByRole('radio',{name:/离线丁/})).toHaveAttribute('title','执行端未登录或不可用');
 // Each option is just the avatar and the name; the executor stays out of the way.
 await expect(leaders.locator('small')).toHaveCount(0);await expect(leaders.getByRole('radio',{name:/指挥甲/})).not.toContainText('Codex');
 await expect(leaders.getByRole('radio',{name:/指挥甲/})).toHaveAttribute('aria-checked','true');
 // The commander's own executor is not offered; a signed-out one is shown but disabled.
 await expect(executors.getByRole('button')).toHaveCount(3);await expect(executors.getByRole('button',{name:/DeepSeek/})).toBeEnabled();
 await expect(executors.getByRole('button',{name:/Codex/})).toHaveCount(0);
 await expect(executors.getByRole('button',{name:/DSH/})).toBeDisabled();
 const start=page.getByRole('button',{name:'开始合作',exact:true});
 await expect(start).toBeDisabled();
 await executors.getByRole('button',{name:/Claude/}).click();
 await expect(executors.getByRole('button',{name:/Claude/})).toHaveAttribute('aria-pressed','true');
 await page.getByRole('textbox').fill('文档整理');
 await page.waitForTimeout(300);
 await page.screenshot({path:path.join(shots,'collab-page.png')});
 await start.click();
 await expect.poll(()=>page.evaluate(()=>window.collabCalls.find(c=>c.method==='collab.start')?.params)).toEqual({memberId:'m-lead',executors:['claude'],title:'文档整理'});
 // Starting stays on this page and opens the conversation with the commander alone, not its desk.
 await expect(page.getByRole('main',{name:'合作对话'})).toBeVisible();await expect(page.getByRole('status')).toContainText('正在打开和总指挥的对话');
 assert.ok(await page.evaluate(()=>!window.collabCalls.some(c=>['desk.open','desk.switchFolder','room.select'].includes(c.method))),'the desk is never touched');
 await page.getByRole('button',{name:'合作列表'}).click();await expect(page.getByRole('heading',{name:'合作',exact:true})).toBeVisible();
 // Switching the commander to Claude's member offers Codex instead.
 await leaders.getByRole('radio',{name:/助手乙/}).click();
 await expect(executors.getByRole('button',{name:/Codex/})).toBeVisible();await expect(executors.getByRole('button',{name:/Claude/})).toHaveCount(0);
 // The record lists the collaboration with its workers; executors are adjusted in place, keeping at least one.
 const row=page.locator('.collab-row');await expect(row).toHaveCount(1);
 await expect(row).toContainText('接口重构合作');await expect(row).toContainText('总指挥：指挥甲');await expect(row).toContainText('1 个子代理运行中');
 await row.getByRole('button',{name:'DSH（未登录）'}).click();
 await expect.poll(()=>page.evaluate(()=>window.collabCalls.find(c=>c.method==='session.subagentExecutors')?.params)).toEqual({sessionId:'s-collab',executors:['claude']});
 // Opening a record makes its topic current in the commander's desk before showing the conversation.
 const transitions=await page.evaluate(()=>['.collab-option','.collab-chip','.collab-row-main'].map(selector=>getComputedStyle(document.querySelector(selector)).transitionDuration));
 for(const value of transitions)assert.ok(value.split(',').every(part=>parseFloat(part)>0),`transition ${value}`);
 await row.locator('.collab-row-main').click();
 await expect(page.getByRole('main',{name:'合作对话'})).toBeVisible();
 // The conversation opens in the commander's 合作 room; the desk is never asked to change topic or folder.
 await expect.poll(()=>page.evaluate(()=>window.collabCalls.find(c=>c.method==='collab.open')?.params)).toEqual({sessionId:'s-collab'});
 assert.ok(await page.evaluate(()=>!window.collabCalls.some(c=>['desk.open','desk.switchFolder','room.select'].includes(c.method))));
 await page.getByRole('button',{name:'合作列表'}).click();
 await page.goto(server.resolvedUrls.local[0]+'tests/ui/collab-fixture.html?empty');
 await expect(page.getByText('还没有合作。选好总指挥和执行端后开始第一次合作。')).toBeVisible();
 await page.emulateMedia({colorScheme:'dark'});await page.evaluate(()=>document.documentElement.dataset.theme='dark');await page.waitForTimeout(300);
 await page.screenshot({path:path.join(shots,'collab-page-empty-dark.png')});
 assert.deepEqual(errors,[]);
 console.log('collab smoke passed');
}finally{await browser.close();await server.close();}
