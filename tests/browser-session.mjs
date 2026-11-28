import assert from 'node:assert/strict';
import {createRequire} from 'node:module';

const {chromium}=createRequire(import.meta.url)('playwright');

async function bounded(promise,milliseconds,message){
  let timer;
  try{
    return await Promise.race([promise,new Promise((_resolve,reject)=>{
      timer=setTimeout(()=>reject(new Error(message)),milliseconds);
    })]);
  }finally{clearTimeout(timer);}
}

// Own the server and its process separately from the test's browser connection.
export async function testBrowser(t){
  const server=await chromium.launchServer({headless:true,host:'127.0.0.1',
    ...(process.env.NIVRAM_BROWSER_EXECUTABLE?{executablePath:process.env.NIVRAM_BROWSER_EXECUTABLE}:{})});
  const child=server.process();
  let browser;
  t.after(async()=>{
    let phase='closing test contexts';
    const started=performance.now();
    try{
      await bounded((async()=>{
        if(browser){
          for(const context of browser.contexts())await context.close();
          phase='disconnecting test client';
          await browser.close();
          assert.equal(browser.isConnected(),false,'The test browser client must disconnect.');
          assert.equal(browser.contexts().length,0,'The test browser must close every context.');
        }
        phase='closing owned browser server';
        await server.close();
        assert.equal(child.exitCode,0,'The owned browser process must exit normally.');
        assert.equal(child.signalCode,null,'The owned browser process must exit without a signal.');
      })(),15000,'The owned test browser did not close within 15 seconds.');
      t.diagnostic(`Owned headless browser PID ${child.pid} exited cleanly.`);
    }catch(error){
      t.diagnostic(`Local browser cleanup failed at ${phase}; elapsed ${Math.round(performance.now()-started)} ms; browser exit code: ${child.exitCode}.`);
      if(child.exitCode===null&&child.signalCode===null){
        try{await bounded(server.kill(),5000,'Owned browser fallback did not finish.');}
        catch(cleanupError){throw new AggregateError([error,cleanupError],'Owned browser teardown and fallback failed.');}
      }
      throw error;
    }
  });
  browser=await chromium.connect(server.wsEndpoint());
  return browser;
}
