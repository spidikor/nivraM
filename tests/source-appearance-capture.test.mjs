import test from 'node:test';
import assert from 'node:assert/strict';
import {observedInkBands} from '../public/modules/source-appearance-capture.mjs';

test('column bands stay crop-local, unassigned and half-open',()=>{
  const width=9,height=6,data=new Uint8ClampedArray(width*height*4).fill(255);
  for(const [x,y] of [[1,3],[2,3],[2,5],[6,1]]){
    const i=4*(y*width+x);data[i]=data[i+1]=data[i+2]=0;
  }
  // Hidden color on a transparent pixel contributes no visible ink.
  data.set([0,0,0,0],4*4);
  const bands=observedInkBands(data,width,height);
  assert.deepEqual(bands.map(b=>b.bounds),[[1,3,3,6],[6,1,7,2]]);
  for(const b of bands){assert.equal(b.role,'region');assert.equal(b.status,'observed');assert.deepEqual(b.dependencies,[]);assert.equal(b.atomId,undefined);}
});
test('empty crop has no observations and invalid geometry is rejected',()=>{
  assert.deepEqual(observedInkBands(new Uint8Array(8).fill(255),2,1),[]);
  assert.throws(()=>observedInkBands(new Uint8Array(8),3,1));
  assert.throws(()=>observedInkBands(new Uint8Array(),0,0));
});
