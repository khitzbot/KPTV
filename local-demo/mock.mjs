import { parentPort, workerData } from 'node:worker_threads';
import { createServer } from 'node:http';
import { isDeepStrictEqual } from 'node:util';
import { createCatalog } from './catalog.mjs';
import { fingerprint, isLocal, keyOf, openLocal, readSample, rejectSample, replyFor, sampleHeaders, sendReply } from './samples.mjs';

const catalog = await createCatalog();
const index = new Map(catalog.map(item=>[keyOf(item),item]));

// This HTTP view is the independent baseline for the comparison.
const server = createServer(async (req,res)=>{
  try {
    const packet = isLocal(req) && await readSample(req,index);
    if (!packet) return rejectSample(res);
    sendReply(res,replyFor(index.get(keyOf(packet))));
  } catch {res.destroy();}
});

// The forwarding service can address this worker only, through a private
// MessagePort. There is no upstream network destination or client session.
parentPort.on('message', ({packet, port})=>{
  try {
    const item=index.get(keyOf(packet));
    const measured=Object.hasOwn(packet.headers,'x-sample-case');
    if (!item || !isDeepStrictEqual(packet.headers,sampleHeaders(item,measured)) ||
        !item.request.equals(packet.body)) {
      port.postMessage({rejected:true});
      return;
    }
    const reply=replyFor(item);
    port.postMessage({received:fingerprint(packet), sent:fingerprint(reply), reply});
  } finally {port.close();}
});
parentPort.postMessage({port:await openLocal(server, workerData.port)});
