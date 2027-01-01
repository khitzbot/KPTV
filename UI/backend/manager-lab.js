"use strict";

// Local-only integration of the repository's synthetic broadcaster. No manager
// configuration, account information, forwarder or remote service is loaded.
const path = require("node:path");
const {pathToFileURL} = require("node:url");
const {once} = require("node:events");
const {createBackend} = require("./server");
const {createProvider} = require("./provider");
const {createMockMedia} = require("./mock-media");
const DAY = 86400000;
const slugs = ["ridge","tide","orbit"];
const keyOf = slug => "lab-channel-" + slug;

function sourceRoot(){
  return path.resolve(process.env.KPTV_MOCK_ROOT || path.join(__dirname,"../.."));
}

async function createManagerLab({
  root=sourceRoot(), port=8756,
  database=path.join(__dirname,"data","manager-lab.sqlite")
}={}){
  const modulePath=path.join(root,"stalker-manager","mock-stalker.mjs");
  const {createMockStalkerController}=await import(pathToFileURL(modulePath).href);
  // The two test records exist only for this new in-process mock instance.
  const profiles=[
    {id:"demo-full",label:"Full lab",status:"active",mac:"02:00:00:00:FA:01"},
    {id:"demo-basic",label:"Basic lab",status:"active",mac:"02:00:00:00:FA:02"}
  ];
  const config={
    mockSource:{host:"127.0.0.1",port:0,stbType:"MAG254",portalName:"KPTV local demo",enforceMacRegistry:true,requireToken:false},
    mac:{profiles}
  };
  const mock=createMockStalkerController(()=>config);
  const {origin}=await mock.start();
  const media=createMockMedia(origin,path.join(root,"browser-prototype","demo"));
  const fixtures=createProvider();
  const profileFor=viewer=>profiles.find(v=>v.id===viewer.id);
  async function call(viewer, action){
    const profile=profileFor(viewer);
    if(!profile)throw new Error("Unknown demo viewer");
    const target=new URL("/stalker_portal/c/portal.php",origin);
    target.search=new URLSearchParams({format:"json",type:"itv",action,mac:profile.mac});
    const response=await fetch(target,{redirect:"error",signal:AbortSignal.timeout(3000)});
    if(!response.ok)throw new Error("Local mock unavailable");
    const result=await response.json();
    const payload=result.js;
    if(!payload || payload.status!=null && Number(payload.status)!==0 || payload.error)
      throw new Error("Local mock rejected request");
    return payload;
  }
  async function list(viewer){
    const {data}=await call(viewer,"get_all_channels");
    if(!Array.isArray(data))throw new Error("Expected local demo channels");
    const stations=data.filter(c=>slugs.includes(c.xmltv_id)&&Number(c.status)===1&&!Number(c.locked)&&!Number(c.censored));
    return viewer.plan==="basic"?stations.filter(c=>c.xmltv_id!=="orbit"):stations;
  }
  const provider={
    name:"manager-local-demo",
    async catalogue(viewer){
      const [items,genres,local]=await Promise.all([list(viewer),call(viewer,"get_genres"),fixtures.catalogue(viewer)]);
      const channels=items.map((c,id)=>({
        id,key:keyOf(c.xmltv_id),number:String(c.number),name:c.name,
        title:c.name,next:"",genre:c.tv_genre_name,desc:"Local demo loop",
        categoryIds:["mock-"+c.tv_genre_id,"theme-"+c.xmltv_id],
        img:"/art/"+c.xmltv_id+".jpg"
      }));
      const live=genres.filter(g=>String(g.id)!=="*"&&channels.some(c=>c.categoryIds.includes("mock-"+g.id)))
        .map(g=>({id:"mock-"+g.id,name:g.title}));
      channels.forEach(c=>live.push({id:c.categoryIds[1],name:c.genre}));
      return {channels,movies:local.movies,categories:{live,vod:local.categories.vod}};
    },
    series:viewer=>fixtures.series(viewer),
    async schedule(viewer,keys,from,to){
      // get_short_epg is one all-day entry shared by the local loops.
      const [items,guide]=await Promise.all([list(viewer),call(viewer,"get_short_epg")]);
      const show=guide.data?.[0];
      if(!show||Number(show.duration)!==86400)return [];
      const events=[];
      for(let start=Math.floor(from/DAY)*DAY;start<to;start+=DAY){
        for(const c of items){
          const key=keyOf(c.xmltv_id);
          if(keys.includes(key))events.push({key,title:c.name,start,end:start+DAY,description:show.name,continuous:true});
        }
      }
      return events;
    },
    async resolve(viewer,kind,key,format){
      if(kind!=="live")return fixtures.resolve(viewer,kind,key,format);
      const station=(await list(viewer)).find(c=>keyOf(c.xmltv_id)===key);
      if(!station||!["hls","mp4"].includes(format))return null;
      // Use only the three known sample files. Never execute commands from metadata.
      const file=format==="hls"?"live.m3u8":"demo.mp4";
      return {url:"/stream/"+station.xmltv_id+"/"+file,format,loop:format==="mp4"};
    }
  };
  let server;
  try{
    server=createBackend({port,provider,media,database});
    server.listen(port,"127.0.0.1");
    await once(server,"listening");
  }catch(error){
    if(server)server.close();
    media.close();await mock.stop();throw error;
  }
  let stopping;
  const close=()=>stopping ||= (async()=>{
    const closed=once(server,"close");
    server.close();server.closeAllConnections();await closed;media.close();await mock.stop();
  })();
  return {url:"http://127.0.0.1:"+server.address().port,close};
}
module.exports={createManagerLab};
if(require.main===module){
  createManagerLab({port:Number(process.env.KPTV_MOCK_UI_PORT||8756),database:process.env.KPTV_MOCK_DB})
    .then(lab=>{
      console.log(lab.url+"/stalker_portal/c/");
      process.once("SIGINT",lab.close);
      process.once("SIGTERM",lab.close);
      if(process.env.KPTV_TEST_STDIN==="1")process.stdin.once("data",lab.close);
    }).catch(error=>{console.error("Unable to start the local mock UI:",error.message);process.exitCode=1;});
}
