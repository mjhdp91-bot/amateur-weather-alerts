// Additional evidence layer. Legacy scores and history stay unchanged.
export const QUALITY_RULES = Object.freeze({ minimumTemperatures: 3, maxEdgeMinutes: 90, maxGapMinutes: 120, measurableInches: 0.01, liveRetentionDays: 7 });
const MS_MIN = 60_000;
const dateMs = value => typeof value === "string" ? Date.parse(value) : NaN;
const iso = value => Number.isFinite(value) ? new Date(value).toISOString() : null;
const inclusiveEnd = window => window?.endInclusive === true;
const resultRound = (value, digits=2) => Number.isFinite(value) ? Number(value.toFixed(digits)) : null;

export function temperatureCoverage(timestamps, window, rules=QUALITY_RULES) {
  const start=dateMs(window?.start), end=dateMs(window?.end);
  if (!Number.isFinite(start) || !Number.isFinite(end) || start>=end) return {status:"unknown-window"};
  const times=[...new Set(timestamps.map(dateMs).filter(t=>Number.isFinite(t)&&t>=start&&(t<end||inclusiveEnd(window)&&t===end)))].sort((a,b)=>a-b);
  const count=times.length;
  const first=times[0], last=times.at(-1);
  const firstGap=count?(first-start)/MS_MIN:null, lastGap=count?(end-last)/MS_MIN:null;
  const maximumInteriorGap=count>1?Math.max(...times.slice(1).map((t,i)=>(t-times[i])/MS_MIN)):null;
  const reasons=[];
  if(count<rules.minimumTemperatures)reasons.push("insufficient-temperature-observations");
  if(firstGap===null||firstGap>rules.maxEdgeMinutes||lastGap>rules.maxEdgeMinutes)reasons.push("incomplete-window-edges");
  if(maximumInteriorGap===null||maximumInteriorGap>rules.maxGapMinutes)reasons.push("interior-gap-or-unknown");
  return {status:reasons.length?"incomplete":"complete",count,first:iso(first),last:iso(last),firstGapMinutes:resultRound(firstGap),lastGapMinutes:resultRound(lastGap),maximumInteriorGapMinutes:resultRound(maximumInteriorGap),reasons};
}
export function legacyCoverage(observed, window, rules=QUALITY_RULES) {
  if(observed?.quality?.temperatureCoverage) return observed.quality.temperatureCoverage;
  const start=dateMs(window?.start), end=dateMs(window?.end), first=dateMs(observed?.firstObservedAt), last=dateMs(observed?.lastObservedAt);
  const count=observed?.temperatureObservationCount;
  if(!Number.isFinite(start)||!Number.isFinite(end)||start>=end||!Number.isFinite(first)||!Number.isFinite(last)||!Number.isFinite(count)) return {status:"unknown-legacy",count:count??null};
  const firstGap=(first-start)/MS_MIN,lastGap=(end-last)/MS_MIN;
  const complete=count>=rules.minimumTemperatures&&firstGap>=0&&lastGap>=0&&firstGap<=rules.maxEdgeMinutes&&lastGap<=rules.maxEdgeMinutes&&first<=last;
  return {status:complete?"legacy-edges-only":"incomplete",count,first:iso(first),last:iso(last),firstGapMinutes:resultRound(firstGap),lastGapMinutes:resultRound(lastGap),maximumInteriorGapMinutes:null,
    reasons:complete?["temperature-specific timestamps and interior gaps unavailable"]:["legacy edge or sample-count screen failed"]};
}
export function windowOutsideLiveRetention(window, now, rules=QUALITY_RULES){
  const start=dateMs(window?.start), end=dateMs(window?.end), t=now instanceof Date?now.getTime():dateMs(now);
  if(![start,end,t].every(Number.isFinite))return false;
  return start<t-rules.liveRetentionDays*24*60*MS_MIN;
}

// Decode present weather only, not future remarks such as SNB/E or "vicinity".
// Plain snow showers are not rain. Freezing drizzle/rain are freezing precipitation.
export function phasesFromWeather(description="", rawMetar="") {
  const phases=new Set();
  let text=String(description).toLowerCase();
  if(/freezing\s+(rain|drizzle)/.test(text)){phases.add("freezing-rain-or-drizzle");text=text.replace(/freezing\s+(rain|drizzle)/g," ");}
  if(/\brain\b|\bdrizzle\b/.test(text))phases.add("rain-or-drizzle");
  if(/\bsnow\b|\bflurries\b|\bsnow grains\b/.test(text))phases.add("snow");
  if(/\bsleet\b|\bice pellets\b/.test(text))phases.add("ice-pellets");
  if(/\bhail\b/.test(text))phases.add("hail");
  const tokens=String(rawMetar).toUpperCase().split(/\s+/);
  for(const token of tokens.slice(0,tokens.indexOf("RMK")<0?undefined:tokens.indexOf("RMK"))){
    const m=token.match(/^[-+]?(?:(FZ|SH|TS|BL|DR|MI|PR|BC))?((?:DZ|RA|SN|SG|IC|PL|GR|GS|UP)+)$/);
    if(!m)continue;
    const descriptor=m[1],codes=m[2].match(/.{2}/g);
    // Blowing/drifting snow is not necessarily falling precipitation.
    if(["BL","DR"].includes(descriptor))continue;
    for(const code of codes){
      if(code==="RA"||code==="DZ") phases.add(descriptor==="FZ"?"freezing-rain-or-drizzle":"rain-or-drizzle");
      if(code==="SN"||code==="SG") phases.add("snow");
      if(code==="PL") phases.add("ice-pellets");
      if(code==="GR"||code==="GS") phases.add("hail");
      if(code==="UP"||code==="IC") phases.add("unknown-precipitation");
    }
  }
  return [...phases].sort();
}
export function measuredLiquidInches(measurement){
  const v=measurement?.value, u=String(measurement?.unitCode??"").toLowerCase();
  if(!Number.isFinite(v)||v<0)return null;
  if(u.endsWith(":mm")||u.includes("millimeter"))return v/25.4;
  if(u.endsWith(":cm")||u.includes("centimeter"))return v/2.54;
  if(u.endsWith(":m")||u==="m"||u.includes("meter"))return v/0.0254;
  if(u.endsWith(":in")||u.includes("[in_i]")||u.includes("inch"))return v;
  // Unknown units must never be guessed for measurement verification.
  return null;
}
export function stationEvidence(features, window, rules=QUALITY_RULES) {
  const start=dateMs(window?.start), end=dateMs(window?.end);
  const rows=features.map(f=>f?.properties??f).filter(f=>{
    const t=dateMs(f?.timestamp);return Number.isFinite(t)&&t>=start&&(t<end||inclusiveEnd(window)&&t===end);
  });
  const groups=new Map();
  for(const f of rows){
    const t=iso(dateMs(f.timestamp));
    const group=groups.get(t)??{timestamp:t,temperatures:[],phases:new Set(),gauge:[]};
    if(Number.isFinite(f.temperature?.value))group.temperatures.push(f.temperature.value*1.8+32);
    const wx=Array.isArray(f.presentWeather)?f.presentWeather:[];
    const description=[f.textDescription??"",...wx.map(w=>w?.weather??"")].join(" ");
    const codes=wx.map(w=>w?.rawString??"").join(" ");
    for(const phase of [...phasesFromWeather(description,f.rawMessage??""),...phasesFromWeather("",codes)])group.phases.add(phase);
    const gauge=measuredLiquidInches(f.precipitationLastHour);
    if(gauge!==null)group.gauge.push(gauge);
    groups.set(t,group);
  }
  const unique=[...groups.values()].sort((a,b)=>a.timestamp.localeCompare(b.timestamp));
  const temp=unique.filter(f=>f.temperatures.length && new Set(f.temperatures).size===1);
  const coverage=temperatureCoverage(temp.map(f=>f.timestamp),window,rules);
  const sorted=temp.map(f=>({timestamp:f.timestamp,tempF:f.temperatures[0]}));
  const extreme=(high)=>sorted.reduce((best,x)=>!best||(high?x.tempF>best.tempF:x.tempF<best.tempF)?x:best,null);
  const phases={};let phaseReportCount=0,unknownGauge=0,zeroGauge=0,traceGauge=0,measurableGauge=0,maxHourly=null;
  for(const f of unique){
    if(f.phases.size)phaseReportCount++;
    for(const phase of f.phases)(phases[phase]??=[]).push(f.timestamp);
    const gauges=[...new Set(f.gauge)];
    if(gauges.length!==1){unknownGauge++;continue;}
    const v=gauges[0];
    maxHourly=maxHourly===null?v:Math.max(maxHourly,v);
    if(v>=rules.measurableInches-1e-8)measurableGauge++;
    else if(v>0)traceGauge++;
    else zeroGauge++;
  }
  const formatExtreme=x=>x?{temperatureF:resultRound(x.tempF,1),observedAt:x.timestamp}:null;
  return {temperatureCoverage:coverage, temperatureExtrema:{high:formatExtreme(extreme(true)),low:formatExtreme(extreme(false))},
    temperatureSamples:sorted.map(x=>({timestamp:x.timestamp,temperatureF:resultRound(x.tempF,3)})),
    reportCount:unique.length,conflictingTemperatureTimestamps:unique.filter(f=>new Set(f.temperatures).size>1).length,
    precipitation:{phaseReportCount,phases,phaseStatus:phaseReportCount?"reported":"not-established",measurableLiquidStatus:measurableGauge?"observed":"not-established",measurableGaugeReports:measurableGauge,subThresholdPositiveGaugeReports:traceGauge,zeroGaugeReports:zeroGauge,unknownGaugeReports:unknownGauge,maximumHourlyLiquidInches:resultRound(maxHourly,3),gaugeRule:"Do not sum overlapping hourly reports; no snow-depth or liquid storm total inferred."}};
}
export async function collectStationDiagnostics(stations, request) {
  // Promise.allSettled retains every outcome in fixed input order, not completion order.
  const results=await Promise.allSettled(stations.map(s=>Promise.resolve().then(()=>request(s))));
  return results.map((r,i)=>r.status==="fulfilled"
    ? {station:stations[i],...r.value}
    : {station:stations[i],status:"request-error",reason:String(r.reason?.message??r.reason)});
}

// A source locator is an audit flag, not independent validation of the original values.
export function benchmarkProvenance(b) {
  let url;try{url=new URL(b?.sourceUrl);}catch{return "missing-source";}
  if(url.protocol!=="https:")return "unverified-source";
  const host=url.hostname.toLowerCase(), path=url.pathname.toLowerCase();
  if(b.model==="NBM"){
    if(host==="api.weather.gov"||host.endsWith(".weather.gov")&&path.includes("/forecast"))return "nbm-attributed-to-nws-point";
    if((host==="nomads.ncep.noaa.gov"||host.endsWith(".amazonaws.com"))&&/blend\.20\d{6}.*blend_nb[se]tx/.test(path))return "specific-nbm-bulletin";
    return "nbm-source-unresolved";
  }
  if(b.model==="NWS point forecast")return host==="api.weather.gov"&&path.includes("/forecast")?"nws-point":"nws-point-source-unresolved";
  if(host==="weather.cod.edu"&&path.startsWith("/wxdata/forecast/")&&/\/20\d{8}\//.test(path)){
    const expected={"WOOF-NAM":"nam","NAM 3-km Nest":"namnest","GEM-RDPS":"rdps","GEM-GDPS":"gdps","ECMWF IFS":"ecmwf"}[b.model]??String(b.model??"").toLowerCase();
    if(path.split("/")[3]!==expected)return "model-source-mismatch";
    const encoded=path.match(/\/(20\d{8})\//)?.[1];
    const runText=String(b.run??"").match(/^(20\d{2})-(\d{2})-(\d{2})[T ](\d{2})/);
    if(!runText||runText.slice(1).join("")!==encoded)return "model-run-source-unresolved";
    return "specific-cod-model-product";
  }
  // Recognize run-specific native products emitted by the local GRIB workflow.
  const runText=String(b.run??"").match(/^(20\d{2})-(\d{2})-(\d{2})[T ](\d{2})/);
  if(runText){
    const date=runText.slice(1,4).join(""),hour=runText[4];
    const noaa={"HRRR":["filter_hrrr_2d.pl","hrrr"],"RAP":["filter_rap.pl","rap"],"NAM":["filter_nam.pl","nam"],"NAM 3-km Nest":["filter_nam_conusnest.pl","nam"],"GFS":["filter_gfs_0p25.pl","gfs"],"GEFS":["filter_gefs_atmos_0p50a.pl","gefs"]}[b.model];
    if(host==="nomads.ncep.noaa.gov"&&noaa&&path.endsWith("/"+noaa[0])){
      const dir=(url.searchParams.get("dir")??"").toLowerCase(),file=(url.searchParams.get("file")??"").toLowerCase();
      const prefix=b.model==="GEFS"?/^(ge(?:avg|spr|c00|p\d{2})|gefs)/:new RegExp("^"+noaa[1]+"\\.");
      if(dir.includes("/"+noaa[1]+"."+date)&&prefix.test(file)&&file.includes("t"+hour+"z"))return "specific-native-grib";
      return "model-run-source-unresolved";
    }
    if(b.model==="ECMWF IFS"&&host==="data.ecmwf.int"&&path.startsWith("/forecasts/"+date+"/"+hour+"z/")&&path.includes("/ifs/")&&path.includes(date+hour+"0000-")&&path.endsWith(".grib2"))return "specific-native-grib";
  }
  // General viewers and other unverified sources are context only, not a strong model attribution.
  return "source-locator-only";
}

export function explicitWindowMatches(a,b){
  const aStart=dateMs(a?.start),aEnd=dateMs(a?.end),bStart=dateMs(b?.start),bEnd=dateMs(b?.end);
  return [aStart,aEnd,bStart,bEnd].every(Number.isFinite)&&aEnd>aStart&&bEnd>bStart&&aStart===bStart&&aEnd===bEnd&&inclusiveEnd(a)===inclusiveEnd(b);
}
export function errorStats(errors) {
  const v=errors.filter(Number.isFinite);
  return {sampleCount:v.length,meanErrorF:v.length?resultRound(v.reduce((s,e)=>s+e,0)/v.length):null,maeF:v.length?resultRound(v.reduce((s,e)=>s+Math.abs(e),0)/v.length):null,rmseF:v.length?resultRound(Math.sqrt(v.reduce((s,e)=>s+e*e,0)/v.length)):null};
}
export function matchedModelComparisons(rows,minimumSamples=10){
  // Each comparison uses identical cases, station, metric, and checkpoint lead.
  const cohorts=new Map();
  for(const r of rows){
    const key=[r.station,r.metric,r.leadTimeHours,r.evidenceTier].join("|");
    if(!cohorts.has(key))cohorts.set(key,new Map());
    const models=cohorts.get(key);
    if(!models.has(r.model))models.set(r.model,new Map());
    const cases=models.get(r.model);
    const caseKey=[r.forecastId,r.checkpoint,r.window?.start,r.window?.end,inclusiveEnd(r.window)].join("|");
    // Multiple distinct runs/values for the same model and case are ambiguous; exclude both, never select the better result.
    if(cases.has(caseKey))cases.set(caseKey,null);else cases.set(caseKey,r);
  }
  const output=[];
  for(const [key,models] of cohorts){
    const [station,metric,leadTimeHours,evidenceTier]=key.split("|");
    const names=[...models.keys()].sort();
    for(let i=0;i<names.length;i++)for(let j=i+1;j<names.length;j++){
      const a=models.get(names[i]),b=models.get(names[j]);
      const pairs=[...a.entries()].flatMap(([k,v])=>v&&b.get(k)&&Number.isFinite(v.errorF)&&Number.isFinite(b.get(k).errorF)?[[v,b.get(k)]]:[]);
      if(!pairs.length)continue;
      const distinctDates=new Set(pairs.map(p=>p[0].targetDate??p[0].window?.start?.slice(0,10))).size;
      const statsA=errorStats(pairs.map(p=>p[0].errorF)),statsB=errorStats(pairs.map(p=>p[1].errorF));
      output.push({station,metric,leadTimeHours:Number(leadTimeHours),evidenceTier,modelA:names[i],modelB:names[j],matchedCases:pairs.length,distinctTargetDates:distinctDates,modelAStats:statsA,modelBStats:statsB,maeDifferenceAminusB:resultRound(statsA.maeF-statsB.maeF),
        conclusion:evidenceTier==="explicit-window-complete"&&distinctDates>=minimumSamples?"matched-evidence-review":"provisional-or-insufficient-evidence",weightChange:"none"});
    }
  }
  return output.sort((a,b)=>a.station.localeCompare(b.station)||a.leadTimeHours-b.leadTimeHours||a.metric.localeCompare(b.metric)||b.matchedCases-a.matchedCases||a.modelA.localeCompare(b.modelA)||a.modelB.localeCompare(b.modelB));
}

// Require the model's intended metric interval and observation window to align.
// A historical day label, run timestamp, or nominal lead is not an exact metric interval.
export function exactTemperatureBenchmark(benchmark, metric, observed, checkpointWindow, rules=QUALITY_RULES){
  const window=benchmark.validWindows?.[metric];
  const forecastF=benchmark[metric==="high"?"highF":"lowF"];
  if(!Number.isFinite(forecastF))return {status:"no-forecast-value"};
  if(!explicitWindowMatches(window,window))return {status:"target-window-unknown"};
  const start=dateMs(window.start),end=dateMs(window.end);
  const forecastIssuedAt=dateMs(benchmark.issuedAt);
  if(Number.isFinite(forecastIssuedAt)&&start<forecastIssuedAt)return {status:"target-starts-before-issuance"};
  if(!explicitWindowMatches(checkpointWindow,checkpointWindow)||start<dateMs(checkpointWindow?.start)||end>dateMs(checkpointWindow?.end)||(end===dateMs(checkpointWindow?.end)&&inclusiveEnd(window)&&!inclusiveEnd(checkpointWindow)))return {status:"outside-checkpoint-window"};
  const all=observed?.quality?.temperatureSamples;
  if(!Array.isArray(all))return {status:"temperature-timestamps-unavailable"};
  const rows=all.filter(s=>dateMs(s.timestamp)>=start&&(dateMs(s.timestamp)<end||inclusiveEnd(window)&&dateMs(s.timestamp)===end)&&Number.isFinite(s.temperatureF));
  const coverage=temperatureCoverage(rows.map(s=>s.timestamp),window,rules);
  if(coverage.status!=="complete")return {status:"incomplete-target-window",coverage};
  const sorted=rows.sort((a,b)=>a.timestamp.localeCompare(b.timestamp));
  const extreme=sorted.reduce((best,x)=>!best||(metric==="high"?x.temperatureF>best.temperatureF:x.temperatureF<best.temperatureF)?x:best,null);
  return {status:"explicit-window-complete",window,coverage,observedF:extreme.temperatureF,observedAt:extreme.timestamp,forecastF,errorF:resultRound(extreme.temperatureF-forecastF,2)};
}

// A precise measurable-liquid event needs gauge periods, not a weather description.
// Only intervals wholly inside the issued window are eligible; an exact
// non-overlapping hourly chain is required to confidently score a dry event.
export function measurableLiquidOccurrence(features, window, rules=QUALITY_RULES){
  if(!explicitWindowMatches(window,window))return {observed:null,status:"unknown-window"};
  const start=dateMs(window.start),end=dateMs(window.end),hour=3600000;
  const intervals=new Map();
  for(const feature of features){
    const f=feature?.properties??feature, t=dateMs(f?.timestamp);
    if(!Number.isFinite(t)||t-hour<start||t>end)continue;
    const value=measuredLiquidInches(f.precipitationLastHour);
    if(value===null)continue;
    if(!intervals.has(t))intervals.set(t,new Set());
    intervals.get(t).add(value);
  }
  const amounts=new Map([...intervals].filter(([,v])=>v.size===1).map(([t,v])=>[t,[...v][0]]));
  for(const [t,v] of amounts)if(v>=rules.measurableInches-1e-8)return {observed:true,status:"single-interval-measurable",proof:{endingAt:iso(t),liquidInches:resultRound(v,4)},totalInches:null};
  // Find entire exactly tiled hour intervals. Missing, discordant, overlapping
  // reports, or a non-hour-aligned target cannot establish absence.
  if((end-start)%hour!==0)return {observed:null,status:"target-not-exactly-hour-tiled",totalInches:null};
  let sum=0;
  for(let t=start+hour;t<=end;t+=hour){
    if(!amounts.has(t))return {observed:null,status:"incomplete-gauge-intervals",totalInches:null};
    sum+=amounts.get(t);
  }
  return {observed:sum>=rules.measurableInches-1e-8,status:"complete-nonoverlapping-hourly-coverage",totalInches:resultRound(sum,4)};
}
export function matchedProbabilityComparisons(rows,minimumDates=10){
  const groups=new Map();
  for(const r of rows){
    if(!Number.isFinite(r.brierScore)||typeof r.observed!=="boolean")continue;
    const k=[r.station,r.leadTimeHours,r.event].join("|");
    if(!groups.has(k))groups.set(k,new Map());
    const models=groups.get(k);
    if(!models.has(r.model))models.set(r.model,new Map());
    const m=models.get(r.model);
    const key=[r.forecastId,r.window.start,r.window.end].join("|");
    m.set(key,m.has(key)?null:r);
  }
  const out=[];
  for(const [k,models] of groups){
    const [station,lead,event]=k.split("|"),names=[...models.keys()].sort();
    for(let i=0;i<names.length;i++)for(let j=i+1;j<names.length;j++){
      const a=models.get(names[i]),b=models.get(names[j]);
      const pairs=[...a].flatMap(([id,x])=>x&&b.get(id)&&x.observed===b.get(id).observed?[[x,b.get(id)]]:[]);
      if(!pairs.length)continue;
      const d=new Set(pairs.map(([x])=>x.targetDate)).size;
      const mean=index=>resultRound(pairs.reduce((s,p)=>s+p[index].brierScore,0)/pairs.length,4);
      out.push({station,leadTimeHours:Number(lead),event,modelA:names[i],modelB:names[j],matchedCases:pairs.length,distinctTargetDates:d,modelABrier:mean(0),modelBBrier:mean(1),conclusion:d>=minimumDates?"matched-evidence-review":"insufficient-evidence",weightChange:"none"});
    }
  }
  return out.sort((a,b)=>a.station.localeCompare(b.station)||a.leadTimeHours-b.leadTimeHours||b.matchedCases-a.matchedCases||a.modelA.localeCompare(b.modelA)||a.modelB.localeCompare(b.modelB));
}

// Applies to issues prepared after the approved installation. Earlier locked
// forecasts remain valid and must not be retrofitted with guessed intervals.
export const MODEL_WINDOW_POLICY_EFFECTIVE_AT = "2026-12-29T13:10:00Z";
export function validateModelWindowContract(forecast,{allowLegacy=false}={}){
  if(allowLegacy||!Number.isFinite(dateMs(forecast?.issuedAt))||dateMs(forecast.issuedAt)<dateMs(MODEL_WINDOW_POLICY_EFFECTIVE_AT))return [];
  const errors=[];
  const issue=dateMs(forecast.issuedAt),through=dateMs(forecast.validThrough);
  const metricFields={high:"highF",low:"lowF",precipitation:"precipitationProbability"};
  for(const [index,b] of (Array.isArray(forecast.modelBenchmarks)?forecast.modelBenchmarks:[]).entries()){
    const label=`modelBenchmarks[${index}]`;
    for(const [metric,field] of Object.entries(metricFields)){
      if(!Number.isFinite(b[field]))continue;
      const w=b.validWindows?.[metric],why=b.verificationWindowExclusions?.[metric];
      const reason=typeof why==="string"&&why.trim().length>=8;
      if(w&&reason){errors.push(`${label} ${metric}: use a declared interval or an exclusion, not both`);continue;}
      if(!w){if(!reason)errors.push(`${label} ${metric}: capture the actual issued validWindows.${metric} or document verificationWindowExclusions.${metric}`);continue;}
      const start=dateMs(w.start),end=dateMs(w.end),run=dateMs(b.run);
      if(!explicitWindowMatches(w,w)||!/Z$/.test(w.start)||!/Z$/.test(w.end)||start<issue||end>through||end-start>86400000
        ||(w.endInclusive!==undefined&&typeof w.endInclusive!=="boolean")){
        errors.push(`${label} ${metric}: valid window must be an explicit UTC interval inside forecast validity, at most 24 hours`);continue;
      }
      if(!Number.isFinite(run)||run>issue||!b.station)errors.push(`${label} ${metric}: exact score requires a known pre-issuance run and station`);
      if(metric==="precipitation"&&(b.precipitationEvent!=="measurable-liquid-equivalent"||w.endInclusive===true||b[field]<0||b[field]>1))errors.push(`${label} precipitation: declare measurable-liquid-equivalent probability (0–1) for a half-open window, or exclude`);
    }
  }
  return errors;
}
