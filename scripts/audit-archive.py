#!/usr/bin/env python3
"""Read-only official METAR archive diagnostic; does not update the verification ledger."""
import argparse, csv, datetime as dt, io, json, math, urllib.parse, urllib.request
from pathlib import Path

STATIONS = ("KDVK", "KLEX", "KCEU", "KLQK")
def utc(value):
    parsed = dt.datetime.fromisoformat(value.replace("Z", "+00:00"))
    if parsed.tzinfo is None:
        raise ValueError("Timestamp must specify timezone")
    return parsed.astimezone(dt.timezone.utc)
def iso(value):
    return value.isoformat().replace("+00:00","Z") if value else None
def archive_url(start, end):
    # Include the complete final UTC day and filter exact interval locally.
    end_day = end.date() + dt.timedelta(days=1)
    query = [("station", s[1:]) for s in STATIONS]+[("data",d) for d in ("tmpf","p01i","metar")]+[
        ("year1",start.year),("month1",start.month),("day1",start.day),("year2",end_day.year),
        ("month2",end_day.month),("day2",end_day.day),("tz","Etc/UTC"),("format","onlycomma"),
        ("latlon","no"),("elev","no"),("missing","M"),("trace","T"),("direct","no"),
        ("report_type",1),("report_type",2)]
    return "https://mesonet.agron.iastate.edu/cgi-bin/request/asos.py?"+urllib.parse.urlencode(query)
def number(value):
    try:
        result=float(value)
        return result if math.isfinite(result) else None
    except (ValueError,TypeError):
        return None
def summarize(csv_text,start,end,source):
    records=csv.DictReader(io.StringIO(csv_text))
    required={"station","valid","tmpf","p01i","metar"}
    if not required.issubset(records.fieldnames or []):
        raise ValueError("Archive payload lacks expected CSV columns; not an observation result")
    grouped={s:{} for s in STATIONS}
    for row in records:
        station="K"+row["station"].strip()
        if station not in grouped: continue
        try: time=dt.datetime.fromisoformat(row["valid"]).replace(tzinfo=dt.timezone.utc)
        except (ValueError,TypeError):continue
        if not start<=time<end:continue
        # Reject wrong station METAR identifier, do not substitute nearby stations.
        raw=row["metar"].strip()
        if raw and raw!="M" and station not in raw.split()[:3]:continue
        item=grouped[station].setdefault(time,{"temperatures":set(),"gauges":set()})
        temp=number(row["tmpf"])
        if temp is not None:item["temperatures"].add(temp)
        gauge=number(row["p01i"])
        if gauge is not None and gauge>=0:item["gauges"].add(gauge)
        elif row["p01i"].strip()=="T":item["gauges"].add("trace")
    rows=[]
    for station,group in grouped.items():
        samples=[(t,next(iter(v["temperatures"]))) for t,v in sorted(group.items()) if len(v["temperatures"])==1]
        times=[t for t,_ in samples]; n=len(times)
        first,last=(times[0],times[-1]) if n else (None,None)
        mins=lambda delta:round(delta.total_seconds()/60,2)
        first_gap=mins(first-start) if n else None;last_gap=mins(end-last) if n else None
        interior=max((mins(b-a) for a,b in zip(times,times[1:])),default=None)
        status="no-archive-reports" if not group else "complete" if n>=3 and first_gap<=90 and last_gap<=90 and interior is not None and interior<=120 else "incomplete-temperature-coverage"
        vals=[v for _,v in samples]
        gauges=[next(iter(x["gauges"])) for x in group.values() if len(x["gauges"])==1]
        rows.append({"station":station,"archiveStatus":status,"distinctReportTimes":len(group),"numericTemperatureTimes":n,
                     "firstTemperature":iso(first),"lastTemperature":iso(last),"firstGapMinutes":first_gap,"lastGapMinutes":last_gap,
                     "maxInteriorGapMinutes":interior,"observedHighF":max(vals,default=None),"observedLowF":min(vals,default=None),
                     "measurableHourlyReports":sum(isinstance(v,(int,float)) and v>=0.01 for v in gauges),
                     "traceGaugeReports":sum(v=="trace" or isinstance(v,(int,float)) and 0<v<0.01 for v in gauges),
                     "zeroGaugeReports":sum(v==0 for v in gauges),"unknownGaugeReportTimes":len(group)-len(gauges)})
    return {"source":source,"window":{"start":iso(start),"end":iso(end)},"readOnly":True,
            "method":"Iowa Environmental Mesonet ASOS/METAR archive; exact station IDs, UTC half-open window, deduplicated timestamps, ambiguous temperatures excluded. Not an automatic replacement of NWS verification data. Missing archive rows do not prove an outage. Hourly gauges overlap; no storm total inferred.","stations":rows}
def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("--start",required=True);p.add_argument("--end",required=True)
    p.add_argument("--csv",help="Existing IEM CSV for reproducibility; without this, fetch precise station archive")
    p.add_argument("--out",required=True)
    args=p.parse_args();start,end=utc(args.start),utc(args.end)
    if end<=start or end-start>dt.timedelta(days=7):raise ValueError("Use a positive window at most seven days")
    url=archive_url(start,end)
    if args.csv:
        if Path(args.csv).resolve()==Path(args.out).resolve():raise ValueError("Output cannot replace CSV")
        body=Path(args.csv).read_text()
        source={"type":"saved-archive-response","expectedRequest":url}
    else:
        request=urllib.request.Request(url,headers={"User-Agent":"amateur-weather-alerts verification audit"})
        with urllib.request.urlopen(request,timeout=45) as response:body=response.read().decode("utf-8")
        source={"type":"IEM-ASOS-archive","request":url}
    report=summarize(body,start,end,source)
    Path(args.out).write_text(json.dumps(report,indent=2)+"\n")
    print(f"Wrote {args.out}; original verification ledger untouched")
if __name__=="__main__":
    main()
