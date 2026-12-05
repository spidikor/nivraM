import test from 'node:test';
import assert from 'node:assert/strict';
import {productionEditor,ready,state as snapshot} from './editor-browser-fixture.mjs';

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
  const page=await editor(t);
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
  // A separate editor document can share the same isolated browser lifetime.
  const other=await page.context().newPage(),errors=[];
  other.on('pageerror',error=>errors.push(error.message));
  const origin=new URL(page.url()).origin;
  await other.route('**/*',route=>route.request().url().startsWith(origin+'/')?route.continue():route.abort());
  await other.goto(page.url());await ready(other);
  await other.locator('#canvas').focus();
  assert((await transfer(other,'paste',again.text)).handled);
  await waitForAtoms(other,3);
  const second=(await snapshot(other)).document.graph;
  assert.equal(second.atoms[0].isotope,13);
  assert.equal(second.atoms[1].charge,-1);
  assert.equal(second.bonds[0].end,second.atoms[1].id);
  await other.close();
  assert.deepEqual(errors,[]);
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

async function selectedPoints(page){
  return page.locator('#selection circle').evaluateAll(nodes=>nodes.map(node=>{
    const {x,y}=new DOMPoint(node.cx.baseVal.value,node.cy.baseVal.value).matrixTransform(node.getScreenCTM());
    return {x,y};
  }));
}

test('round blue selection fades behind atom ink and stays out of artwork in both themes',async t=>{
  const page=await editor(t);
  assert(await page.evaluate(p=>window.nivramDocument.openProject(p),project));
  const canvas=page.locator('#canvas'),drawing=page.locator('#drawing');
  const original=await snapshot(page),ink=await drawing.innerHTML();
  async function artwork(){
    const download=page.waitForEvent('download');
    await page.locator('#export-svg-button').evaluate(button=>button.click());
    const file=await download,stream=await file.createReadStream(),chunks=[];
    for await(const chunk of stream)chunks.push(chunk);
    // The exporter assigns fresh sequential IDs. Preserve which references
    // point to which gradient while comparing every other byte.
    const ids=new Map();
    return Buffer.concat(chunks).toString().replace(/nivram-bond-[0-9a-f]{32}-\d+/g,id=>{
      if(!ids.has(id))ids.set(id,'gradient-'+ids.size);
      return ids.get(id);
    });
  }
  const unselected=await artwork();
  assert.match(unselected,/<svg\b/);
  for(const theme of ['light','dark']){
    if(theme==='dark')await page.locator('#theme-toggle').click();
    await canvas.click({position:{x:12,y:12}});
    const plain=await canvas.screenshot();
    await page.keyboard.press('Control+a');
    const selected=await canvas.screenshot();
    const coverage=await page.evaluate(async ([before,after])=>{
      const pixels=async encoded=>{
        const image=new Image();
        image.src='data:image/png;base64,'+encoded;await image.decode();
        const canvas=document.createElement('canvas');
        canvas.width=image.width;canvas.height=image.height;
        const ctx=canvas.getContext('2d');ctx.drawImage(image,0,0);
        return ctx.getImageData(0,0,image.width,image.height);
      };
      const plain=await pixels(before),a=plain.data,b=(await pixels(after)).data;
      let red=0,covered=0,highlight=0;
      for(let i=0;i<a.length;i+=4){
        const delta=Math.max(Math.abs(a[i]-b[i]),Math.abs(a[i+1]-b[i+1]),Math.abs(a[i+2]-b[i+2]));
        if(a[i]===255&&a[i+1]===0&&a[i+2]===0){red++;if(delta>2)covered++;}
        if(delta>20)highlight++;
      }
      // Sample the isolated sodium halo at increasing radii. Use the upper
      // quartile around each circle so opaque glyphs do not hide the fade.
      const canvas=document.querySelector('#canvas').getBoundingClientRect();
      const atom=document.querySelector('#selection circle:last-of-type').getBoundingClientRect();
      const histogram=new Map();
      for(let i=0;i<a.length;i+=64){
        const rgb=a[i]*65536+a[i+1]*256+a[i+2];
        histogram.set(rgb,(histogram.get(rgb)||0)+1);
      }
      const background=[...histogram].sort((x,y)=>y[1]-x[1])[0][0];
      const fade=[.3,.55,.78,.93,1.08].map(radius=>{
        const blues=[];
        for(let step=0;step<72;step++){
          const angle=step*Math.PI/36;
          const x=atom.left-canvas.left+atom.width*(1+radius*Math.cos(angle))/2;
          const y=atom.top-canvas.top+atom.height*(1+radius*Math.sin(angle))/2;
          const i=4*(Math.floor(y*plain.height/canvas.height)*plain.width+Math.floor(x*plain.width/canvas.width));
          // Compare only bare canvas. Antialiased glyph edges dilute the tint.
          if(a[i]*65536+a[i+1]*256+a[i+2]===background)
            blues.push((b[i+2]-b[i])-(a[i+2]-a[i]));
        }
        return blues.sort((x,y)=>x-y)[Math.floor(blues.length*.75)];
      });
      return {red,covered,highlight,fade};
    },[plain.toString('base64'),selected.toString('base64')]);
    assert(coverage.red>10,theme+' fixture must contain solid oxygen ink');
    assert.equal(coverage.covered,0,theme+' selection must preserve solid oxygen ink');
    assert(coverage.highlight>300,theme+' selection must visibly highlight the structure');
    t.diagnostic(theme+' '+JSON.stringify(coverage));
    assert.equal(await page.locator('#selection rect').count(),0);
    const [inner,middle,outer,rim,outside]=coverage.fade;
    assert(inner>35&&Math.max(inner,middle,outer)-Math.min(inner,middle,outer)<=3,theme+' blue must stay uniform through the interior');
    assert(rim>0&&rim<outer&&outside===0,theme+' only the rim fades, without an outline');
    assert.equal(await drawing.innerHTML(),ink);
    assert.equal(await artwork(),unselected,theme+' selection must stay out of SVG artwork');
    assert.deepEqual(await snapshot(page),original);
  }
});
function near(actual,expected){
  assert(Math.abs(actual-expected)<0.6,`expected ${expected}, got ${actual}`);
}
function centered(points,x,y){
  assert(points.length);
  for(const [axis,expected] of [['x',x],['y',y]]){
    const values=points.map(p=>p[axis]);
    near((Math.min(...values)+Math.max(...values))/2,expected);
  }
}

test('paste centers at the pointer on an empty or panned and zoomed canvas, including delayed Edit paste',async t=>{
  const page=await editor(t),canvas=page.locator('#canvas');
  const box=await canvas.boundingBox();
  const x=Math.round(box.x+box.width*.37),y=Math.round(box.y+box.height*.35);
  await page.mouse.move(x,y);
  await transfer(page,'paste',JSON.stringify(project));
  await waitForAtoms(page,3);
  centered(await selectedPoints(page),x,y);
  await page.mouse.wheel(0,-100);
  await page.keyboard.down('Alt');await page.mouse.down();
  await page.mouse.move(x+28,y+16);await page.mouse.up();await page.keyboard.up('Alt');
  await page.keyboard.press('Control+a');
  const before=await selectedPoints(page);
  assert.equal(before.length,3);
  const px=Math.round(box.x+box.width*.68),py=Math.round(box.y+box.height*.66);
  await page.mouse.move(px,py);
  await page.evaluate(()=>Object.defineProperty(navigator,'clipboard',{value:{
    readText:()=>new Promise(resolve=>window.finishRead=resolve)
  }}));
  await page.locator('.command-menu summary').filter({hasText:'Edit'}).click();
  await page.locator('#paste-structure-button').click();
  await page.mouse.move(x,y);
  await page.evaluate(p=>window.finishRead(JSON.stringify(p)),project);
  await waitForAtoms(page,6);
  const pasted=await selectedPoints(page);
  centered(pasted,px,py);
  for(const axis of ['x','y'])for(let i=1;i<3;i++)
    near(pasted[i][axis]-pasted[0][axis],before[i][axis]-before[0][axis]);
  await page.keyboard.press('Control+z');await waitForAtoms(page,3);
  await page.keyboard.press('Control+y');await waitForAtoms(page,6);
  await page.keyboard.press('Control+a');
  const restored=await selectedPoints(page);
  assert.equal(restored.length,6);
  centered(restored.slice(3),px,py);
  for(let i=0;i<3;i++)for(const axis of ['x','y'])near(restored[i][axis],before[i][axis]);
  // Repeating at the same point must leave the newest copy draggable.
  await page.mouse.move(px,py);
  await transfer(page,'paste',JSON.stringify(project));await waitForAtoms(page,9);
  const stacked=await selectedPoints(page);
  centered(stacked,px,py);
  assert.match(await page.locator('#toast').textContent(),/overlap/i);
  const prior=(await snapshot(page)).document.graph.atoms;
  await page.mouse.move(stacked[0].x,stacked[0].y);await page.mouse.down();
  await page.mouse.move(stacked[0].x+24,stacked[0].y+20);await page.mouse.up();
  await page.waitForFunction(()=>!document.body.classList.contains('busy'));
  const moved=(await snapshot(page)).document.graph.atoms;
  assert.deepEqual(moved.slice(0,6),prior.slice(0,6));
  for(let i=6;i<9;i++)assert.notEqual(moved[i].x,prior[i].x);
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
  const box=await page.locator('#canvas').boundingBox();
  const x=Math.round(box.x+box.width*.7),y=Math.round(box.y+box.height*.7);
  await page.mouse.move(x,y);
  await click('paste-structure-button');await waitForAtoms(page,5);
  centered(await selectedPoints(page),x,y);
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

test('skeletal selection extends beyond both outside strokes in light and dark',async t=>{
  const page=await editor(t),canvas=page.locator('#canvas');
  for(const theme of ['light','dark']){
    if(theme==='dark')await page.locator('#theme-toggle').click();
    for(const order of [1,2,3]){
      const vertical=order===2;
      const graph={atoms:[{id:'a',symbol:'C',x:0,y:0},
        {id:'b',symbol:'C',x:vertical?0:1.5,y:vertical?1.5:0}],
        bonds:[{id:'ab',begin:'a',end:'b',order}]};
      assert(await page.evaluate(graph=>window.nivramDocument.openProject({schema:'nivram/1',graph}),graph));
      await canvas.click({position:{x:10,y:10}});
      const before=await canvas.screenshot();
      await page.keyboard.press('Control+a');
      const after=await canvas.screenshot();
      const margins=await page.evaluate(async ([images,vertical])=>{
        const [plain,blue]=await Promise.all(images.map(async src=>{
          const img=new Image();img.src='data:image/png;base64,'+src;await img.decode();
          const c=document.createElement('canvas');c.width=img.width;c.height=img.height;
          const ctx=c.getContext('2d');ctx.drawImage(img,0,0);
          return ctx.getImageData(0,0,c.width,c.height);
        }));
        const line=document.querySelector('#selection line'),box=document.querySelector('#canvas').getBoundingClientRect();
        const pt=new DOMPoint((line.x1.baseVal.value+line.x2.baseVal.value)/2,
          (line.y1.baseVal.value+line.y2.baseVal.value)/2).matrixTransform(line.getScreenCTM());
        const x=Math.round((pt.x-box.x)*plain.width/box.width),y=Math.round((pt.y-box.y)*plain.height/box.height);
        const color=(img,n)=>{
          const i=4*((y+(vertical?0:n))*img.width+x+(vertical?n:0));
          return [...img.data.slice(i,i+3)];
        };
        const delta=(a,b)=>Math.max(...a.map((v,i)=>Math.abs(v-b[i])));
        const bg=color(plain,-48),ink=[],tint=[];
        for(let n=-47;n<=47;n++){
          const a=color(plain,n),b=color(blue,n);
          if(delta(a,bg)>28)ink.push(n);
          if(delta(a,b)>24&&b[2]>b[0])tint.push(n);
        }
        return [ink[0]-tint[0],tint.at(-1)-ink.at(-1)];
      },[[before,after].map(image=>image.toString('base64')),vertical]);
      assert(margins.every(n=>n>=3),theme+' order '+order+' exposed blue pixels '+margins);
      t.diagnostic(theme+' order '+order+' exposed blue pixels '+margins);
    }
  }
});
