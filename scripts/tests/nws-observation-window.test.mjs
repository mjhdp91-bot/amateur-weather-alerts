import {test} from 'node:test';
import assert from 'node:assert/strict';
import {fetchNwsObservationWindow} from '../lib/nws-observation-window.mjs';
const base='https://api.weather.gov/stations/KDVK/observations';
const url=base+'?start=2026-12-28T14%3A00%3A00Z&end=2026-12-29T14%3A00%3A00Z&limit=500';
const window={start:'2026-12-28T14:00:00Z',end:'2026-12-29T14:00:00Z'};
const feature=(timestamp,value=1)=>({properties:{timestamp,temperature:{value}}});
const first=feature('2026-12-29T13:50:00Z'),last=feature('2026-12-28T14:00:00Z'),older=feature('2026-12-28T13:50:00Z');
const page=(features,next)=>({features,pagination:{next}});
const next=base+'?cursor=first',next2=base+'?cursor=second';
const run=async (pages,params=window,options)=> {
 const calls=[];
 const r=await fetchNwsObservationWindow(url,params,async u=>{
  calls.push(u.href);
  if(!(u.href in pages))throw Error('page missing');
  return pages[u.href];
 },options);
 return {...r,calls};
};
test('NWS next cursor without date filters reads actual older page and keeps exact bounds',async()=>{
 const r=await run({[url]:page([first,last],next),[next]:page([older],next2)});
 assert.equal(r.status,'complete');assert.equal(r.reason,'descending-cursor-past-start');
 assert.deepEqual(r.features,[first,last]);assert.deepEqual(r.calls,[url,next]);
});
test('pages with additional valid observations, exact duplicates and a conflicting timestamp preserve evidence',async()=>{
 const middle=feature('2026-12-29T05:00:00Z');
 const conflicting=feature(middle.properties.timestamp,2);
 const r=await run({[url]:page([first,middle],next),[next]:page([middle,conflicting,last]),});
 assert.equal(r.status,'complete');assert.deepEqual(r.features,[first,middle,conflicting,last]);
});
test('next-page request failure or missing page stays unscored',async()=>{
 const r=await run({[url]:page([first,last],next)});
 assert.equal(r.status,'incomplete-pagination');assert.match(r.reason,/request-error/);
});
test('repeated link and station mismatch stay incomplete',async()=>{
 assert.equal((await run({[url]:page([first],next),[next]:page([last],next)})).reason,'repeated-next-link');
 assert.equal((await run({[url]:page([first,last],'https://api.weather.gov/stations/KLEX/observations?cursor=bad')})).reason,'unexpected-next-station-or-origin');
});
test('nonmonotonic pages must not stop early; end-exclusive and inclusive temperature semantics',async()=>{
 const atEnd=feature(window.end);
 const pages={[url]:page([last,first,atEnd],next),[next]:page([older],next2),[next2]:page([])};
 const r=await run(pages);assert.equal(r.reason,'end-of-pages');assert.equal(r.pages,3);
 assert.equal(r.features.length,2);
 assert.equal((await run(pages,{...window,endInclusive:true})).features.length,3);
});
test('page cap, malformed page and malformed next are never accepted',async()=>{
 assert.equal((await run({[url]:page([first],next)},window,{maxPages:1})).reason,'page-limit-reached');
 assert.equal((await run({[url]:{pagination:{next}}})).reason,'missing-page-features');
 assert.equal((await run({[url]:page([first],{})})).reason,'invalid-next-link');
});
