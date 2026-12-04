import test from 'node:test';
import assert from 'node:assert/strict';
import {productionEditor,state as snapshot} from './editor-browser-fixture.mjs';

const project={schema:'nivram/1',graph:{
  atoms:[{id:'c',symbol:'C',x:0,y:0,isotope:13},{id:'o',symbol:'O',x:1.5,y:0,charge:-1},
    {id:'na',symbol:'Na',x:4,y:1,charge:1}],
  bonds:[{id:'co',begin:'c',end:'o',order:1}]
}};
// Use isolated DataTransfer objects to leave the system clipboard alone.
async function transfer(page,type,text=''){
  return page.evaluate(({type,text})=>{
    const data=new DataTransfer();
    if(text)data.setData('text/plain',text);
    const event=new ClipboardEvent(type,{clipboardData:data,bubbles:true,cancelable:true});
    document.activeElement.dispatchEvent(event);
    return {handled:event.defaultPrevented,text:data.getData('text/plain')};
  },{type,text});
}
async function waitForAtoms(page,count){
  await page.waitForFunction(n=>!document.body.classList.contains('busy')&&
    window.nivramDocument.getSnapshot().document.graph.atoms.length===n,count);
}
async function editor(t){
  const page=await productionEditor(t,{viewport:{width:1100,height:740},deviceScaleFactor:1.25});
  await page.locator('#canvas').focus();
  return page;
}

test('Select all, copy, paste, undo and validation use the real local document and renderer',async t=>{
  const page=await editor(t),other=await editor(t);
  const empty=await snapshot(page);
  await page.keyboard.press('Control+a');
  assert.deepEqual(await snapshot(page),empty);
  assert.equal(await page.evaluate(()=>String(getSelection())), '');
  assert(await page.evaluate(p=>window.nivramDocument.openProject(p),project));
  const original=await snapshot(page);
  const canvas=page.locator('#canvas');
  await canvas.click({position:{x:12,y:12}});
  await page.keyboard.press('Control+a');
  assert.equal(await page.locator('#selection circle').count(),3);
  assert.equal(await page.locator('#selection line').count(),1);
  assert.match(await page.locator('#atom-info').textContent(),/3 atoms, 1 bond/);
  assert.deepEqual(await snapshot(page),original);
  assert.equal(await page.evaluate(()=>String(getSelection())), '');
  const copied=await transfer(page,'copy');
  assert(copied.handled);
  assert.deepEqual(JSON.parse(copied.text).graph,original.document.graph);
  assert.deepEqual(await snapshot(page),original);
  for(const count of [6,9]){
    assert((await transfer(page,'paste',copied.text)).handled);
    await waitForAtoms(page,count);
    const current=await snapshot(page);
    assert.equal(current.revision,original.revision+count/3-1);
    assert(current.dirty);
    assert.equal(new Set(current.document.graph.atoms.map(a=>a.id)).size,count);
    assert.equal(await page.locator('#selection circle').count(),3);
    assert.equal(await page.locator('#selection line').count(),1);
  }
  const twice=await snapshot(page);
  const again=await transfer(page,'copy');
  assert.deepEqual(JSON.parse(again.text).graph.atoms,twice.document.graph.atoms.slice(-3));
  assert((await transfer(other,'paste',again.text)).handled);
  await waitForAtoms(other,3);
  const second=(await snapshot(other)).document.graph;
  assert.equal(second.atoms[0].isotope,13);
  assert.equal(second.atoms[1].charge,-1);
  assert.equal(second.bonds[0].end,second.atoms[1].id);
  await page.keyboard.press('Control+z');await waitForAtoms(page,6);
  await page.keyboard.press('Control+z');await waitForAtoms(page,3);
  assert.deepEqual((await snapshot(page)).document,original.document);
  const beforeBad=await snapshot(page);
  await transfer(page,'paste','{bad');
  assert.deepEqual(await snapshot(page),beforeBad);
  const invalid=structuredClone(project);
  invalid.graph.atoms[0].symbol='H';
  invalid.graph.bonds[0].order=3;
  const rejected=page.waitForResponse(r=>r.url().endsWith('/api/render'));
  await transfer(page,'paste',JSON.stringify(invalid));
  assert(!(await rejected).ok());
  await waitForAtoms(page,3);
  assert.deepEqual(await snapshot(page),beforeBad);
  await page.keyboard.press('Control+y');await waitForAtoms(page,6);
  await page.keyboard.press('Control+y');await waitForAtoms(page,9);
  assert.deepEqual((await snapshot(page)).document,twice.document);

  await page.evaluate(()=>document.getElementById('import-button').click());
  const input=page.locator('#structure-input');
  await input.fill('CCO');await page.keyboard.press('Control+a');
  assert.equal(await input.evaluate(e=>e.selectionEnd-e.selectionStart),3);
  assert(!(await transfer(page,'copy')).handled);
  assert(!(await transfer(page,'paste',copied.text)).handled);
  await page.keyboard.press('Escape');
  await page.evaluate(()=>{
    const field=document.createElement('div');
    field.contentEditable='true';field.textContent='editable';document.body.append(field);field.focus();
  });
  await page.keyboard.press('Control+a');
  assert.equal(await page.evaluate(()=>String(getSelection())), 'editable');
  assert(!(await transfer(page,'copy')).handled);
  await page.evaluate(()=>document.activeElement.remove());
  await page.evaluate(()=>document.getElementById('supplied-3d-open').click());
  await page.locator('#supplied-3d-scene').focus();
  assert(!(await transfer(page,'paste',copied.text)).handled);
  await page.keyboard.press('Escape');
  assert.deepEqual((await snapshot(page)).document,twice.document);
});

test('Edit actions handle permission denial, delayed clipboard reads and MOL import',async t=>{
  const page=await editor(t);
  const click=id=>page.evaluate(id=>document.getElementById(id).click(),id);
  await page.evaluate(p=>window.nivramDocument.openProject(p),project);
  await click('select-all-button');
  const initial=await snapshot(page);
  await page.evaluate(()=>Object.defineProperty(navigator,'clipboard',{value:{
    async readText(){throw new Error('denied');},async writeText(){throw new Error('denied');}
  }}));
  await click('copy-structure-button');
  assert.match(await page.locator('#toast').textContent(),/Ctrl\+C/);
  await click('paste-structure-button');
  assert.match(await page.locator('#toast').textContent(),/Ctrl\+V/);
  assert.deepEqual(await snapshot(page),initial);
  await page.evaluate(()=>{navigator.clipboard.readText=()=>new Promise(resolve=>window.finishRead=resolve);});
  await click('paste-structure-button');
  await page.keyboard.press('Escape');
  await page.evaluate(p=>window.finishRead(JSON.stringify(p)),project);
  assert.deepEqual(await snapshot(page),initial);
  const mol=['methanol','  nivraM','','  2  1  0  0  0  0            999 V2000',
    '    0.0000    0.0000    0.0000 C   0  0  0  0  0  0  0  0  0  0  0  0',
    '    1.5000    0.0000    0.0000 O   0  0  0  0  0  0  0  0  0  0  0  0',
    '  1  2  1  0  0  0  0','M  END',''].join('\n');
  await page.locator('#canvas').focus();
  await transfer(page,'paste',mol+mol);
  assert.match(await page.locator('#toast').textContent(),/one complete/);
  assert.deepEqual(await snapshot(page),initial);
  await page.evaluate(text=>{navigator.clipboard.readText=async()=>text;},mol);
  await click('paste-structure-button');await waitForAtoms(page,5);
  assert.equal((await snapshot(page)).revision,initial.revision+1);
  await page.keyboard.press('Control+z');await waitForAtoms(page,3);
  assert.deepEqual((await snapshot(page)).document,initial.document);
  await page.evaluate(()=>{navigator.clipboard.writeText=async text=>{window.copiedMol=text;};});
  await click('select-all-button');
  await click('copy-mol-button');
  await page.waitForFunction(()=>!document.body.classList.contains('busy'));
  // RDKit fixes Na's implicit hydrogen flag when reading the MOL. Refuse
  // that loss, then check a source whose flag already matches the format.
  assert.match(await page.locator('#toast').textContent(),/MOL would change/);
  assert.equal(await page.evaluate(()=>window.copiedMol),undefined);
  const representable=structuredClone(project);
  representable.graph.atoms[2].noImplicit=true;
  assert(await page.evaluate(p=>window.nivramDocument.openProject(p),representable));
  await click('select-all-button');
  await click('copy-mol-button');
  await page.waitForFunction(()=>!document.body.classList.contains('busy'));
  const exported=await page.evaluate(()=>window.copiedMol);
  assert.match(exported??'',/V3000/,await page.locator('#toast').textContent());
  await transfer(page,'paste',exported);
  await waitForAtoms(page,6);
  assert.equal((await snapshot(page)).document.graph.atoms[3].isotope,13);
});

test('desktop menus, inspector, drawing focus and compact layout stay keyboard accessible',async t=>{
  const page=await editor(t);
  await page.evaluate(p=>window.nivramDocument.openProject(p),project);
  const summary=page.locator('.command-menu summary').filter({hasText:'Edit'});
  await summary.focus();
  await page.keyboard.press('Enter');
  await page.keyboard.press('Tab');
  assert.equal(await page.evaluate(()=>document.activeElement.id),'select-all-button');
  await page.keyboard.press('Enter');
  assert.equal(await page.locator('#selection circle').count(),3);
  assert.equal(await page.evaluate(()=>document.activeElement.id),'canvas');
  assert.equal(await page.locator('.command-menu[open]').count(),0);
  await page.evaluate(()=>Object.defineProperty(navigator,'clipboard',{value:{
    async writeText(text){this.text=text;},async readText(){return this.text;}
  }}));
  await summary.click();await page.locator('#copy-structure-button').click();
  await summary.click();await page.locator('#paste-structure-button').click();
  await waitForAtoms(page,6);
  await summary.click();await page.keyboard.press('Escape');
  assert(await summary.evaluate(e=>document.activeElement===e));
  assert.equal(await page.locator('#selection circle').count(),3);
  const inspector=page.locator('#inspector'),toggle=page.locator('#toggle-inspector');
  const expandedWidth=(await page.locator('#canvas').boundingBox()).width;
  await toggle.click();
  assert(await inspector.isHidden());
  assert((await page.locator('#canvas').boundingBox()).width>expandedWidth);
  await page.locator('a[href="#keyboard-summary"]').focus();
  await page.keyboard.press('Enter');
  assert(await inspector.isVisible());
  assert.equal(await page.evaluate(()=>document.activeElement.id),'keyboard-summary');
  for(const [width,height] of [[1280,800],[874,598],[640,540],[400,600]]){
    await page.setViewportSize({width,height});
    const geometry=await page.evaluate(()=>{
      const canvas=document.getElementById('canvas').getBoundingClientRect();
      const tools=document.querySelector('.canvas-bottom').getBoundingClientRect();
      const panel=document.getElementById('inspector').getBoundingClientRect();
      return {overflow:document.documentElement.scrollWidth-innerWidth,height:canvas.height,
        clear:tools.top>=canvas.bottom-1&&(panel.left>=canvas.right-1||panel.top>=canvas.bottom-1)};
    });
    assert(geometry.overflow<=1&&geometry.height>=120&&geometry.clear,JSON.stringify({width,...geometry}));
  }
});
