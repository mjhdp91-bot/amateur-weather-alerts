# Verification quality and exact model verification

This adds a conservative evidence layer without changing existing published forecast issues, historical scores, or model weights. The workflow adds two separate outputs, `verification-audit.json` and `verification-exact-models.json`, after the regular verification step. Neither output drives forecast weights.

## What changes and why

* New live checkpoints require at least 3 unique numeric temperature timestamps, both edges within 90 minutes and no interior gap over 120 minutes. These are a transparent coverage screen, not proof that every extreme was captured. Duplicate or contradictory temperatures are not counted as independent observations. Requests outside the NWS live API's seven-day retention are deferred as archive-needed; all four stations' outcomes are kept in fixed order. No station is silently substituted; existing verified checkpoints are frozen. The historical audit flags old records with incomplete coverage but does not erase their original score.
* New records preserve actual temperature extrema timestamps and separate rain/drizzle, snow, freezing precipitation, ice pellets and unknown phase from liquid-equivalent gauge evidence. A gauge reading at least 0.01 inch is measurable hourly liquid equivalent, not snow depth; a blank is unknown, zero only represents that reported gauge interval, and overlapping intervals are not summed. Existing combined precip occurrence scores are retained for compatibility; they are **not rainfall-only scores**. Do not use these legacy values for phase-specific decisions.
* Audit historical model comparisons on the same station, forecast issue, target, nominal 24/48/72-hour checkpoint, and metric. Source-specific COD readouts, identified NBM bulletin paths and labeled NWS point forecasts are separate; broad source locators, missing station IDs, ambiguous duplicate rows and NBM rows citing an NWS point forecast are excluded from this comparison. A known source locator is not independent re-extraction. Historical rolling 24-hour extrema are not necessarily the intended daytime high or following-night low. All such comparisons are provisional, even with good edge coverage.
* New benchmarks must record the actual valid time interval for each temperature value before a reliable exact-window comparison is possible. `verify-exact-models.mjs` waits until the interval closes plus 90 minutes, retrieves the same official station within the true window, checks timestamp coverage, caches the result, and compares models on the identical cases. It requires a known pre-issuance model run, station, source-specific locator, and a window inside the original issuance period. Failing any check leaves that metric unscored. Models may be evaluated at different nominal horizons separately; no automatic weight changes.

## Issuance contract for new exact comparisons

For each numeric `highF` or `lowF`, include `validWindows.high` or `validWindows.low` with the **actual** start and end of the raw model/forecast period, ISO UTC, end exclusive by default; for temperature only, declare `endInclusive: true` when the source includes the exact closing instant. Do not infer windows after issuance, assume all models have identical day/night boundaries, or round a model run to a different cycle. Capture the original source URL, model run and station at issuance. Example only (not real model data):

```json
{
  "model":"GFS",
  "run":"2026-12-29T06:00:00Z",
  "station":"KDVK",
  "region":"kentucky",
  "targetDate":"2026-12-29",
  "leadTimeHours":24,
  "highF":42,
  "lowF":28,
  "validWindows":{
    "high":{"start":"2026-12-29T12:00:00Z","end":"2026-12-30T00:00:00Z"},
    "low":{"start":"2026-12-30T00:00:00Z","end":"2026-12-30T12:00:00Z"}
  },
  "sourceUrl":"<exact source locator for captured model values>"
}
```

Only include metrics for periods covered by the model and inside the issued forecast validity; a start before issuance is not eligible. The example is illustrative, not an issued forecast. If two models' periods differ, they are not paired even when their target date agrees. When comparing case sets, report sample count and distinct dates; at least ten distinct date cases are needed even to flag a matched evidence review; this is not a statistical-significance test. Require additional multi-regime evidence and validation before changing weights. NWS point forecasts and NBM are reference guidance (not independent raw dynamical models).

## Run locally

```sh
node --test scripts/tests/*.test.mjs
python -m unittest discover -s scripts/tests -p 'test_audit_archive.py'
node scripts/audit-verification.mjs forecast-history.json forecast.json forecast-verifications.json verification-audit.json
node scripts/verify-exact-models.mjs forecast-history.json forecast.json verification-exact-models.json
python scripts/audit-archive.py --start=2026-12-01T16:41:00Z --end=2026-12-02T16:41:00Z --out=archive-check.json
```

The IEM historical diagnostic is separate from live NWS verification. It fetches original station METAR-derived data, deduplicates, checks exact interval and reports coverage, including missing stations. It does not backfill or rescore any ledger value. Primary verification still uses NWS station data. If a specific historical window is available only in the archive, reconcile original observation and time provenance and obtain approval before backfilling.

Installation approved December 29, 2026. For issues at or after 13:10 UTC, the strict validator requires real valid-window metadata or a metric-specific `verificationWindowExclusions` reason. The local Danville GRIB summary propagates captured, coverage-supported extrema intervals (or explains why unavailable), without changing the temperature values. The manual forecast preparation must capture other model periods directly. Older issues remain exempt. The existing forecasting/alert logic and model weights stay unchanged. Before using exact results in decision support, verify the first newly issued benchmark and completed observation window for both regions.

For precipitation probability benchmarks, also record `precipitationEvent: "measurable-liquid-equivalent"`, a numeric 0–1 `precipitationProbability`, and `validWindows.precipitation` with the exact period to which that probability applies. Do not use the maximum of separate day/night probabilities as an all-day probability. The prospective scorer evaluates the Brier score only where the same station has positive measurable liquid within the window, or a complete exactly tiled sequence of non-overlapping hourly gauges establishing the true total. Partial coverage without confirmed measurable liquid stays unscored (not dry). Rain, freezing rain, snow, and sleet are reported separately; this probability is for liquid equivalent, not snowfall, snow depth, ice accretion, or rain-only. Do not automatically backfill historical phase or probability values.

### NWS pagination and exact observation windows

The NWS next-page cursor can omit the original start/end query and return older observations. Both scorers follow same-station pagination until the series ends or descending timestamps cross the original inclusive start; they keep only original in-window observations (including the end only when explicitly declared), discard exact duplicates, and retain differing reports at the same timestamp. A missing/failed page, repeated cursor, unexpected station/origin, or page limit stays unscored. Timestamp edge and interior-gap requirements still apply. No historical verified checkpoint is rescored.
