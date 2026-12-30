// Independent prospective score, never rescales or overwrites the original ledger.
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";
import { REGION_CONFIG } from "./lib/forecast-accuracy.mjs";
import { benchmarkProvenance, explicitWindowMatches, windowOutsideLiveRetention, stationEvidence, exactTemperatureBenchmark, matchedModelComparisons, measurableLiquidOccurrence, matchedProbabilityComparisons } from "./lib/verification-quality.mjs";
import { fetchNwsObservationWindow } from "./lib/nws-observation-window.mjs";
const [historyPath="forecast-history.json",currentPath="forecast.json",outputPath="verification-exact-models.json"]=process.argv.slice(2).filter(x=>!x.startsWith("--"));
const now=new Date(process.argv.find(x=>x.startsWith("--now="))?.slice(6)??Date.now());
const fixturesPath=process.argv.find(x=>x.startsWith("--fixture="))?.slice(10);
if(!Number.isFinite(now.getTime()))throw new Error("Invalid --now");
if([historyPath,currentPath,fixturesPath].filter(Boolean).map(x=>resolve(x)).includes(resolve(outputPath)))throw new Error("Output cannot replace sources");
const read=p=>JSON.parse(readFileSync(p,"utf8"));
const history=read(historyPath), current=read(currentPath), prior=existsSync(outputPath)?read(outputPath):{observations:{}};
const forecasts=new Map((history.issues??[]).filter(x=>x.originalForecast).map(x=>[x.forecastId,x.originalForecast]));forecasts.set(current.forecastId,current);
const observations=structuredClone(prior.observations??{}),pending=new Map(),cases=[],reasons={};
const count=(k)=>reasons[k]=(reasons[k]??0)+1;
const keys=new Map();
for(const [forecastId,f] of forecasts)for(const b of f.modelBenchmarks??[]){
  const sourceStatus=benchmarkProvenance(b);
  if(!["specific-cod-model-product","specific-native-grib","specific-nbm-bulletin","nws-point"].includes(sourceStatus)){count(sourceStatus);continue;}
  if(!REGION_CONFIG[b.region]?.stations.includes(b.station)){count("invalid-or-regional-station");continue;}
  for(const metric of ["high","low","precipitation"]){
    const value=b[metric==="high"?"highF":metric==="low"?"lowF":"precipitationProbability"];if(!Number.isFinite(value))continue;
    if(metric==="precipitation"&&(b.precipitationEvent!=="measurable-liquid-equivalent"||b.validWindows?.precipitation?.endInclusive===true||value<0||value>1)){count("undeclared-precipitation-event-definition");continue;}
    const window=b.validWindows?.[metric];
    if(!explicitWindowMatches(window,window)){count("undeclared-valid-window");continue;}
    const start=Date.parse(window.start),end=Date.parse(window.end),issued=Date.parse(f.issuedAt),valid=Date.parse(f.validThrough);
    const run=Date.parse(b.run);
    if(![start,end,issued,valid,run].every(Number.isFinite)||run>issued||start<issued||end>valid||end-start>24*3600000){count("invalid-target-or-run");continue;}
    const normalized={start:new Date(start).toISOString(),end:new Date(end).toISOString(),...(window.endInclusive===true?{endInclusive:true}:{})};
    const key=[b.station,normalized.start,normalized.end,...(normalized.endInclusive?["inclusive"]:[])].join("|");
    const identity=[forecastId,b.model,b.station,metric,b.leadTimeHours,normalized.start,normalized.end,normalized.endInclusive===true].join("|");
    keys.set(identity,(keys.get(identity)??0)+1);
    cases.push({forecastId,b,metric,window:normalized,key,identity,sourceStatus});
    if(!observations[key]||observations[key].status!=="complete"||(metric==="precipitation"&&!observations[key].liquidOccurrence))pending.set(key,{station:b.station,window:normalized});
  }
}
const fixtures=fixturesPath?read(fixturesPath):null;
for(const [key,{station,window}] of pending){
  const due=Date.parse(window.end)+90*60000;
  if(now.getTime()<due){observations[key]={station,window,status:"not-yet-due"};continue;}
  if(windowOutsideLiveRetention(window,now)){observations[key]={...observations[key],station,window,status:"outside-live-retention",reason:"Archive may contain records; no station outage inferred."};continue;}
  const url=new URL(`https://api.weather.gov/stations/${station}/observations`);
  url.searchParams.set("start",window.start);url.searchParams.set("end",window.end);url.searchParams.set("limit","500");
  try{
    const request=async page=>{
      if(fixtures){
        if(!(key in fixtures))throw Error("fixture missing");
        if(page.href===url.href)return fixtures[key];
        if(!(page.href in (fixtures[key].nextPages??{})))throw Error("next-page fixture missing");
        return fixtures[key].nextPages[page.href];
      }
      const r=await fetch(page,{headers:{Accept:"application/geo+json, application/json","User-Agent":"amateur-weather-alerts verification workflow"},signal:AbortSignal.timeout(30000)});if(!r.ok)throw Error("HTTP "+r.status);return r.json();
    };
    const payload=await fetchNwsObservationWindow(url,window,request);
    const quality=stationEvidence(payload.features,window);
    const status=payload.status!=="complete"?"incomplete-pagination":quality.temperatureCoverage.status;
    const liquid=payload.status!=="complete"?{observed:null,status:"incomplete-pagination"}:measurableLiquidOccurrence(payload.features,window);
    observations[key]={station,window,status,source:fixtures?"test-fixture":url.toString(),checkedAt:now.toISOString(),quality,pagination:{status:payload.status,pages:payload.pages,reason:payload.reason},
      liquidOccurrence:typeof liquid.observed==="boolean"?liquid:(typeof observations[key]?.liquidOccurrence?.observed==="boolean"?observations[key].liquidOccurrence:liquid)};
  }catch(e){observations[key]={...observations[key],station,window,status:"request-error",reason:e.message,source:url.toString(),checkedAt:now.toISOString()};}
}
const rows=[],precipitationRows=[];
for(const c of cases){
  if(keys.get(c.identity)>1){count("duplicate-model-case");continue;}
  const o=observations[c.key];
  if(c.metric==="precipitation"){
    const e=o?.liquidOccurrence;
    if(typeof e?.observed!=="boolean"){count(e?.status??o?.status??"gauge-unavailable");continue;}
    const probability=c.b.precipitationProbability;
    precipitationRows.push({forecastId:c.forecastId,model:c.b.model,station:c.b.station,
      leadTimeHours:c.b.leadTimeHours,targetDate:c.b.targetDate,window:c.window,event:c.b.precipitationEvent,
      forecastProbability:probability,observed:e.observed,brierScore:Number(((probability-Number(e.observed))**2).toFixed(4)),proof:e});
    continue;
  }
  if(o?.status!=="complete"){count(o?.status??"observation-unavailable");continue;}
  const r=exactTemperatureBenchmark({...c.b,validWindows:{[c.metric]:c.window}},c.metric,o,c.window);
  if(r.status!=="explicit-window-complete"){count(r.status);continue;}
  rows.push({forecastId:c.forecastId,checkpoint:`${c.b.leadTimeHours}h`,model:c.b.model,run:c.b.run,station:c.b.station,metric:c.metric,leadTimeHours:c.b.leadTimeHours,targetDate:c.b.targetDate,window:c.window,evidenceTier:"explicit-window-complete",sourceStatus:c.sourceStatus,weatherRegime:c.b.weatherRegime??null,...r});
}
const output={schemaVersion:1,asOf:now.toISOString(),methodology:"Exact UTC metric windows declared at issuance; same-station official NWS data and 90/120-minute coverage screen; pairwise matched cases, no automatic weight changes. Source locators do not independently prove forecast data re-extraction.",observations,counts:reasons,scoreRows:rows,comparisons:matchedModelComparisons(rows),precipitationRows,precipitationComparisons:matchedProbabilityComparisons(precipitationRows)};
writeFileSync(outputPath,JSON.stringify(output,null,2)+"\n");
console.log(`Wrote ${outputPath}: ${rows.length} exact-window model metric scores and ${precipitationRows.length} exact precipitation probability scores. Original records untouched.`);
