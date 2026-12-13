// Public, read-only probes. No accounts, sign-in codes or student data.
import {RELEASE} from '../src/release.js';
import {pathToFileURL} from 'node:url';
const resources=[
 ['/api/health','json'],
 ['/','html','Juegos TW'],
 ['/play','html','Juegos TW'],
 ['/data','html','Juegos TW'],
 ['/platform.css','css'],
 ['/js/app.js','javascript'],
 ['/js/academy-ui.js','javascript','href="/demo"'],
 ['/about','html','href="/demo"'],
 ['/demo','html','src="/juegos-tw-demo.mp4?v=3"'],
 ['/favicon.svg','svg','<title>Juegos TW</title>'],
 ['/favicon.ico','image/'],
 ['/apple-touch-icon.png','image/png'],
 ['/juegos-tw-demo.jpg?v=3','image/jpeg'],
 ['/juegos-tw-demo.mp4?v=3','video/mp4']
];
export async function checkHealth(base,expected=RELEASE,request=fetch){
 const url=new URL(base);if(url.protocol!=='https:')throw new Error('Health checks require HTTPS.');
 // Cloudflare serves HTML at canonical extensionless routes.
 for(const [path,type,fragment] of resources){
  const headers={'cache-control':'no-cache'};
  if(type==='video/mp4')Object.assign(headers,{range:'bytes=0-31','accept-encoding':'identity'});
  const response=await request(new URL(path,url),{headers,redirect:'error',signal:AbortSignal.timeout(15000)});
  if(!response.ok)throw new Error(`${path}: HTTP ${response.status}`);
  if(!response.headers.get('content-type')?.includes(type))throw new Error(`${path}: unexpected response type`);
  if(type==='json'){
   const data=await response.json();
   if(data.app!=='Juegos TW'||data.ok!==true||data.release!==expected)throw new Error(`Expected release ${expected} and ready storage bindings.`);
  }else if(type==='video/mp4'){
   // A server can return the full asset instead of a range. Stop once the MP4 signature is known.
   const reader=response.body?.getReader(), prefix=[];
   if(!reader)throw new Error(`${path}: empty video`);
   try{
    while(prefix.length<8){
     const {done,value}=await reader.read();if(done)break;
     prefix.push(...value.subarray(0,8-prefix.length));
    }
   }finally{await reader.cancel();}
   if(String.fromCharCode(...prefix.slice(4))!=='ftyp')throw new Error(`${path}: invalid MP4`);
  }else if(type.startsWith('image/')){
   if(!(await response.arrayBuffer()).byteLength)throw new Error(`${path}: empty image`);
  }else{
   const body=await response.text();
   if(!body.trim()||(fragment&&!body.includes(fragment)))throw new Error(`${path}: missing or out of date`);
  }
 }
 return {ok:true,release:expected,checks:resources.length};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 const base=process.env.QUIZDOCK_URL||'https://srtw.win';
 try{console.log(JSON.stringify(await checkHealth(base),null,2));}catch(error){console.error(`Juegos TW health check failed: ${error.message}`);process.exitCode=1;}
}
