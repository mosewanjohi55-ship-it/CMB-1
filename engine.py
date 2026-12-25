"""Paper-trading logic. Standard library only, so it can be tested without the web server."""
import json
import os
from datetime import datetime, timezone

SIDES = ("LONG", "SHORT")


def ema(values, period):
    if len(values) < period:
        return None
    k = 2 / (period + 1)
    out = values[0]
    for v in values[1:]:
        out = v * k + out * (1 - k)
    return out


def rsi(values, period=14):
    if len(values) < period + 1:
        return None
    diffs = [values[i] - values[i - 1] for i in range(-period, 0)]
    gain = sum(max(d, 0) for d in diffs) / period
    loss = sum(max(-d, 0) for d in diffs) / period
    if loss == 0:
        return 100.0 if gain > 0 else 50.0
    return 100 - 100 / (1 + gain / loss)


def atr(candles, period=14):
    if len(candles) < period + 1:
        return None
    trs = []
    for i in range(-period, 0):
        c, prev = candles[i], candles[i - 1]
        trs.append(max(c["high"] - c["low"], abs(c["high"] - prev["close"]), abs(c["low"] - prev["close"])))
    return sum(trs) / period


def closed_only(candles, now_ms):
    return [c for c in candles if c["close_time"] < now_ms]


def size_trade(side, price, stop_distance, risk_usdt, max_notional, fee_rate, reward_r=9):
    """Size a trade and report what it really risks after the notional cap and fees."""
    sign = 1 if side == "LONG" else -1
    stop = price - sign * stop_distance
    target = price + sign * reward_r * stop_distance
    if stop <= 0 or target <= 0:
        return None
    qty = min(risk_usdt / stop_distance, max_notional / price)
    return {
        "stop": stop,
        "target": target,
        "qty": qty,
        "risk_usdt": qty * stop_distance,
        "reward_usdt": qty * stop_distance * reward_r,
        "loss_with_fees": qty * (stop_distance + fee_rate * (price + stop)),
    }


def find_exit(trade, candles, slippage_rate=0.0):
    """Return (price, reason, candle) for the first candle that hits stop or target, else None.

    If one candle touches both, the stop is assumed to have come first.
    A candle that opens past the stop fills at the open, which is worse than the stop.
    """
    long = trade["side"] == "LONG"
    for c in candles:
        if c["time"] <= trade["opened_ms"]:
            continue
        stopped = c["low"] <= trade["stop"] if long else c["high"] >= trade["stop"]
        if stopped:
            fill = min(trade["stop"], c["open"]) if long else max(trade["stop"], c["open"])
            fill *= (1 - slippage_rate) if long else (1 + slippage_rate)
            return fill, "STOP", c
        hit = c["high"] >= trade["target"] if long else c["low"] <= trade["target"]
        if hit:
            return trade["target"], "TARGET", c
    return None


def net_pnl(trade, exit_price, fee_rate):
    sign = 1 if trade["side"] == "LONG" else -1
    gross = (exit_price - trade["entry"]) * trade["qty"] * sign
    fees = fee_rate * trade["qty"] * (trade["entry"] + exit_price)
    return gross - fees, fees


def utc_day():
    return datetime.now(timezone.utc).date().isoformat()


def entry_block_reason(state, max_daily_loss, max_trades, today=None):
    """Why a new trade is not allowed right now, or None if it is."""
    today = today or utc_day()
    if state["open_trade"]:
        return "Only one open paper trade is allowed"
    closed = [t for t in state["trades"] if t["closed_at"][:10] == today]
    if sum(t["pnl"] for t in closed) <= -max_daily_loss:
        return "Daily loss cap reached"
    opened = [t for t in state["trades"] if t["opened_at"][:10] == today]
    if len(opened) >= max_trades:
        return "Daily trade limit reached"
    return None


def new_state(balance):
    return {"paper_balance": balance, "realized_pnl": 0.0, "open_trade": None, "trades": []}


def load_state(path, balance):
    if not os.path.exists(path):
        return new_state(balance)
    # A damaged file raises here on purpose: silently resetting would erase the loss limits.
    with open(path, encoding="utf-8") as f:
        return json.load(f)


def save_state(path, state):
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(state, f)
    os.replace(tmp, path)
