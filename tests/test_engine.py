import os, sys, tempfile, unittest
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import engine


def candle(t, o, h, l, c):
    return {"time": t, "close_time": t + 59999, "open": o, "high": h, "low": l, "close": c}


LONG = {"side": "LONG", "entry": 100, "stop": 98, "target": 118, "qty": 0.5, "opened_ms": 1000}
SHORT = {"side": "SHORT", "entry": 100, "stop": 102, "target": 82, "qty": 0.5, "opened_ms": 1000}


class EngineTests(unittest.TestCase):
    def test_wick_hits_stop(self):
        self.assertEqual(engine.find_exit(LONG, [candle(2000, 100, 101, 97, 100)])[:2], (98, "STOP"))

    def test_stop_wins_when_both_hit(self):
        self.assertEqual(engine.find_exit(LONG, [candle(2000, 100, 120, 97, 110)])[1], "STOP")

    def test_gap_fills_at_open(self):
        self.assertEqual(engine.find_exit(SHORT, [candle(2000, 105, 106, 104, 105)])[0], 105)

    def test_short_target(self):
        self.assertEqual(engine.find_exit(SHORT, [candle(2000, 90, 91, 81, 85)])[:2], (82, "TARGET"))

    def test_candle_before_entry_ignored(self):
        self.assertIsNone(engine.find_exit(LONG, [candle(500, 100, 130, 50, 100)]))

    def test_fees_reduce_profit(self):
        pnl, fees = engine.net_pnl(LONG, 118, 0.0005)
        self.assertAlmostEqual(fees, 0.0545)
        self.assertAlmostEqual(pnl, 9 - 0.0545)

    def test_notional_cap_is_reported(self):
        sized = engine.size_trade("LONG", 100000, 450, 1, 100, 0.0005)
        self.assertAlmostEqual(sized["risk_usdt"], 0.45)
        self.assertAlmostEqual(sized["reward_usdt"], 4.05)

    def test_daily_limits(self):
        s = engine.new_state(100)
        t = {"pnl": -1.1, "opened_at": "2026-12-25T01:00", "closed_at": "2026-12-25T02:00"}
        s["trades"] = [t] * 3
        self.assertEqual(engine.entry_block_reason(s, 3, 9, "2026-12-25"), "Daily loss cap reached")
        self.assertIsNone(engine.entry_block_reason(s, 3, 3, "2026-12-26"))

    def test_state_survives_restart(self):
        with tempfile.TemporaryDirectory() as d:
            path = os.path.join(d, "s.json")
            s = engine.new_state(100)
            s["open_trade"] = LONG
            engine.save_state(path, s)
            self.assertEqual(engine.load_state(path, 100), s)


if __name__ == "__main__":
    unittest.main()
