import { request } from 'node:http';
import { isDeepStrictEqual } from 'node:util';
import { fingerprint, hash, LOOPBACK, sampleHeaders } from './samples.mjs';

// Only the fixed test client reads raw bytes, and only on its own two local
// connections. Do not reconstruct headers from parsed values for this check.
function measure(port, sample, headers) {
  return new Promise((resolve, reject) => {
    const wire = [], body = [];
    const client = request({
      hostname:LOOPBACK, port, path:sample.path, method:sample.method, agent:false, headers,
    }, response=>{
      response.on('data',part=>body.push(part));
      response.once('error',reject);
      response.once('end',()=>resolve({
        status:response.statusCode,
        headers:response.rawHeaders,
        body:Buffer.concat(body),
        raw:Buffer.concat(wire),
      }));
    });
    client.once('socket',socket=>socket.on('data',part=>wire.push(part)));
    client.on('error',reject);
    client.setTimeout(5000,()=>client.destroy(new Error('Local check timed out.')));
    client.end(sample.request);
  });
}

export function evaluate(item, expected, evidence, baseline, relayed) {
  const ref=baseline.raw, actual=relayed.raw;
  const split=ref.indexOf('\r\n\r\n');
  const rawOK=split>0 && ref.subarray(split+4).equals(item.body) && ref.equals(actual);
  const checks={
    request:expected===evidence?.input && expected===evidence?.received,
    returnPath:!!evidence?.sent && evidence.sent===evidence.output,
    status:baseline.status===item.status && relayed.status===item.status,
    headers:isDeepStrictEqual(baseline.headers,relayed.headers),
    body:item.body.equals(baseline.body) && item.body.equals(relayed.body),
    fullResponse:rawOK,
  };
  return {
    id:item.id,label:item.label,method:item.method,path:item.path,status:relayed.status,
    requestBodyBytes:item.request.length,responseBodyBytes:relayed.body.length,
    responseWireBytes:actual.length, checks, passed:Object.values(checks).every(Boolean),
    requestDigest:{expected,forwarder:evidence?.input,mock:evidence?.received},
    replyDigest:{mock:evidence?.sent,forwarder:evidence?.output},
    httpResponseDigest:{direct:hash(ref),forwarded:hash(actual)},
  };
}

export async function compareAll({catalog,frontPort,mockPort,receipts}) {
  const cases=[];
  for (const item of catalog) {
    receipts.delete(item.id);
    const headers=sampleHeaders(item,true);
    const expected=fingerprint({method:item.method,path:item.path,headers,body:item.request});
    const [baseline,relayed]=await Promise.all([
      measure(mockPort,item,headers),measure(frontPort,item,headers),
    ]);
    cases.push(evaluate(item,expected,receipts.get(item.id),baseline,relayed));
  }
  return {
    completed:new Date().toISOString(), total:cases.length,
    passed:cases.filter(c=>c.passed).length,
    responseBodyBytes:cases.reduce((n,c)=>n+c.responseBodyBytes,0),
    responseWireBytes:cases.reduce((n,c)=>n+c.responseWireBytes,0),
    scope:'Fixed synthetic TV samples only. Request fingerprints cover method, exact target, sample headers and original payload. Response comparison includes the entire HTTP/1.1 message.',
    cases,
  };
}
