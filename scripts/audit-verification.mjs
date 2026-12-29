import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";
import { REGION_CONFIG } from "./lib/forecast-accuracy.mjs";
import { QUALITY_RULES, legacyCoverage, windowOutsideLiveRetention, benchmarkProvenance, exactTemperatureBenchmark, errorStats, matchedModelComparisons } from "./lib/verification-quality.mjs";

const [historyPath="forecast-history.json",currentPath="forecast.json",ledgerPath="forecast-verifications.json",outputPath="verification-audit.json"]=process.argv.slice(2).filter(x=>!x.startsWith("--"));
const asOf=process.argv.find(x=>x.startsWith("--as-of="))?.slice(8)??new Date().toISOString();
if(!Number.isFinite(Date.parse(asOf)))throw new Error("Invalid --as-of");
const outputs=[historyPath,currentPath,ledgerPath].map(x=>resolve(x));if(outputs.includes(resolve(outputPath)))throw new Error("Audit output must not replace input files");
const read=p=>JSON.parse(readFileSync(p,"utf8"));
const history=read(historyPath),current=read(currentPath),ledger=read(ledgerPath);
const forecasts=new Map((history.issues??[]).filter(i=>i.originalForecast).map(i=>[i.forecastId,i.originalForecast]));
forecasts.set(current.forecastId,current);
const statuses={},coverageCounts={},sourceCounts={},outcomeCounts={},qualityByStation={},deferredCases=[],stationTemps=[],rows=[],rejections={},precipitationCases=[],mismatches=[];
const add=(o,k)=>o[k]=(o[k]??0)+1;
function savedWindow(c){const end=Date.parse(c.due);return c.window??(Number.isFinite(end)?{start:new Date(end-86400000).toISOString(),end:new Date(end).toISOString()}:null);}
function modelIdentity(b){return [b.model,b.run,b.region,b.station??"",b.targetDate,b.leadTimeHours].join("|");}
function localDate(t,tz="America/New_York"){return new Intl.DateTimeFormat("en-CA",{year:"numeric",month:"2-digit",day:"2-digit",timeZone:tz}).format(new Date(t));}
const specific=new Set(["specific-nbm-bulletin","specific-cod-model-product","specific-native-grib","nws-point"]);
for(const [forecastId,record] of Object.entries(ledger.forecasts??{})){
  const forecast=forecasts.get(forecastId);if(!forecast)continue;
  const benchmarks=forecast.modelBenchmarks??[];
  const byIdentity=new Map();
  for(const b of benchmarks){const k=modelIdentity(b);if(!byIdentity.has(k))byIdentity.set(k,[]);byIdentity.get(k).push(b);}
  for(const [checkpoint,c] of Object.entries(record.checkpoints??{})){
    add(statuses,c.status??"pending");const hours=Number(checkpoint.replace("h","")),window=savedWindow(c);
    if(c.status==="deferred"){deferredCases.push({forecastId,checkpoint,window,reason:c.reason??null,diagnosis:windowOutsideLiveRetention(window,asOf)?"outside-live-retention":"not-confirmed",stationDiagnostics:c.stationDiagnostics??null});}
    if(c.status!=="verified")continue;
    const stationMap=new Map();
    for(const [region,r] of Object.entries(c.regions??{})){
      for(const [station,s] of Object.entries(r.stationScores??{})){
        const observed=s.observed??{},coverage=legacyCoverage(observed,window);
        stationMap.set(station,{observed,coverage,region});
        add(coverageCounts,coverage.status);
        const byStation=qualityByStation[station]??={};add(byStation,coverage.status);
        for(const [metric,score] of [["high",s.highTemperature],["low",s.lowTemperature]]){
          if(!Number.isFinite(score?.errorF))continue;
          stationTemps.push({station,region,metric,leadTimeHours:hours,coverage:coverage.status,errorF:score.errorF,rangeHit:score.withinRange,rangeWidthF:score.rangeWidthF});
        }
        const q=observed.quality?.precipitation;
        // Legacy combined rainReports cannot be decomposed into rain versus snow.
        const phase=q?.phaseStatus??"legacy-combined-unknown";
        const measurable=q?.measurableLiquidStatus??(Number.isFinite(observed.maximumHourlyPrecipitationIn)&&observed.maximumHourlyPrecipitationIn>=QUALITY_RULES.measurableInches?"observed-in-saved-hourly-field":"not-established");
        add(outcomeCounts,phase+"|"+measurable);
        precipitationCases.push({forecastId,checkpoint,station,phase,measurable,legacyCombinedReports:observed.rainReports??null,maximumHourlyInches:observed.maximumHourlyPrecipitationIn??null});
      }
      const day=r.forecastDay??forecast.regions?.[region]?.days?.[hours/24-1];
      if(day?.date&&window?.start&&window?.end) {
        const startLocalDate=localDate(window.start),endLocalDate=localDate(window.end);
        if(startLocalDate!==day.date||endLocalDate!==day.date)mismatches.push({forecastId,checkpoint,region,targetDate:day.date,startLocalDate,endLocalDate,reason:"rolling 24h intervals are not explicit daytime/following-night target intervals"});
      }
    }
    for(const scored of c.modelScores??[]){
      const candidates=byIdentity.get(modelIdentity(scored))??[];
      if(candidates.length!==1){add(rejections,candidates.length?"ambiguous-source-benchmark":"no-matching-source-benchmark");continue;}
      const b=candidates[0],sourceStatus=benchmarkProvenance(b);add(sourceCounts,sourceStatus);
      if(!specific.has(sourceStatus)){add(rejections,sourceStatus);continue;}
      if(!b.station||!REGION_CONFIG[b.region]?.stations.includes(b.station)){add(rejections,"regional-or-invalid-station-benchmark");continue;}
      if(b.leadTimeHours!==hours){add(rejections,"nominal-lead-mismatch");continue;}
      const s=stationMap.get(b.station);
      if(!s||!["complete","legacy-edges-only"].includes(s.coverage.status)){add(rejections,"station-coverage-insufficient");continue;}
      for(const [metric,errorF] of [["high",scored.highErrorF],["low",scored.lowErrorF]]){
        if(!Number.isFinite(errorF))continue;
        const exact=exactTemperatureBenchmark({...b,issuedAt:forecast.issuedAt},metric,s.observed,window);
        const exactOk=exact.status==="explicit-window-complete";
        // A legacy rolling error is valid only as descriptive, provisional evidence,
        // never as proof of a correctly timed day/night model score.
        // Model row provenance is source-specific but not independently re-extracted.
        if(!exactOk&&exact.status!=="target-window-unknown"){add(rejections,exact.status);continue;}
        rows.push({forecastId,checkpoint,model:b.model,station:b.station,metric,leadTimeHours:hours,targetDate:b.targetDate,weatherRegime:b.weatherRegime??scored.weatherRegime,sourceStatus,
          evidenceTier:exactOk?"explicit-window-complete":"legacy-rolling-provisional",
          errorF:exactOk?exact.errorF:errorF,window:exactOk?exact.window:window,coverage:s.coverage.status});
      }
    }
  }
}
const tempSummary={};for(const station of [...new Set(stationTemps.map(x=>x.station))].sort()){
  tempSummary[station]={};
  for(const metric of ["high","low"]){
    const all=stationTemps.filter(x=>x.station===station&&x.metric===metric);
    const screened=all.filter(x=>["complete","legacy-edges-only"].includes(x.coverage));
    const summary=a=>({...errorStats(a.map(x=>x.errorF)),rangeCoveragePct:a.length?Math.round(1000*a.filter(x=>x.rangeHit).length/a.length)/10:null,within3FPct:a.length?Math.round(1000*a.filter(x=>Math.abs(x.errorF)<=3).length/a.length)/10:null});
    tempSummary[station][metric]={savedRolling:summary(all),coverageScreenedRolling:summary(screened)};
  }
}
const pairs=matchedModelComparisons(rows);
const output={schemaVersion:1,asOf,ledgerGeneratedAt:ledger.generatedAt??null,readOnly:true,methodology:{
  originalScores:"Original forecast and ledger files retained; no weights or forecasts changed.",
  coverage:"90-minute edge screen, 120-minute maximum interior temperature gap for new observations; old summaries can only pass the edge screen and are not fully verified.",
  temperatureTiming:"Rolling 24-hour historical scores remain descriptive only; exact metric windows must be supplied at issuance and covered by timestamped temperature data.",
  models:"Pairwise matched cases: same station, nominal checkpoint lead, metric, exact verification case/window; separate source-specific candidate rows; no global winner or automatic weights. Model-source locator is not an independent re-extraction.",
  precipitation:"Legacy combined reports cannot separate phase; measurable hourly liquid evidence >=0.01 inch is distinct from qualitative occurrence; no total inferred from overlapping windows.",
  errorSign:"Observed minus forecast midpoint/model temperature: negative means forecast too warm."},
  checkpointStatuses:statuses,stationCoverage:coverageCounts,qualityByStation,temperatureByStation:tempSummary,
  historicalTimingWarnings:{count:mismatches.length,examples:mismatches.slice(-12)},
  deferredCases,sourceCounts,modelExclusions:rejections,modelComparison:{eligibleRows:rows.length,exactWindowRows:rows.filter(x=>x.evidenceTier==="explicit-window-complete").length,provisionalRows:rows.filter(x=>x.evidenceTier==="legacy-rolling-provisional").length,pairwise:pairs,modelWeightsChanged:false},
  precipitationEvidence:{counts:outcomeCounts,cases:precipitationCases}};
writeFileSync(outputPath,JSON.stringify(output,null,2)+"\n");
console.log(`Wrote ${outputPath}: ${statuses.verified??0} preserved verified checkpoints, ${rows.length} comparison rows, ${pairs.length} matched pairwise groups. No input files modified.`);
