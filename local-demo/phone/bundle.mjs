import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
const text=path=>readFile(new URL(path,import.meta.url),'utf8');

export async function buildPhoneSource(origin='https://relay-tv-tllobgne0.palemusic64.chatgpt.site') {
  if(!/^https:\/\/[a-z0-9.-]+\.chatgpt\.site$/.test(origin)) throw new Error('Expected the published site origin');
  const files={};
  for(const id of ['ridge','tide','orbit']) {
    for(const file of ['poster.jpg','part00.ts','part01.ts','part02.ts','part03.ts','part04.ts']){
      const name=id+'/'+file;
      files[name]=(await readFile(new URL('assets/'+name,import.meta.url))).toString('base64');
    }
  }
  const vars={page:await text('page.html'),css:await text('site.css'),copyScript:await text('copy.js'),mark:await text('../../browser-prototype/public/mark.svg'),files};
  return [await text('site.mjs'),await text('../live.mjs'),...Object.entries(vars).map(([k,v])=>'const '+k+' = '+JSON.stringify(v)+';')].join('\n').replaceAll('__SITE_ORIGIN__',origin);
}

if (process.argv[1]===fileURLToPath(import.meta.url)) {
  const source=await buildPhoneSource(process.argv[2]);
  const dir=new URL('dist/',import.meta.url);
  await mkdir(dir,{recursive:true});
  await writeFile(new URL('index.mjs',dir),source);
  console.log('Built local-demo/phone/dist/index.mjs ('+Buffer.byteLength(source)+' bytes).');
}
