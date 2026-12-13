import test from 'node:test';
import assert from 'node:assert/strict';
import {checkHealth} from '../tools/healthcheck.mjs';
import {readFileSync} from 'node:fs';
import {extname} from 'node:path';

const mime={'.css':'text/css','.html':'text/html','.js':'application/javascript','.svg':'image/svg+xml','.ico':'image/x-icon','.png':'image/png','.jpg':'image/jpeg','.mp4':'video/mp4'};
const response=(release='test')=>async(url,options)=>{
 if(url.pathname==='/api/health')return Response.json({app:'Juegos TW',ok:true,release});
 const name=url.pathname==='/'?'/index.html':extname(url.pathname)?url.pathname:url.pathname+'.html';
 const data=readFileSync(new URL('../public'+name,import.meta.url)),headers={'content-type':mime[extname(name)]};
 if(name.endsWith('.mp4')){
  assert.equal(options.headers.range,'bytes=0-31');
  return new Response(data.subarray(0,32),{headers,status:206});
 }
 return new Response(data,{headers});
};
test('health probe validates shipped assets and only reads public URLs',async()=>{
 let count=0;const fetcher=response();
 const result=await checkHealth('https://quiz.test','test',async(url,options)=>{
  assert.equal(options.method,undefined);assert.equal(options.body,undefined);assert.equal(url.origin,'https://quiz.test');assert.equal(options.redirect,'error');
  count++;return fetcher(url,options);
 });
 assert.equal(result.checks,14);assert.equal(count,14);
});
test('health probe fails on a stale release, missing assets or insecure URL',async()=>{
 await assert.rejects(()=>checkHealth('https://quiz.test','new',response('old')),/Expected release/);
 await assert.rejects(()=>checkHealth('https://quiz.test','test',async()=>new Response('missing',{status:404})),/HTTP 404/);
 await assert.rejects(()=>checkHealth('http://quiz.test','test',response()),/HTTPS/);
});
test('health probe catches broken demo links and invalid movies',async()=>{
 for(const [path,type,error] of [['/demo','text/html',/out of date/],['/juegos-tw-demo.mp4','video/mp4',/invalid MP4/]]){
  const check=(url,options)=>url.pathname===path?new Response('stale contents',{headers:{'content-type':type}}):response()(url,options);
  await assert.rejects(()=>checkHealth('https://quiz.test','test',check),error);
 }
});
