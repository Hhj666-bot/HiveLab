import assert from 'node:assert/strict';
import path from 'node:path';
import {mkdir} from 'node:fs/promises';
import {chromium,expect} from '@playwright/test';
import {createServer} from '../../scripts/ui-test-server.mjs';

const server=await createServer({server:{host:'127.0.0.1',port:0},logLevel:'error'});await server.listen();
const browser=await chromium.launch({channel:'msedge',headless:true});
const settled=page=>page.waitForFunction(()=>document.documentElement.dataset.panelMoving===undefined&&!document.querySelector('[data-drawer-moving]'));
try{
  const page=await browser.newPage({viewport:{width:1700,height:1000},colorScheme:'dark'}),errors=[];page.on('pageerror',error=>errors.push(error.message));page.setDefaultTimeout(10000);
  await page.goto(server.resolvedUrls.local[0]+'tests/ui/room-preview-fixture.html?sidebar&subagents');
  const cards=page.getByRole('region',{name:'子代理',exact:true}),dock=page.getByRole('complementary',{name:'工具栏',exact:true}),tasks=dock.locator('.tool-pane-tasks'),sheet=tasks.locator('.subagent-transcript');
  const first=cards.getByRole('button',{name:/子代理 #1：检索配置默认值，运行中/}),second=cards.getByRole('button',{name:/子代理 #2：阅读测试目录，已完成/});
  await expect(first).toContainText('调用：Grep');await expect(first).toContainText('fast-model · low');await expect(second).toContainText('共有 3 个冒烟测试');
  assert.notEqual(await first.evaluate(node=>getComputedStyle(node).animationDuration),'0s','cards fade in');
  await expect(dock).toHaveCount(0);
  // A card springs the tool sidebar in on 任务管理, with the subagent's details open over the tree.
  await second.click();
  await expect.poll(()=>page.evaluate(()=>!!document.querySelector('.tool-dock[data-drawer-moving]'))).toBe(true);
  await settled(page);await expect(second).toHaveAttribute('aria-pressed','true');
  await expect(dock.getByRole('tab',{name:'任务管理',exact:true})).toHaveAttribute('aria-selected','true');
  await expect(tasks.locator('.subagent-board-heading')).toContainText('任务管理 · 茶歇室');
  const badge=dock.getByRole('tab',{name:'任务管理',exact:true}).locator('.tool-tab-badge');await expect(badge).toHaveText('1');
  await expect(dock.getByRole('tab',{name:'任务管理',exact:true})).toHaveAttribute('title','当前对话有 1 个子代理在运行');
  await expect(sheet).toHaveClass(/open/);await expect(sheet.getByRole('tab')).toHaveCount(2);await expect(sheet.getByRole('tab',{name:/#2 阅读测试目录/})).toHaveAttribute('aria-selected','true');
  await expect(sheet).toContainText('列出 tests/ui 下的冒烟测试。');await expect(sheet.locator('.subagent-result')).toContainText('activity-smoke.mjs');await expect(sheet).toContainText('主代理已取回这个结果。');
  const chat=await page.locator('.preview-conversation').boundingBox(),side=await dock.boundingBox();assert.ok(chat.x+chat.width<=side.x+1,'conversation sits left of the tool sidebar');
  const sizes=await page.evaluate(()=>({result:parseFloat(getComputedStyle(document.querySelector('.subagent-result .markdown')).fontSize),chat:(()=>{const probe=document.createElement('div');probe.className='markdown';document.querySelector('.room-bubble').append(probe);const size=parseFloat(getComputedStyle(probe).fontSize);probe.remove();return size;})()}));
  assert.ok(sizes.result<sizes.chat,'result text is smaller than chat text: '+JSON.stringify(sizes));
  // The tree: one main-agent node with both subagents on its branch, each with a short description.
  // Narrow sidebar: the transcript takes the whole tab, solid, with a way back to the tree.
  await expect(tasks.locator('.subagent-board')).toHaveClass(/stacked/);await expect(tasks.locator('.subagent-board-main')).toBeHidden();
  // The transcript is a conversation: task, answer, then your follow-ups, with a box to continue.
  const chatLog=sheet.getByRole('log',{name:'与子代理 #2 的对话'});await expect(chatLog.locator('.subagent-msg.from-main')).toContainText('列出 tests/ui 下的冒烟测试。');
  const followUp=sheet.getByRole('textbox',{name:'继续和子代理对话'});await followUp.fill('再列一次');await followUp.press('Enter');
  await expect.poll(()=>page.evaluate(()=>window.testCalls.filter(call=>call.method==='subagent.reply').map(call=>[call.params.id,call.params.text]))).toEqual([['sb','再列一次']]);
  await expect(followUp).toHaveValue('');await expect(chatLog.locator('.subagent-msg.from-user')).toContainText('再列一次');
  await expect(chatLog.locator('.subagent-msg.from-sub').last()).toContainText('收到：再列一次');await expect(sheet.getByRole('button',{name:'发送',exact:true})).toBeVisible();
  await sheet.getByRole('button',{name:'返回树状图'}).click();await expect(sheet).not.toHaveClass(/open/);await expect(tasks.locator('.subagent-board-main')).toBeVisible();
  const root=tasks.locator('.subagent-node.root'),nodes=tasks.locator('.subagent-node.child');
  await expect(root).toHaveCount(1);await expect(root).toContainText('主代理');await expect(root).toContainText('2 个子代理 · 1 个运行中');
  await expect(nodes).toHaveCount(2);await expect(nodes.nth(0)).toContainText('调用：Grep');await expect(nodes.nth(1)).toContainText('共有 3 个冒烟测试');
  await expect(tasks.locator('.subagent-edges path:not(.folded)')).toHaveCount(2);
  await page.waitForTimeout(400);
  const rootBox=await root.boundingBox(),childBox=await nodes.nth(0).boundingBox();assert.ok(childBox.y>rootBox.y+rootBox.height,'subagents hang below their main agent');
  // Folding travels the subagents back along the branch, never an instant cut; unfolding brings them out again.
  const fold=root.getByRole('button',{name:/2 个子代理/});await expect(fold).toHaveAttribute('aria-expanded','true');
  assert.notEqual(await nodes.nth(0).evaluate(node=>getComputedStyle(node).transitionDuration),'0s');
  await fold.click();await expect(fold).toHaveAttribute('aria-expanded','false');await expect(nodes.nth(0)).toHaveClass(/folded/);await expect(tasks.locator('.subagent-edges path.folded')).toHaveCount(2);
  await expect.poll(async()=>(await nodes.nth(0).boundingBox()).y).toBeLessThan(childBox.y-20);
  await fold.click();await expect(nodes.nth(0)).not.toHaveClass(/folded/);await expect.poll(async()=>Math.round((await nodes.nth(0).boundingBox()).y)).toBe(Math.round(childBox.y));
  // 定位 scrolls the chat to the subagent's card and marks it; the main agent's 定位 finds the turn's cards.
  await page.locator('.room-messages,.preview-conversation').first().evaluate(node=>{for(const el of [node,...node.querySelectorAll('*')])if(el.scrollHeight>el.clientHeight+10)el.scrollTop=0;});
  // Level one: a node opens a solid 节点详情 card beside it; 查看转录 goes on to level two.
  const popover=tasks.getByRole('dialog',{name:'节点详情'});
  await nodes.nth(1).locator('.subagent-node-open').click();await expect(popover).toBeVisible();await expect(nodes.nth(1)).toHaveClass(/selected/);
  await expect(popover).toContainText('阅读测试目录');await expect(popover).toContainText('只读');await expect(popover).toContainText('已取回结果');
  const alpha=locator=>locator.evaluate(node=>{const c=document.createElement('canvas').getContext('2d');c.fillStyle=getComputedStyle(node).backgroundColor;c.fillRect(0,0,1,1);return c.getImageData(0,0,1,1).data[3]/255;});
  assert.equal(await alpha(popover),1,'the node card is solid');assert.equal(await popover.evaluate(node=>node.hasAttribute('data-liquid-surface')),false);
  await expect.poll(async()=>{const card=await popover.boundingBox(),node=await nodes.nth(1).boundingBox();return card.y>=node.y+node.height-1||card.x+card.width<=node.x+1||card.x>=node.x+node.width-1;},{message:'the card sits beside or below its node, not on it'}).toBe(true);
  // The wheel follows the pointer: over the node card it never pans the tree.
  await page.waitForTimeout(350);const beforeWheel=await root.boundingBox();await popover.hover();await page.mouse.wheel(0,300);await page.waitForTimeout(250);
  {const afterWheel=await root.boundingBox();assert.ok(Math.abs(afterWheel.x-beforeWheel.x)<1&&Math.abs(afterWheel.y-beforeWheel.y)<1,'the wheel over the node card leaves the tree where it is');}
  await page.keyboard.press('Escape');await expect(popover).toHaveCount(0);
  await nodes.nth(1).locator('.subagent-node-open').click();await popover.getByRole('button',{name:'查看转录'}).click();await expect(popover).toHaveCount(0);await expect(sheet).toHaveClass(/open/);await expect(sheet.getByRole('tab',{name:/#2/})).toHaveAttribute('aria-selected','true');
  await sheet.getByRole('button',{name:'返回树状图'}).click();await expect(sheet).not.toHaveClass(/open/);
  // Hover lights the whole card, not just its inner button.
  await tasks.getByRole('button',{name:'适应窗口',exact:true}).click();await page.waitForTimeout(350);
  await page.mouse.move(0,0);const restBg=await nodes.nth(0).evaluate(node=>getComputedStyle(node).backgroundColor);await nodes.nth(0).hover({position:{x:12,y:60}});
  await expect.poll(()=>nodes.nth(0).evaluate(node=>getComputedStyle(node).backgroundColor)).not.toBe(restBg);
  assert.equal(await nodes.nth(0).locator('.subagent-node-open').evaluate(node=>getComputedStyle(node).backgroundColor),'rgba(0, 0, 0, 0)','the inner button stays clear');await page.mouse.move(0,0);
  await nodes.nth(1).getByRole('button',{name:'在聊天中定位子代理 #2'}).click();await expect(second).toHaveClass(/focus-flash/);await expect(second).toBeInViewport();
  await root.getByRole('button',{name:'在聊天中定位这一轮'}).click();await expect(cards).toHaveClass(/focus-flash/);
  // Zoom with the buttons and Ctrl + wheel; dragging the field pans; the fit button brings the tree back.
  const zoomValue=tasks.locator('.subagent-zoom-value'),startZoom=parseInt(await zoomValue.textContent());
  await tasks.getByRole('button',{name:'放大',exact:true}).click();await expect.poll(async()=>parseInt(await zoomValue.textContent())).toBeGreaterThan(startZoom);
  const zoomed=parseInt(await zoomValue.textContent());
  const canvasBox=await tasks.locator('.subagent-canvas').boundingBox();await tasks.locator('.subagent-canvas').evaluate((node,[x,y])=>node.dispatchEvent(new WheelEvent('wheel',{deltaY:400,ctrlKey:true,clientX:x,clientY:y,bubbles:true,cancelable:true})),[canvasBox.x+40,canvasBox.y+canvasBox.height-60]);
  await expect.poll(async()=>parseInt(await zoomValue.textContent())).toBeLessThan(zoomed);
  await page.waitForTimeout(300);
  const grip=await page.evaluate(box=>{for(const [fx,fy] of [[.1,.9],[.9,.08],[.1,.1],[.5,.95],[.9,.5]]){const x=box.x+box.width*fx,y=box.y+box.height*fy;if(document.elementFromPoint(x,y)?.classList.contains('subagent-canvas'))return {x,y};}return null;},canvasBox);assert.ok(grip,'an empty spot on the field');
  const before=await root.boundingBox();await page.mouse.move(grip.x,grip.y);await page.mouse.down();await page.mouse.move(grip.x+60,grip.y+20,{steps:4});await page.mouse.up();
  const moved=await root.boundingBox();assert.ok(Math.abs(moved.x-before.x-60)<3,'dragging the field pans the tree');
  for(let i=0;i<4;i++)await tasks.getByRole('button',{name:'放大',exact:true}).click();
  const minimap=tasks.getByRole('img',{name:/小地图/});await expect(minimap).toBeVisible();await expect(minimap.locator('rect')).toHaveCount(4);
  const miniBox=await minimap.boundingBox(),beforeJump=await root.boundingBox();await page.mouse.click(miniBox.x+miniBox.width-8,miniBox.y+miniBox.height-8);
  await expect.poll(async()=>Math.round((await root.boundingBox()).x)).not.toBe(Math.round(beforeJump.x));
  await tasks.getByRole('button',{name:'适应窗口',exact:true}).click();
  // A file brings 文件预览 forward; 任务管理 stays a tab.
  await page.locator('.generated-file').filter({hasText:'测试说明.md'}).click();
  await expect(dock.getByRole('heading',{name:'内置预览标题'})).toBeVisible();
  await expect(dock.getByRole('tab',{name:'文件预览',exact:true})).toHaveAttribute('aria-selected','true');
  // The list filters by state and opens a subagent; stopping a running one reaches its card.
  await dock.getByRole('tab',{name:'任务管理',exact:true}).click();await expect(tasks.locator('.subagent-board-row')).toHaveCount(2);
  await tasks.getByRole('radio',{name:/运行中/}).click();await expect(tasks.locator('.subagent-board-row')).toHaveCount(1);await expect(nodes.nth(1)).toHaveClass(/dim/);
  await tasks.locator('.subagent-board-row').first().click();await expect(sheet).toHaveClass(/open/);await expect(sheet.locator('.subagent-process')).toContainText('调用：Grep');
  await sheet.getByRole('button',{name:'停止',exact:true}).click();await expect(sheet.locator('.subagent-sidebar-title')).toContainText('已停止');
  await expect(cards.getByRole('button',{name:/子代理 #1：检索配置默认值，已停止/})).toBeVisible();
  assert.deepEqual(await page.evaluate(()=>window.testCalls.filter(call=>call.method==='subagent.stop').map(call=>call.params.id)),['sa']);
  await sheet.getByRole('tab',{name:/#1/}).focus();await page.keyboard.press('Escape');await expect(sheet).not.toHaveClass(/open/);await tasks.getByRole('radio',{name:/全部/}).click();
  // Wide sidebar: the transcript sits in its own column beside the tree, nothing overlaps.
  await dock.getByRole('button',{name:'最大化工具栏'}).click();await expect(tasks.locator('.subagent-board')).toHaveClass(/split/);
  await tasks.locator('.subagent-board-row').first().click();await expect(sheet).toHaveClass(/open/);await expect.poll(async()=>(await sheet.boundingBox()).width).toBeGreaterThan(330);
  await expect.poll(async()=>{const tree=await tasks.locator('.subagent-canvas').boundingBox(),column=await sheet.boundingBox();return tree.x+tree.width<=column.x+1&&tree.width>200;},{message:'tree and transcript sit side by side'}).toBe(true);await expect(tasks.locator('.subagent-board-main')).toBeVisible();
  await sheet.getByRole('button',{name:'关闭转录'}).click();await expect(sheet).not.toHaveClass(/open/);await dock.getByRole('button',{name:'还原工具栏宽度'}).click();
  await page.evaluate(()=>window.fixtureFinishAgent());await expect(cards.getByRole('button',{name:/子代理 #1：检索配置默认值，已完成/})).toContainText('默认值为 2');
  // Collapsing keeps the tabs; the dock leaves with motion.
  await dock.getByRole('button',{name:'隐藏工具栏'}).click();
  await expect.poll(()=>page.evaluate(()=>!!document.querySelector('.tool-dock[data-drawer-moving]'))).toBe(true);
  await expect(dock).toHaveCount(0);await settled(page);
  // Liquid glass: cards share the reply optics, the panel shares the file preview's backing layer.
  await page.goto(server.resolvedUrls.local[0]+'tests/ui/room-preview-fixture.html?sidebar&glass&subagents');
  await expect(page.locator('html')).toHaveAttribute('data-liquid-glass','true');
  const glassCard=cards.getByRole('button',{name:/子代理 #2/});await expect(glassCard).toBeVisible();
  const cardGlass=await glassCard.evaluate(node=>{const s=getComputedStyle(node);return {filter:s.backdropFilter,background:s.backgroundColor};});
  assert.notEqual(cardGlass.filter,'none','card is glass');assert.notEqual(cardGlass.background,'rgb(255, 253, 249)','card is not an opaque white block');
  await glassCard.click();await settled(page);
  const panelGlass=await dock.evaluate(node=>({own:getComputedStyle(node).backgroundColor,backing:getComputedStyle(node,'::before').backdropFilter}));
  assert.equal(panelGlass.own,'rgba(0, 0, 0, 0)');assert.equal(await dock.evaluate(node=>{const c=document.createElement('canvas').getContext('2d');c.fillStyle=getComputedStyle(node,'::before').backgroundColor;c.fillRect(0,0,1,1);return Math.round(c.getImageData(0,0,1,1).data[3]/255*100);}),60,'the 右侧栏 backing follows its default 40% transparency');assert.notEqual(panelGlass.backing,'none','panel has the glass backing layer');
  await page.locator('.generated-file').filter({hasText:'测试说明.md'}).click();await settled(page);await page.mouse.move(20,20);
  const folder=path.resolve('tests/ui/results');await mkdir(folder,{recursive:true});await page.screenshot({path:path.join(folder,'subagents-glass.png')});
  for(const width of [1100,800,580]){await page.setViewportSize({width,height:800});await settled(page);assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));const box=await dock.boundingBox();assert.ok(box.x>=0&&box.x+box.width<=width+1,`panel fits at ${width}px`);}
  assert.deepEqual(errors,[]);
  console.log('PASS: subagent cards; 任务管理 scoped to the conversation; tree with main agent and described subagents; animated fold/unfold; button, Ctrl+wheel zoom and drag pan; node card then transcript (stacked when narrow, side by side when wide); whole-card hover; running badge on the tab; 定位 to the chat card and the turn; minimap jump; conversation you can continue; wheel over the node card; 右侧栏 transparency; state filter; stop; Escape; live updates; liquid glass; narrow widths');
}finally{await browser.close();await server.close();}
