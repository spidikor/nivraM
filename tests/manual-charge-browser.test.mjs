import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {productionEditor,ready,state,choose} from './editor-browser-fixture.mjs';

async function importStructure(page,source){
  await page.locator('#import-button').click();
  await page.locator('#structure-input').fill(source);
  await page.locator('#load-structure').click();
  await page.locator('#import-dialog').waitFor({state:'hidden'});
  await ready(page);
}

async function atomPoint(page,id){
  if(!await page.locator('#keyboard-editor').evaluate(el=>el.open))await page.locator('#keyboard-summary').click();
  await choose(page,'keyboard-target','atom:'+id);
  return page.evaluate(()=>{
    const circle=document.querySelector('#keyboard-target-overlay circle');
    const matrix=document.querySelector('#canvas').getScreenCTM();
    const point=new DOMPoint(+circle.getAttribute('cx'),+circle.getAttribute('cy')).matrixTransform(matrix);
    return {x:point.x,y:point.y};
  });
}

async function expectCharge(page,before,id,charge){
  const document=structuredClone(before.document);
  document.graph.atoms.find(atom=>atom.id===id).charge=charge;
  await page.waitForFunction(revision=>window.nivramDocument.getSnapshot().revision>revision,before.revision);
  await ready(page);
  const after=await state(page);
  assert.equal(after.revision,before.revision+1);
  assert.deepEqual(after.document,document,'Only the target formal charge may change.');
  return after;
}

async function emptyPoint(page){
  const {x,y}=await page.locator('#canvas').boundingBox();
  return {x:x+25,y:y+25};
}

async function downloadBytes(page,selector,extension){
  const [download]=await Promise.all([page.waitForEvent('download'),page.locator(selector).click()]);
  assert.ok(download.suggestedFilename().endsWith(extension));
  const stream=await download.createReadStream();
  const chunks=[];
  for await(const chunk of stream)chunks.push(chunk);
  assert.equal(await download.failure(),null);
  await ready(page);
  return Buffer.concat(chunks);
}

// This records normal DOM dispatch and default prevention for key variants
// that a physical key cannot send on the test host's keyboard layout.
async function syntheticKey(page,options){
  const consumed=await page.locator('#canvas').evaluate((el,options)=>{
    return !el.dispatchEvent(new KeyboardEvent('keydown',{bubbles:true,cancelable:true,...options}));
  },options);
  await ready(page);
  return consumed;
}

test('persistent charge tools hit an unlabeled carbon and preserve selection, other properties, and history',{timeout:150000},async t=>{
  const page=await productionEditor(t);
  await importStructure(page,'CCC.[13CH3:7][C@@H](O)F');
  const before=await state(page),atom=before.document.graph.atoms[1],other=before.document.graph.atoms[3];
  assert.equal(atom.symbol,'C');
  assert.ok(other.isotope&&other.mapNum);
  assert.ok(before.document.graph.atoms.some(value=>value.chiralTag));
  const target=await atomPoint(page,atom.id),selectedPoint=await atomPoint(page,other.id);
  await page.mouse.click(selectedPoint.x,selectedPoint.y);
  const selection=await page.locator('#selection').innerHTML();
  assert.ok(selection.includes('<circle'));
  const down=page.getByRole('button',{name:'Decrease formal charge'}),up=page.getByRole('button',{name:'Increase formal charge'});
  assert.ok((await down.getAttribute('title')).includes('numpad'));
  assert.ok((await up.getAttribute('title')).includes('Shift+='));
  const label=page.locator('#drawing path[class="atom-1"]');
  assert.equal(await label.count(),0);
  await down.click();
  assert.equal(await down.getAttribute('aria-pressed'),'true');
  await page.mouse.click(target.x,target.y);
  const minus=await expectCharge(page,before,atom.id,-1);
  assert.ok(await label.count()>0);
  assert.equal(await page.locator('#atom-charge').inputValue(),'0');
  assert.equal(await page.locator('#selection').innerHTML(),selection);
  const empty=await emptyPoint(page);
  await page.mouse.click(empty.x,empty.y);
  assert.deepEqual(await state(page),minus);
  assert.equal(await down.getAttribute('aria-pressed'),'true');
  await up.click();
  await page.mouse.click(target.x,target.y);
  const neutral=await expectCharge(page,minus,atom.id,0);
  assert.equal(await label.count(),0);
  await page.mouse.click(target.x,target.y);
  const plus=await expectCharge(page,neutral,atom.id,1);
  assert.ok(await label.count()>0);
  assert.equal(await up.getAttribute('aria-pressed'),'true');
  assert.equal(await page.locator('#selection circle').count(),1);
  await page.locator('#undo-button').click();await ready(page);
  assert.deepEqual((await state(page)).document,neutral.document);
  await page.locator('#redo-button').click();await ready(page);
  assert.deepEqual((await state(page)).document,plus.document);
});

test('hover keys charge only the live editable hit and ignore repeat, modifiers, IME, inputs and read-only views',{timeout:150000},async t=>{
  const page=await productionEditor(t);
  await importStructure(page,'CCO');
  let before=await state(page);
  const atom=before.document.graph.atoms[0];
  const target=await atomPoint(page,atom.id);
  const selected=await atomPoint(page,before.document.graph.atoms.at(-1).id);
  await page.mouse.click(selected.x,selected.y);
  const selection=await page.locator('#selection').innerHTML();
  assert.ok(selection.includes('<circle'));
  await page.locator('[data-tool="ring"]').click();
  const empty=await emptyPoint(page);
  await page.mouse.move(empty.x,empty.y);
  assert.equal(await syntheticKey(page,{key:'+'}),false);
  await page.mouse.move(target.x,target.y);
  await page.keyboard.press('Shift+Equal');
  before=await expectCharge(page,before,atom.id,1);
  assert.equal(await syntheticKey(page,{key:'−'}),true);
  before=await expectCharge(page,before,atom.id,0);
  await page.keyboard.press('Minus');
  before=await expectCharge(page,before,atom.id,-1);
  await page.keyboard.press('NumpadAdd');
  before=await expectCharge(page,before,atom.id,0);
  await page.keyboard.press('NumpadSubtract');
  before=await expectCharge(page,before,atom.id,-1);
  assert.equal(await syntheticKey(page,{key:'+'}),true);
  before=await expectCharge(page,before,atom.id,0);
  assert.equal(await syntheticKey(page,{key:'+',repeat:true}),false);
  for(const flags of [{ctrlKey:true},{altKey:true},{metaKey:true},{isComposing:true}]){
    assert.equal(await syntheticKey(page,{key:'+',...flags}),false);
  }
  await page.locator('#filename').focus();
  await page.keyboard.press('Shift+Equal');
  await page.locator('#property-smiles').focus();
  await page.keyboard.press('Minus');
  assert.deepEqual(await state(page),before);

  await page.locator('#canvas').focus();
  await page.mouse.move(target.x+1,target.y);
  await page.evaluate(()=>{
    const field=document.createElement('div');
    field.id='test-charge-editable';
    field.contentEditable='true';
    field.style.position='fixed';
    field.style.top='0';
    document.body.append(field);
    field.focus();
  });
  await page.keyboard.press('Shift+Equal');
  assert.equal(await page.locator('#test-charge-editable').textContent(),'+');
  assert.deepEqual(await state(page),before);
  await page.locator('#canvas').focus();
  assert.equal(await page.locator('#canvas').evaluate(el=>{
    const e=new KeyboardEvent('keydown',{key:'+',bubbles:true,cancelable:true});
    Object.defineProperty(e,'keyCode',{value:229});
    return el.dispatchEvent(e);
  }),true);

  await page.locator('#open-comparison').click();
  await page.locator('#comparison-pin-current').click();
  await page.locator('#comparison-pinned-view svg').hover();
  await page.keyboard.press('Shift+Equal');
  await page.keyboard.press('NumpadSubtract');
  assert.deepEqual(await state(page),before);
  await page.locator('#comparison-close').click();
  await page.locator('#canvas').focus();
  await page.mouse.move(10,10);
  assert.equal(await syntheticKey(page,{key:'+'}),false);
  assert.deepEqual(await state(page),before);
  assert.equal(await page.locator('[data-tool="ring"]').getAttribute('aria-pressed'),'true');
  assert.equal(await page.locator('#selection').innerHTML(),selection);
});

test('accepted charge round-trips through project, MOL and PNG coordinates, and valence rejection does not commit',{timeout:150000},async t=>{
  const page=await productionEditor(t);
  await importStructure(page,'[NH4+].[13CH3:7][C@@H](O)F.N');
  const before=await state(page),invalid=before.document.graph.atoms[0],valid=before.document.graph.atoms.at(-1);
  const from=await atomPoint(page,invalid.id),to=await atomPoint(page,valid.id);
  await page.locator('[data-tool="charge-minus"]').click();
  await page.mouse.click(from.x,from.y);await ready(page);
  await page.waitForFunction(()=>!document.getElementById('toast').hidden);
  assert.match(await page.locator('#toast').innerText(),/valence|hydrogen/i);
  assert.deepEqual(await state(page),before);
  await page.mouse.click(to.x,to.y);
  const changed=await expectCharge(page,before,valid.id,-1);

  const project=await downloadBytes(page,'#save-button','.nivram');
  assert.deepEqual(JSON.parse(project),changed.document);
  const png=await downloadBytes(page,'#export-button','.png');
  const key=Buffer.from('nivraM Coordinates\0\0\0\0\0');
  const offset=png.indexOf(key);
  assert.ok(offset>8);
  const length=png.readUInt32BE(offset-8);
  const coords=JSON.parse(png.subarray(offset+key.length,offset+length));
  assert.equal(createHash('sha256').update(coords.graphJson).digest('hex'),coords.graphSha256);
  assert.deepEqual(JSON.parse(coords.graphJson),changed.document.graph);
  const mol=await downloadBytes(page,'#export-mol-button','.mol');
  assert.match(mol.toString(),/V3000/);

  await importStructure(page,'O');
  await page.locator('#file-input').setInputFiles({name:'manual-charge.nivram',mimeType:'application/json',buffer:project});
  await page.waitForFunction(()=>document.getElementById('filename').value==='manual-charge');
  await ready(page);
  assert.deepEqual((await state(page)).document,changed.document);
  await page.waitForFunction(()=>document.getElementById('property-smiles').value.length>0);
  const smiles=await page.locator('#property-smiles').inputValue();
  await page.locator('#file-input').setInputFiles({name:'manual-charge-export.mol',mimeType:'chemical/x-mdl-molfile',buffer:mol});
  await page.waitForFunction(()=>document.getElementById('filename').value==='manual-charge-export');
  await ready(page);
  const imported=(await state(page)).document.graph;
  const descriptors=graph=>graph.atoms.map(({symbol,charge,isotope,mapNum})=>({symbol,charge,isotope,mapNum}));
  assert.deepEqual(descriptors(imported),descriptors(changed.document.graph));
  const edges=graph=>graph.bonds.map(bond=>{
    const ends=[bond.begin,bond.end].map(id=>graph.atoms.findIndex(atom=>atom.id===id)).sort((a,b)=>a-b);
    return [...ends,bond.order];
  });
  assert.deepEqual(edges(imported),edges(changed.document.graph));
  for(const [i,atom] of imported.atoms.entries()){
    const saved=changed.document.graph.atoms[i];
    assert.ok(Math.abs(atom.x-saved.x)<0.001&&Math.abs(atom.y-saved.y)<0.001,'The MOL retains each charged atom at its stored coordinates.');
  }
  assert.ok(imported.atoms.some(atom=>atom.chiralTag));
  await page.waitForFunction(()=>document.getElementById('property-smiles').value.length>0);
  assert.equal(await page.locator('#property-smiles').inputValue(),smiles);
});
