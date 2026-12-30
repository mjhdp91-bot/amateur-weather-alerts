import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";
import { stationEvidence, temperatureCoverage, legacyCoverage, phasesFromWeather, measuredLiquidInches, collectStationDiagnostics, windowOutsideLiveRetention, benchmarkProvenance, matchedModelComparisons, exactTemperatureBenchmark } from "../lib/verification-quality.mjs";
const window={start:"2026-12-01T00:00:00Z",end:"2026-12-02T00:00:00Z"};
const at=h=>new Date(Date.parse(window.start)+h*3600000).toISOString();
const feature=(h,temp,desc="",gauge=null,rawMessage="")=>({properties:{timestamp:at(h),temperature:{value:temp},textDescription:desc,rawMessage,precipitationLastHour:gauge}});
test("three end-of-window reports do not cover a full day",()=>{
  const r=temperatureCoverage([at(21),at(22),at(23)],window);
  assert.equal(r.status,"incomplete");assert.ok(r.reasons.includes("incomplete-window-edges"));
});
test("edge coverage alone does not validate a long interior gap",()=>{
  const r=temperatureCoverage([at(0),at(1),at(22),at(23)],window);
  assert.equal(r.status,"incomplete");assert.equal(r.maximumInteriorGapMinutes,21*60);
  assert.equal(legacyCoverage({temperatureObservationCount:4,firstObservedAt:at(0),lastObservedAt:at(23)},window).status,"legacy-edges-only");
});
test("deduplicates timestamps, rejects exact closing boundary and flags conflicting temperature",()=>{
  const data=Array.from({length:24},(_,i)=>feature(i,10+i));
  data.push(feature(3,13),feature(5,200),feature(24,400));
  const result=stationEvidence(data,window);
  assert.equal(result.temperatureCoverage.status,"complete");
  assert.equal(result.temperatureCoverage.count,23);
  assert.equal(result.conflictingTemperatureTimestamps,1);
  assert.equal(result.temperatureExtrema.high.observedAt,at(23));
  assert.equal(result.temperatureExtrema.high.temperatureF,91.4);
});
test("phase distinctions do not classify snow showers or freezing drizzle as rain",()=>{
  assert.deepEqual(phasesFromWeather("Snow Showers"),["snow"]);
  assert.deepEqual(phasesFromWeather("Light Freezing Drizzle"),["freezing-rain-or-drizzle"]);
  assert.deepEqual(phasesFromWeather("","KDVK 011200Z AUTO -RASN 2SM OVC001 00/M01 A3000 RMK FZRA"),["rain-or-drizzle","snow"]);
  assert.deepEqual(phasesFromWeather("","KDVK 011200Z AUTO BLSN VCSH 2SM OVC001 RMK SNB1200"),[]);
  assert.deepEqual(phasesFromWeather("","KDVK 011200Z AUTO -PL FZRA 1SM OVC001"),["freezing-rain-or-drizzle","ice-pellets"]);
});
test("separates report-only phase, blank, trace, zero and measurable gauge",()=>{
  const data=[feature(1,0,"Light Snow",{value:0.254,unitCode:"wmoUnit:mm"}),
    feature(2,1,"Rain",null),feature(3,1,"Rain",{value:0.1,unitCode:"wmoUnit:mm"}),
    feature(4,1,"Clear",{value:0,unitCode:"wmoUnit:mm"}),feature(5,1,"",{value:50})];
  const q=stationEvidence(data,window).precipitation;
  assert.equal(q.phaseReportCount,3);assert.equal(q.phases.snow.length,1);assert.equal(q.phases["rain-or-drizzle"].length,2);
  assert.equal(q.measurableGaugeReports,1);assert.equal(q.subThresholdPositiveGaugeReports,1);
  assert.equal(q.zeroGaugeReports,1);assert.equal(q.unknownGaugeReports,2);
  assert.equal(q.measurableLiquidStatus,"observed");assert.equal(measuredLiquidInches({value:0.1,unitCode:"unknown"}),null);
  assert.equal(stationEvidence([feature(2,1,"Rain")],window).precipitation.measurableLiquidStatus,"not-established");
});
test("concurrent failures retain every station in stable order",async()=>{
  const r=await collectStationDiagnostics(["KDVK","KLEX","KCEU","KLQK"],async s=>{
    if(s==="KDVK"){await new Promise(r=>setTimeout(r,15));throw Error("first station error");}
    if(s==="KLEX")throw Error("second station error");
    return {status:"complete"};
  });
  assert.deepEqual(r.map(x=>x.station),["KDVK","KLEX","KCEU","KLQK"]);
  assert.deepEqual(r.map(x=>x.status),["request-error","request-error","complete","complete"]);
  assert.equal(windowOutsideLiveRetention(window,"2026-12-29T00:00:00Z"),true);
});
test("quarantines NBM row with NWS point URL and mismatched model or cycle",()=>{
  assert.equal(benchmarkProvenance({model:"NBM",sourceUrl:"https://api.weather.gov/gridpoints/LMK/1,2/forecast"}),"nbm-attributed-to-nws-point");
  assert.equal(benchmarkProvenance({model:"NWS point forecast",sourceUrl:"https://api.weather.gov/gridpoints/LMK/1,2/forecast"}),"nws-point");
  const b={model:"GFS",run:"2026-12-01T06:00:00Z",sourceUrl:"https://weather.cod.edu/wxdata/forecast/GFS/2026120106/MA/readout/GFSMA_sfc_temp_003.txt.gz"};
  assert.equal(benchmarkProvenance(b),"specific-cod-model-product");
  assert.equal(benchmarkProvenance({...b,model:"RAP"}),"model-source-mismatch");
  assert.equal(benchmarkProvenance({...b,run:"2026-12-01T00:00:00Z"}),"model-run-source-unresolved");
});
test("pairwise comparison uses matching station, period, lead, metric and unique case",()=>{
  const make=(model,forecastId,errorF,other={})=>({model,forecastId,errorF,station:"KDVK",metric:"high",leadTimeHours:24,checkpoint:"24h",evidenceTier:"legacy-rolling-provisional",window,targetDate:"2026-12-01",...other});
  const a=[make("GFS","a",1),make("RAP","a",3),make("GFS","b",99),make("RAP","c",99),make("GFS","d",1),make("GFS","d",2),make("RAP","d",0),make("RAP","a",2,{station:"KLEX"})];
  const pairs=matchedModelComparisons(a);
  assert.equal(pairs.length,1);assert.equal(pairs[0].matchedCases,1);
  assert.equal(pairs[0].modelAStats.maeF,1);assert.equal(pairs[0].modelBStats.maeF,3);
  assert.equal(pairs[0].conclusion,"provisional-or-insufficient-evidence");
});
test("exact temperatures use the declared interval; no rolling-window substitution",()=>{
  const f=Array.from({length:24},(_,i)=>feature(i,i<12?5:15));
  const observed={quality:stationEvidence(f,window)};
  const b={highF:60,lowF:40,validWindows:{high:{start:at(0),end:at(12)},low:{start:at(12),end:at(24)}}};
  assert.equal(exactTemperatureBenchmark(b,"high",observed,window).observedF,41);
  assert.equal(exactTemperatureBenchmark(b,"low",observed,window).observedF,59);
  assert.equal(exactTemperatureBenchmark({...b,validWindows:undefined},"high",observed,window).status,"target-window-unknown");
  assert.equal(exactTemperatureBenchmark(b,"high",observed,{start:at(1),end:at(24)}).status,"outside-checkpoint-window");
});
test("prospective exact-model entry point scores shared valid interval using one archived fixture",()=>{
  const d=mkdtempSync(join(tmpdir(),"verification-exact-test-"));
  const w={start:at(6),end:at(18)};
  const base={run:"2026-11-30T18:00:00Z",region:"kentucky",station:"KDVK",targetDate:"2026-12-01",leadTimeHours:24,validWindows:{high:w}};
  const f={forecastId:"test",issuedAt:at(0),validThrough:at(72),modelBenchmarks:[
    {...base,model:"GFS",highF:50,sourceUrl:"https://weather.cod.edu/wxdata/forecast/GFS/2026113018/MA/readout/GFSMA_sfc_temp_012.txt.gz"},
    {...base,model:"RAP",highF:52,sourceUrl:"https://weather.cod.edu/wxdata/forecast/RAP/2026113018/MA/readout/RAPMA_sfc_temp_012.txt.gz"}]};
  const files=["history","current","result","fixtures"].map(n=>join(d,n+".json"));
  writeFileSync(files[0],JSON.stringify({issues:[]}));writeFileSync(files[1],JSON.stringify(f));
  writeFileSync(files[3],JSON.stringify({[`KDVK|${w.start}|${w.end}`]:{features:Array.from({length:12},(_,i)=>feature(i+6,10))}}));
  execFileSync(process.execPath,["scripts/verify-exact-models.mjs",...files.slice(0,3),`--fixture=${files[3]}`,"--now=2026-12-02T01:30:00Z"],{cwd:new URL("../..",import.meta.url)});
  const result=JSON.parse(readFileSync(files[2]));
  assert.equal(Object.keys(result.observations).length,1);assert.equal(result.scoreRows.length,2);
  assert.equal(result.comparisons[0].matchedCases,1);assert.equal(result.comparisons[0].modelAStats.maeF,0);assert.equal(result.comparisons[0].modelBStats.maeF,2);
});
test("prospective exact-model entry point scores shared valid interval with a multi-page station response",()=>{
  const d=mkdtempSync(join(tmpdir(),"verification-exact-test-"));
  const w={start:at(6),end:at(18)};
  const base={run:"2026-11-30T18:00:00Z",region:"kentucky",station:"KDVK",targetDate:"2026-12-01",leadTimeHours:24,validWindows:{high:w}};
  const f={forecastId:"test",issuedAt:at(0),validThrough:at(72),modelBenchmarks:[
    {...base,model:"GFS",highF:50,sourceUrl:"https://weather.cod.edu/wxdata/forecast/GFS/2026113018/MA/readout/GFSMA_sfc_temp_012.txt.gz"},
    {...base,model:"RAP",highF:52,sourceUrl:"https://weather.cod.edu/wxdata/forecast/RAP/2026113018/MA/readout/RAPMA_sfc_temp_012.txt.gz"}]};
  const files=["history","current","result","fixtures"].map(n=>join(d,n+".json"));
  writeFileSync(files[0],JSON.stringify({issues:[]}));writeFileSync(files[1],JSON.stringify(f));
  const next="https://api.weather.gov/stations/KDVK/observations?cursor=one";
  const next2="https://api.weather.gov/stations/KDVK/observations?cursor=two";
  const rows=Array.from({length:12},(_,i)=>feature(17-i,10));
  writeFileSync(files[3],JSON.stringify({[`KDVK|${w.start}|${w.end}`]:{
    features:rows.slice(0,6),pagination:{next},
    nextPages:{[next]:{features:[...rows.slice(6),feature(5,80)],pagination:{next:next2}}}
  }}));
  execFileSync(process.execPath,["scripts/verify-exact-models.mjs",...files.slice(0,3),`--fixture=${files[3]}`,"--now=2026-12-02T01:30:00Z"],{cwd:new URL("../..",import.meta.url)});
  const result=JSON.parse(readFileSync(files[2]));
  assert.equal(Object.values(result.observations)[0].pagination.pages,2);
  assert.equal(Object.keys(result.observations).length,1);assert.equal(result.scoreRows.length,2);
  assert.equal(result.comparisons[0].matchedCases,1);assert.equal(result.comparisons[0].modelAStats.maeF,0);assert.equal(result.comparisons[0].modelBStats.maeF,2);
});
test("verifier entry point preserves verified checkpoint and diagnoses all expired station requests",()=>{
  const d=mkdtempSync(join(tmpdir(),"verify-retention-test-")),files=["history","current","ledger"].map(n=>join(d,n+".json"));
  const forecast={forecastId:"old",issuedAt:at(0),validThrough:at(72),verification:{checkpoints:[{hours:24,due:at(24)},{hours:48,due:at(48)}]}};
  const preserved={status:"verified",scoringVersion:2,originalScore:"preserve",due:at(24)};
  writeFileSync(files[0],JSON.stringify({issues:[]}));
  writeFileSync(files[1],JSON.stringify(forecast));
  writeFileSync(files[2],JSON.stringify({forecasts:{old:{checkpoints:{"24h":preserved,"48h":{status:"deferred",due:at(48)}}}}}));
  execFileSync(process.execPath,["scripts/verify-forecasts.mjs",...files,"--now=2026-12-29T00:00:00Z"],{cwd:new URL("../..",import.meta.url),stdio:"pipe"});
  const ledger=JSON.parse(readFileSync(files[2]));
  assert.deepEqual(ledger.forecasts.old.checkpoints["24h"],preserved);
  assert.deepEqual(ledger.forecasts.old.checkpoints["48h"].stationDiagnostics.map(x=>[x.station,x.status]),["KDVK","KLEX","KCEU","KLQK"].map(s=>[s,"outside-live-retention"]));
});
test("exact precipitation scoring uses only wholly covered measured gauge intervals",async()=>{
  const {measurableLiquidOccurrence}=await import("../lib/verification-quality.mjs");
  const w={start:at(1),end:at(3)},g=(h,value)=>feature(h,0,"Snow",value===null?null:{value,unitCode:"wmoUnit:mm"});
  assert.equal(measurableLiquidOccurrence([g(1,25.4),g(2,0),g(3,0)],w).observed,false);
  assert.equal(measurableLiquidOccurrence([g(2,0.254),g(3,null)],w).observed,true);
  assert.equal(measurableLiquidOccurrence([g(2,0),g(3,null)],w).observed,null);
  assert.equal(measurableLiquidOccurrence([g(2,0.127),g(3,0.127)],w).observed,true);
  assert.equal(measurableLiquidOccurrence([g(2,0),g(2,1),g(3,0)],w).observed,null);
});
test("new issuance needs exact metric interval or documented exclusion; legacy issue exempt",async()=>{
  const {validateModelWindowContract}=await import("../lib/verification-quality.mjs");
  const f={issuedAt:"2026-12-30T12:00:00Z",validThrough:"2027-01-02T12:00:00Z",modelBenchmarks:[{model:"GFS",run:"2026-12-30T06:00:00Z",station:"KDVK",highF:42,precipitationProbability:0.3}]};
  assert.equal(validateModelWindowContract(f).length,2);
  assert.equal(validateModelWindowContract(f,{allowLegacy:true}).length,0);
  f.modelBenchmarks[0].validWindows={high:{start:"2026-12-30T12:00:00Z",end:"2026-12-31T00:00:00Z",endInclusive:true}};
  f.modelBenchmarks[0].verificationWindowExclusions={precipitation:"Actual probability period could not be confirmed."};
  assert.equal(validateModelWindowContract(f).length,0);
  f.modelBenchmarks[0].validWindows.high.start="2026-12-30T00:00:00Z";
  assert.equal(validateModelWindowContract(f).length,1);
});
test("inclusive temperature endpoint is scored and not paired with half-open intervals",async()=>{
  const {explicitWindowMatches}=await import("../lib/verification-quality.mjs");
  const w={...window,endInclusive:true};
  const f=Array.from({length:25},(_,i)=>feature(i,i===24?40:10));
  const observed={quality:stationEvidence(f,w)};
  const b={highF:100,validWindows:{high:w}};
  assert.equal(exactTemperatureBenchmark(b,"high",observed,w).observedF,104);
  assert.equal(explicitWindowMatches(w,window),false);
  assert.equal(exactTemperatureBenchmark(b,"high",observed,window).status,"outside-checkpoint-window");
});
test("run-specific native NOMADS and ECMWF GRIB paths recognized, incorrect cycles rejected",()=>{
  const b={model:"GFS",run:"2026-12-29T06:00:00Z",sourceUrl:"https://nomads.ncep.noaa.gov/cgi-bin/filter_gfs_0p25.pl?dir=%2Fgfs.20261229%2F06%2Fatmos&file=gfs.t06z.pgrb2.0p25.f009"};
  assert.equal(benchmarkProvenance(b),"specific-native-grib");
  assert.equal(benchmarkProvenance({...b,run:"2026-12-29T00:00:00Z"}),"model-run-source-unresolved");
  assert.equal(benchmarkProvenance({model:"ECMWF IFS",run:"2026-12-29T00:00:00Z",sourceUrl:"https://data.ecmwf.int/forecasts/20261229/00z/ifs/0p25/oper/20261229000000-12h-oper-fc.grib2"}),"specific-native-grib");
});
