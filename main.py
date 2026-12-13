import os, time, math, threading
from datetime import datetime, timezone, date
from typing import Optional
import requests
from fastapi import FastAPI, HTTPException
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

APP_MODE = os.getenv("APP_MODE", "paper").lower()
if APP_MODE != "paper":
    raise RuntimeError("This starter release is PAPER-ONLY. Live/demo order execution is not enabled.")
BINANCE_BASE = "https://fapi.binance.com"  # public market data only
SYMBOLS = [s.strip().upper() for s in os.getenv("SYMBOLS", "BTCUSDT,ETHUSDT,BNBUSDT,SOLUSDT,XRPUSDT").split(",") if s.strip()]
INTERVAL = os.getenv("INTERVAL", "15m")
RISK_USDT = float(os.getenv("RISK_USDT", "1"))
PAPER_BALANCE = float(os.getenv("PAPER_BALANCE", "100"))
MAX_DAILY_LOSS = float(os.getenv("MAX_DAILY_LOSS", "3"))
MAX_TRADES_PER_DAY = int(os.getenv("MAX_TRADES_PER_DAY", "3"))
MAX_NOTIONAL = float(os.getenv("MAX_NOTIONAL", "100"))
NEWS_RSS_URLS = [x.strip() for x in os.getenv("NEWS_RSS_URLS", "").split(",") if x.strip()]

app = FastAPI(title="CMB AI Futures Engine", version="0.1.0")
app.mount("/static", StaticFiles(directory="static"), name="static")

state = {
    "started_at": datetime.now(timezone.utc).isoformat(),
    "paper_balance": PAPER_BALANCE,
    "realized_pnl": 0.0,
    "open_trade": None,
    "trades": [],
    "last_scan": None,
    "last_error": None,
    "news": [],
}
lock = threading.Lock()

def get_klines(symbol: str, interval: str, limit: int = 150):
    r = requests.get(f"{BINANCE_BASE}/fapi/v1/klines",
                     params={"symbol": symbol, "interval": interval, "limit": limit}, timeout=12)
    r.raise_for_status()
    rows = r.json()
    return [{"time": int(x[0]), "open": float(x[1]), "high": float(x[2]),
             "low": float(x[3]), "close": float(x[4]), "volume": float(x[5])} for x in rows]

def ema(values, period):
    if len(values) < period: return None
    k = 2 / (period + 1)
    out = values[0]
    for v in values[1:]: out = v * k + out * (1-k)
    return out

def rsi(values, period=14):
    if len(values) < period + 1: return None
    gains, losses = [], []
    for i in range(-period, 0):
        d = values[i] - values[i-1]
        gains.append(max(d, 0)); losses.append(max(-d, 0))
    avg_gain = sum(gains)/period
    avg_loss = sum(losses)/period
    if avg_loss == 0: return 100.0
    return 100 - 100/(1 + avg_gain/avg_loss)

def atr(candles, period=14):
    if len(candles) < period + 1: return None
    trs = []
    for i in range(-period, 0):
        c, prev = candles[i], candles[i-1]
        trs.append(max(c["high"]-c["low"], abs(c["high"]-prev["close"]), abs(c["low"]-prev["close"])))
    return sum(trs)/period

def sentiment_score(items):
    positive = ["surge", "approval", "adoption", "inflow", "bullish", "record high", "partnership", "launch"]
    negative = ["hack", "exploit", "lawsuit", "ban", "outflow", "bearish", "liquidation", "fraud", "halt"]
    score = 0
    for item in items:
        title = item.lower()
        score += sum(1 for w in positive if w in title)
        score -= sum(1 for w in negative if w in title)
    return max(-3, min(3, score))

def fetch_news():
    # Optional RSS feed list; no external news API key is required.
    if not NEWS_RSS_URLS:
        return []
    try:
        import feedparser
        headlines = []
        for url in NEWS_RSS_URLS[:5]:
            feed = feedparser.parse(url)
            headlines.extend([e.get("title", "") for e in feed.entries[:10] if e.get("title")])
        return headlines[:30]
    except Exception:
        return []

def analyse(symbol):
    candles = get_klines(symbol, INTERVAL)
    closes = [c["close"] for c in candles]
    fast, slow = ema(closes[-80:], 20), ema(closes[-120:], 50)
    momentum = rsi(closes)
    volatility = atr(candles)
    last = candles[-1]["close"]
    if not all(x is not None for x in (fast, slow, momentum, volatility)) or volatility <= 0:
        return {"symbol": symbol, "signal": "WAIT", "reason": "Insufficient market data"}
    # Conservative starter rule: trend + RSI confirmation. News can veto, not create a trade.
    news = state["news"]
    ns = sentiment_score(news)
    direction = None
    if fast > slow and 52 <= momentum <= 68 and ns >= 0:
        direction = "LONG"
    elif fast < slow and 32 <= momentum <= 48 and ns <= 0:
        direction = "SHORT"
    if direction is None:
        return {"symbol": symbol, "signal": "WAIT", "price": last, "rsi": round(momentum,2),
                "ema20": round(fast,6), "ema50": round(slow,6), "atr": round(volatility,6),
                "news_score": ns, "reason": "No aligned trend/momentum/news setup"}
    stop_distance = 1.5 * volatility
    if stop_distance <= 0: return {"symbol": symbol, "signal": "WAIT", "reason": "Invalid stop distance"}
    qty = min(RISK_USDT / stop_distance, MAX_NOTIONAL / last)
    if qty <= 0: return {"symbol": symbol, "signal": "WAIT", "reason": "Position size below minimum"}
    if direction == "LONG":
        stop, target = last - stop_distance, last + 9 * stop_distance
    else:
        stop, target = last + stop_distance, last - 9 * stop_distance
    return {"symbol": symbol, "signal": direction, "price": last, "stop": stop, "target": target,
            "qty": qty, "risk_usdt": RISK_USDT, "reward_usdt": 9*RISK_USDT,
            "rsi": round(momentum,2), "ema20": round(fast,6), "ema50": round(slow,6),
            "atr": round(volatility,6), "news_score": ns, "reason": "Trend + momentum + news filter"}

def close_trade(exit_price, reason):
    t = state["open_trade"]
    if not t: return None
    sign = 1 if t["side"] == "LONG" else -1
    pnl = (exit_price - t["entry"]) * t["qty"] * sign
    t.update({"exit": exit_price, "pnl": pnl, "close_reason": reason,
              "closed_at": datetime.now(timezone.utc).isoformat()})
    state["paper_balance"] += pnl
    state["realized_pnl"] += pnl
    state["trades"].insert(0, t.copy())
    state["open_trade"] = None
    return t

@app.get("/")
def home():
    return FileResponse("static/index.html")

@app.get("/api/status")
def status():
    with lock:
        return {"mode": "PAPER ONLY", "symbols": SYMBOLS, "interval": INTERVAL,
                "risk_per_trade_usdt": RISK_USDT, "reward_risk": "9R",
                "paper_balance": round(state["paper_balance"], 4),
                "realized_pnl": round(state["realized_pnl"], 4),
                "open_trade": state["open_trade"], "trades_today": len([t for t in state["trades"] if t.get("closed_at","")[:10] == date.today().isoformat()]),
                "last_scan": state["last_scan"], "last_error": state["last_error"],
                "news_headlines": state["news"][:10]}

@app.get("/api/scan")
def scan():
    results = []
    for symbol in SYMBOLS:
        try:
            results.append(analyse(symbol))
        except Exception as e:
            results.append({"symbol": symbol, "signal": "ERROR", "reason": str(e)[:180]})
    with lock:
        state["last_scan"] = datetime.now(timezone.utc).isoformat()
        state["last_error"] = None
        # Manage open paper position using most recent close.
        if state["open_trade"]:
            t = state["open_trade"]
            try:
                price = get_klines(t["symbol"], INTERVAL, 3)[-1]["close"]
                if t["side"] == "LONG":
                    if price <= t["stop"]: close_trade(t["stop"], "STOP")
                    elif price >= t["target"]: close_trade(t["target"], "TARGET")
                else:
                    if price >= t["stop"]: close_trade(t["stop"], "STOP")
                    elif price <= t["target"]: close_trade(t["target"], "TARGET")
            except Exception as e: state["last_error"] = str(e)[:180]
        # Auto-paper-enter only when flat and risk gates pass.
        if state["open_trade"] is None:
            today = date.today().isoformat()
            todays = [t for t in state["trades"] if t.get("closed_at","")[:10] == today]
            daily_pnl = sum(t.get("pnl",0) for t in todays)
            if daily_pnl > -MAX_DAILY_LOSS and len(todays) < MAX_TRADES_PER_DAY:
                candidate = next((x for x in results if x.get("signal") in ("LONG","SHORT")), None)
                if candidate:
                    state["open_trade"] = {"symbol": candidate["symbol"], "side": candidate["signal"],
                        "entry": candidate["price"], "stop": candidate["stop"], "target": candidate["target"],
                        "qty": candidate["qty"], "risk_usdt": candidate["risk_usdt"],
                        "opened_at": datetime.now(timezone.utc).isoformat(), "mode": "PAPER"}
    return {"results": results, "open_trade": state["open_trade"], "mode": "PAPER ONLY"}

@app.post("/api/news/refresh")
def refresh_news():
    with lock:
        state["news"] = fetch_news()
    return {"count": len(state["news"]), "headlines": state["news"][:10],
            "note": "No RSS URLs configured" if not NEWS_RSS_URLS else "RSS refresh complete"}

class ManualTrade(BaseModel):
    symbol: str = Field(pattern=r"^[A-Z0-9]{3,20}$")
    side: str
    entry: float = Field(gt=0)
    stop: float = Field(gt=0)
    target: float = Field(gt=0)
    qty: float = Field(gt=0)

@app.post("/api/paper/open")
def paper_open(req: ManualTrade):
    if req.side not in ("LONG","SHORT"): raise HTTPException(400, "side must be LONG or SHORT")
    if state["open_trade"]: raise HTTPException(409, "Only one open paper trade is allowed")
    risk = abs(req.entry-req.stop)*req.qty
    reward = abs(req.target-req.entry)*req.qty
    if abs(reward/risk - 9) > 0.15: raise HTTPException(400, "Target must be approximately 9R from entry")
    if risk > RISK_USDT + 0.000001: raise HTTPException(400, f"Risk exceeds configured ${RISK_USDT}")
    with lock:
        state["open_trade"] = {"symbol":req.symbol,"side":req.side,"entry":req.entry,"stop":req.stop,
            "target":req.target,"qty":req.qty,"risk_usdt":risk,
            "opened_at":datetime.now(timezone.utc).isoformat(),"mode":"PAPER"}
    return {"ok": True, "trade": state["open_trade"]}

@app.post("/api/paper/close")
def paper_close():
    with lock:
        if not state["open_trade"]: raise HTTPException(409, "No open paper trade")
        t = state["open_trade"]
        px = get_klines(t["symbol"], INTERVAL, 2)[-1]["close"]
        closed = close_trade(px, "MANUAL")
        return {"ok": True, "closed": closed}

@app.get("/api/health")
def health():
    return {"ok": True, "mode": "PAPER ONLY", "time": datetime.now(timezone.utc).isoformat()}
