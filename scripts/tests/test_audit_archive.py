import importlib.util
import pathlib
import unittest
spec=importlib.util.spec_from_file_location("audit_archive",pathlib.Path(__file__).resolve().parents[1]/"audit-archive.py")
audit=importlib.util.module_from_spec(spec);spec.loader.exec_module(audit)
class ArchiveTest(unittest.TestCase):
    def test_exact_window_and_missing_station(self):
        start=audit.utc("2026-12-01T16:41:00Z")
        end=audit.utc("2026-12-01T20:41:00Z")
        rows=["station,valid,tmpf,p01i,metar",
              "DVK,2026-12-01 16:30,90,0,KDVK",
              "LEX,2026-12-01 16:54,40,0,KLEX",
              "LEX,2026-12-01 17:54,42,T,KLEX",
              "LEX,2026-12-01 18:54,43,0.01,KLEX",
              "LEX,2026-12-01 18:54,43,0.01,KLEX",
              "LEX,2026-12-01 19:54,44,M,KLEX",
              "LEX,2026-12-01 20:41,99,0,KLEX",
              "CEU,2026-12-01 17:00,90,0,KLEX"]
        report=audit.summarize("\n".join(rows),start,end,{"type":"test"})
        self.assertEqual([r["station"] for r in report["stations"]],list(audit.STATIONS))
        dvk,lex,ceu,lqk=report["stations"]
        self.assertEqual(dvk["archiveStatus"],"no-archive-reports")
        self.assertEqual(lex["archiveStatus"],"complete")
        self.assertEqual(lex["numericTemperatureTimes"],4)
        self.assertEqual(lex["observedHighF"],44)
        self.assertEqual(lex["traceGaugeReports"],1)
        self.assertEqual(lex["measurableHourlyReports"],1)
        self.assertEqual(ceu["archiveStatus"],"no-archive-reports")
    def test_bad_payload_not_empty_archive(self):
        with self.assertRaises(ValueError):
            audit.summarize("<html>error</html>",audit.utc("2026-12-01T00:00Z"),audit.utc("2026-12-02T00:00Z"),{})
