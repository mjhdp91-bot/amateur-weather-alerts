// NWS observation next links can discard the original start/end parameters.
// Follow the same-station cursor until exhaustion or a verified older boundary;
// never count observations outside the originally requested interval.
export async function fetchNwsObservationWindow(initialUrl, window, fetchJson, {maxPages=32}={}) {
  const initial=new URL(initialUrl);
  const start=Date.parse(window.start),end=Date.parse(window.end);
  if (!Number.isFinite(start)||!Number.isFinite(end)||start>=end) throw Error("Invalid observation window");
  const seen=new Set(), seenFeatures=new Set(), features=[];
  let url=initial, pages=0, previous=Infinity, monotonic=true;
  const result=(status,reason)=>({status,reason,pages,features});
  while(pages<maxPages){
    if(seen.has(url.href))return result("incomplete-pagination","repeated-next-link");
    seen.add(url.href);
    let payload;
    try {payload=await fetchJson(url);}
    catch(e){if(!pages)throw e;return result("incomplete-pagination","next-page-request-error: "+e.message);}
    pages++;
    if(!Array.isArray(payload?.features))return result("incomplete-pagination","missing-page-features");
    for(const f of payload.features){
      const t=Date.parse(f?.properties?.timestamp??f?.timestamp);
      if(!Number.isFinite(t)){monotonic=false;continue;}
      if(t>previous)monotonic=false;
      previous=t;
      if(t<start||t>end||t===end&&window.endInclusive!==true)continue;
      const key=JSON.stringify(f);
      if(!seenFeatures.has(key)){seenFeatures.add(key);features.push(f);}
    }
    const next=payload.pagination?.next;
    if(next==null||next==="")return result("complete","end-of-pages");
    // Across observed pages, strictly below the inclusive start proves the
    // descending cursor has moved past the target. Equal timestamps may repeat
    // and must be checked for conflicting or additional observations.
    if(typeof next!=="string")return result("incomplete-pagination","invalid-next-link");
    let nextUrl;
    try {nextUrl=new URL(next,initial);}
    catch{return result("incomplete-pagination","invalid-next-link");}
    if(nextUrl.origin!==initial.origin||nextUrl.pathname!==initial.pathname||nextUrl.username||nextUrl.password)
      return result("incomplete-pagination","unexpected-next-station-or-origin");
    if(monotonic&&previous<start)return result("complete","descending-cursor-past-start");
    url=nextUrl;
  }
  return result("incomplete-pagination","page-limit-reached");
}
