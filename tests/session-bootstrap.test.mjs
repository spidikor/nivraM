import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {installSessionBootstrap} from '../public/modules/session-bootstrap.mjs';

test('native session fragment is consumed before application startup',async()=>{
  const token='A'.repeat(43),meta={content:'__TOKEN__'},calls=[];
  const installed=installSessionBootstrap({
    location:{hash:'#nivram-session='+token,pathname:'/',search:''},
    document:{querySelector:selector=>selector==='meta[name="nivram-token"]'?meta:null},
    history:{replaceState:(...args)=>calls.push(args)},
  });
  assert.equal(installed,true);assert.equal(meta.content,token);
  assert.deepEqual(calls,[[null,'','/']]);
  const html=await readFile(new URL('../public/index.html',import.meta.url),'utf8');
  assert.ok(html.indexOf('/modules/session-bootstrap.mjs')<html.indexOf('/app.mjs'));
});

test('invalid or absent fragments disclose no credential',()=>{
  for(const hash of ['', '#nivram-session=short', '#nivram-session='+'A'.repeat(43)+'&copy=1']){
    const meta={content:'__TOKEN__'},calls=[];
    assert.equal(installSessionBootstrap({location:{hash,pathname:'/',search:''},
      document:{querySelector:()=>meta},history:{replaceState:(...args)=>calls.push(args)}}),false);
    assert.equal(meta.content,'__TOKEN__');assert.deepEqual(calls,[]);
  }
});
