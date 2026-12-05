import test from 'node:test';
import assert from 'node:assert/strict';
import {productionEditor,ready,state} from './editor-browser-fixture.mjs';
import {placeRing} from '../public/modules/edit-commands.mjs';

const ghost='#placement-preview g';
const tool=name=>'[data-tool="'+name+'"]';
async function open(page,graph){
  assert.equal(await page.evaluate(graph=>window.nivramDocument.openProject({...window.nivramDocument.getSnapshot().document,graph}),graph),true);
  await ready(page);
}
function pentagon(){
  let serial=0;
  const graph=placeRing({atoms:[],bonds:[]},{position:{x:0,y:0},type:'5',makeId:p=>p+(++serial)}).graph;
  // Vertex zero is at the top, as in the private reference.
  for(const a of graph.atoms)[a.x,a.y]=[-a.y,a.x];
  return graph;
}
async function layout(page){
  return page.evaluate(async()=>{
    const {document:{graph,style}}=window.nivramDocument.getSnapshot();
    const {requestRender}=await import('/modules/render-contract.mjs');
    const {scene}=await requestRender('render',{graph,style},{revision:0,token:document.querySelector('meta[name=nivram-token]').content});
    const matrix=document.querySelector('#canvas').getScreenCTM();
    const screen=(x,y)=>{const p=new DOMPoint(+x,+y).matrixTransform(matrix);return [p.x,p.y];};
    return {transform:scene.transform,atoms:scene.positions.map(a=>({id:a.id,xy:screen(a.x,a.y)})),
      ghost:Array.from(document.querySelectorAll('#placement-preview g'),g=>({
        a:screen(g.dataset.x1,g.dataset.y1),b:screen(g.dataset.x2,g.dataset.y2),order:+g.dataset.order,shared:g.dataset.shared==='true',
        world:[(+g.dataset.x2-scene.transform.x0)/scene.transform.xScale,(+g.dataset.y2-scene.transform.y0)/scene.transform.yScale]
      }))};
  });
}
async function count(page,n){
  await page.waitForFunction(n=>document.querySelectorAll('#placement-preview g').length===n,n);
}
async function choose(page,name,label){
  await page.locator(tool(name)).press('ArrowDown');
  await page.getByRole('menuitemradio',{name:label,exact:true}).click();
}
const close=(a,b,t=1e-8)=>assert.ok(Math.abs(a-b)<t,`${a} vs ${b}`);
const match=(a,b,t)=>a.forEach((x,i)=>close(x,b[i],t));
async function capture(page,name){
  if(process.env.NIVRAM_PLACEMENT_EVIDENCE)await page.screenshot({path:process.env.NIVRAM_PLACEMENT_EVIDENCE+'/'+name+'.png'});
}
for(const dpr of [1,1.25])test('automatic placement, ghost parity, undo and shortcuts at '+dpr,{timeout:150000},async t=>{
  const page=await productionEditor(t,{viewport:{width:874,height:598},deviceScaleFactor:dpr});
  const graph=pentagon();await open(page,graph);
  await page.click(tool('bond'));
  await page.click('#zoom-out');
  const top=(await layout(page)).atoms[0].xy;
  await page.mouse.move(...top);await page.keyboard.down('Alt');await page.mouse.down();
  await page.mouse.move(top[0]+19,top[1]+18,{steps:4});await page.mouse.up();await page.keyboard.up('Alt');
  const p=(await layout(page)).atoms[0].xy,before=await state(page);
  await page.mouse.move(...p);await count(page,1);
  assert.ok(await page.locator('#placement-preview g path').count()>0,'the proposed bond must be painted');
  const [g]=(await layout(page)).ghost;
  match(g.a,p,.5);close(g.a[0],g.b[0],.5);assert.ok(g.b[1]<g.a[1]);
  await capture(page,'methyl-ghost-'+dpr);
  await page.keyboard.down('Shift');await count(page,1);await page.keyboard.up('Shift');
  assert.deepEqual(await state(page),before);
  await page.mouse.click(...p);await ready(page);
  const clicked=(await state(page)).document.graph;
  assert.equal(clicked.atoms.length,6);
  match([clicked.atoms.at(-1).x,clicked.atoms.at(-1).y],g.world);
  match((await layout(page)).atoms.at(-1).xy,g.b,.5);
  await capture(page,'methyl-committed-'+dpr);
  await page.keyboard.press('Control+z');await ready(page);
  assert.deepEqual((await state(page)).document.graph,before.document.graph);
  await page.keyboard.press('Control+y');await ready(page);
  assert.deepEqual((await state(page)).document.graph,clicked);
  await page.keyboard.press('Control+z');await ready(page);
  await page.mouse.move(...(await layout(page)).atoms[0].xy);
  await page.keyboard.down('1');await ready(page);await page.keyboard.down('1');await page.keyboard.up('1');await ready(page);
  const keyed=(await state(page)).document.graph;
  assert.equal(keyed.atoms.length,6);match([keyed.atoms.at(-1).x,keyed.atoms.at(-1).y],g.world);
  await page.keyboard.press('Control+z');await ready(page);
  await page.mouse.move(...(await layout(page)).atoms[0].xy);await count(page,1);
  await page.keyboard.press('2');await ready(page);
  const double=(await state(page)).document.graph;
  assert.equal(double.bonds.at(-1).order,2);match([double.atoms.at(-1).x,double.atoms.at(-1).y],g.world);
  assert.equal(await page.getAttribute(tool('bond'),'data-choice'),'1');
  await page.keyboard.press('Control+z');await ready(page);
  await page.mouse.move(...(await layout(page)).atoms[0].xy);
  const original=await state(page);
  await page.keyboard.press('3');await ready(page);
  assert.deepEqual(await state(page),original,'pentavalent carbon must be rejected');
  await page.mouse.move(1,1);await count(page,0);
  await page.click(tool('select'));await page.locator('#canvas').focus();
  await page.keyboard.press('Control+a');
  await capture(page,'selected-'+dpr);
  await page.click('#theme-toggle');await capture(page,'selected-dark-'+dpr);
  await page.locator('#canvas').press('Escape');
  assert.equal(await page.locator('#selection circle').count(),0);
});
test('hold, cancellation, keyboard choices and remembered tool icons',{timeout:120000},async t=>{
  const page=await productionEditor(t,{viewport:{width:874,height:598},deviceScaleFactor:1.25});
  const ring=page.locator(tool('ring')),bond=page.locator(tool('bond')),menu=page.locator('#drawing-choices');
  await bond.click();assert.equal(await bond.getAttribute('aria-pressed'),'true');
  await ring.hover();await page.mouse.down();await menu.waitFor();await page.mouse.up();
  assert.equal(await bond.getAttribute('aria-pressed'),'true');
  await capture(page,'ring-menu');await page.keyboard.press('Escape');
  assert.equal(await ring.evaluate(b=>b===document.activeElement),true);
  await ring.press('ArrowDown');await page.keyboard.press('ArrowDown');await page.keyboard.press('ArrowDown');await page.keyboard.press('Enter');
  assert.equal(await ring.getAttribute('data-choice'),'5');
  await choose(page,'bond','Triple');await ring.click();await bond.press('Space');
  assert.equal(await bond.getAttribute('data-choice'),'3');assert.equal(await bond.getAttribute('aria-pressed'),'true');
  assert.equal(await bond.locator('svg path').count(),3);
  await ring.hover();await page.mouse.down();const box=await ring.boundingBox();
  await page.mouse.move(box.x+box.width+25,box.y);await page.mouse.up();
  assert.equal(await menu.isVisible(),false);assert.equal(await bond.getAttribute('aria-pressed'),'true');
  await ring.hover();await page.mouse.down();await page.keyboard.press('Escape');await page.mouse.up();
  assert.equal(await menu.isVisible(),false);assert.equal(await bond.getAttribute('aria-pressed'),'true');
});
test('stationary Shift mirrors a pentagon and fused side, ghost stays outside history and artwork',{timeout:150000},async t=>{
  const page=await productionEditor(t,{viewport:{width:1120,height:700},deviceScaleFactor:1.25});
  const g=pentagon();g.atoms=g.atoms.slice(0,2);g.bonds=g.bonds.slice(0,1);
  await open(page,g);await choose(page,'ring','5-membered');
  const original=await state(page),[a,b]=(await layout(page)).atoms.map(p=>p.xy);
  await page.mouse.move(...a);await count(page,5);
  const first=(await layout(page)).ghost;
  await page.keyboard.down('Shift');
  await page.waitForFunction(x=>{const p=document.querySelector('#placement-preview g');return p&&Math.abs(new DOMPoint(+p.dataset.x2,+p.dataset.y2).matrixTransform(document.querySelector('#canvas').getScreenCTM()).x-x)>1;},first[0].b[0]);
  const other=(await layout(page)).ghost;
  assert.notDeepEqual(first,other);await page.keyboard.up('Shift');
  const mid=a.map((v,i)=>(v+b[i])/2);
  await page.mouse.move(...mid);await page.waitForSelector('#placement-preview g[data-shared=true]',{state:'attached'});
  const fused=(await layout(page)).ghost;assert.equal(fused.length,5);
  await page.keyboard.down('Shift');
  await page.waitForFunction(x=>{const p=document.querySelector('#placement-preview g[data-shared=false]');return p&&Math.abs(new DOMPoint(+p.dataset.x2,+p.dataset.y2).matrixTransform(document.querySelector('#canvas').getScreenCTM()).x-x)>1;},fused[1].b[0]);
  const flipped=(await layout(page)).ghost;
  assert.deepEqual(await state(page),original);
  assert.equal(await page.locator('#drawing #placement-preview').count(),0);
  await capture(page,'fused-shift');
  await page.mouse.click(...mid);await page.keyboard.up('Shift');await ready(page);
  const result=(await state(page)).document.graph;
  assert.equal(result.atoms.length,5);
  result.atoms.slice(2).forEach((p,i)=>match([p.x,p.y],flipped[i+1].world));
  await page.keyboard.press('Control+z');await ready(page);
  assert.deepEqual((await state(page)).document.graph,original.document.graph);
});

test('preview requests are bounded, stale replies cannot paint, and SVG export ignores ghosts',{timeout:150000},async t=>{
  const page=await productionEditor(t,{viewport:{width:874,height:598},deviceScaleFactor:1.25});
  await open(page,pentagon());
  const source=await state(page);
  async function artwork(){
    const pending=page.waitForEvent('download');
    await page.locator('#export-svg-button').evaluate(button=>button.click());
    const stream=await (await pending).createReadStream(),chunks=[];
    for await(const chunk of stream)chunks.push(chunk);
    const ids=new Map();
    return Buffer.concat(chunks).toString().replace(/nivram-bond-[0-9a-f]{32}-\d+/g,id=>{
      if(!ids.has(id))ids.set(id,'gradient-'+ids.size);
      return ids.get(id);
    });
  }
  const plain=await artwork();
  await page.click(tool('bond'));
  const [a,b]=(await layout(page)).atoms.map(p=>p.xy);
  let requests=0,release,started;
  const gate=new Promise(r=>{release=r;}),first=new Promise(r=>{started=r;});
  await page.route('**/api/render',async route=>{
    if(++requests===1){started();await gate;}
    await route.continue().catch(()=>{});
  });
  try{
    await page.mouse.move(...a);await first;
    await page.mouse.move(...b);await count(page,1);
  }finally{release();}
  for(let i=0;i<24;i++)await page.mouse.move(b[0]+i%3,b[1]);
  await page.waitForTimeout(150);
  assert.equal(requests,2,'stationary anchor must reuse the validated preview');
  const start=await page.locator(ghost).evaluate(g=>{
    const p=new DOMPoint(+g.dataset.x1,+g.dataset.y1).matrixTransform(document.querySelector('#canvas').getScreenCTM());
    return [p.x,p.y];
  });
  const current=await layout(page);
  match(start,current.atoms[1].xy,.5);
  assert.deepEqual(await state(page),source);
  assert.equal(await artwork(),plain);
  await page.mouse.move(...a);await count(page,1);
  await page.keyboard.press('Escape');await count(page,0);
  assert.deepEqual(await state(page),source);
  await choose(page,'ring','5-membered');
  await page.mouse.move(...(await layout(page)).atoms[0].xy);await count(page,5);
  await page.mouse.down();await page.keyboard.press('Escape');await page.mouse.up();
  assert.deepEqual(await state(page),source,'cancelled ring must not commit');
});
