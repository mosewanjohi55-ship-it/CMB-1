import os, time, threading
from contextlib import asynccontextmanager
from pathlib import Path
from datetime import datetime, timezone
import requests
from fastapi import FastAPI, HTTPException
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field
import engine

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
FEE_RATE = float(os.getenv("FEE_RATE", "0.0005"))  # per side; check your exchange's taker fee
SLIPPAGE_RATE = float(os.getenv("SLIPPAGE_RATE", "0.0002"))  # applied against stop fills
TICK_SECONDS = int(os.getenv("TICK_SECONDS", "60"))
BASE_DIR = Path(__file__).resolve().parent
STATIC_DIR = BASE_DIR / "static"
STATE_FILE = os.getenv("STATE_FILE", str(BASE_DIR / "paper_state.json"))
NEWS_RSS_URLS = [x.strip() for x in os.getenv("NEWS_RSS_URLS", "").split(",") if x.strip()]

state = engine.load_state(STATE_FILE, PAPER_BALANCE)
state.update({"last_scan": None, "last_error": None, "news": []})
lock = threading.RLock()

def persist():
    engine.save_state(STATE_FILE, {k: state[k] for k in ("paper_balance", "realized_pnl", "open_trade", "trades")})

def run_loop(stop_event):
    while not stop_event.is_set():
        try:
            tick()
        except Exception as e:
            state["last_error"] = str(e)[:180]
        stop_event.wait(TICK_SECONDS)

@asynccontextmanager
async def lifespan(app):
    stop_event = threading.Event()
    threading.Thread(target=run_loop, args=(stop_event,), daemon=True).start()
    yield
    stop_event.set()

app = FastAPI(title="CMB AI Futures Engine", version="0.3.0", lifespan=lifespan)
app.mount("/static", StaticFiles(directory=STATIC_DIR), name="static")

def get_klines(symbol: str, interval: str, limit: int = 150, start_ms=None):
    r = requests.get(f"{BINANCE_BASE}/fapi/v1/klines",
                     params={"symbol": symbol, "interval": interval, "limit": limit,
                             **({"startTime": start_ms} if start_ms else {})}, timeout=12)
    r.raise_for_status()
    rows = r.json()
    return [{"time": int(x[0]), "open": float(x[1]), "high": float(x[2]),
             "low": float(x[3]), "close": float(x[4]), "volume": float(x[5]), "close_time": int(x[6])} for x in rows]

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
    raw = get_klines(symbol, INTERVAL)
    price = raw[-1]["close"]  # current price, used for entry
    candles = engine.closed_only(raw, int(time.time() * 1000))  # signals ignore the forming candle
    closes = [c["close"] for c in candles]
    fast, slow = engine.ema(closes[-80:], 20), engine.ema(closes[-120:], 50)
    momentum = engine.rsi(closes)
    volatility = engine.atr(candles)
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
        return {"symbol": symbol, "signal": "WAIT", "price": price, "rsi": round(momentum,2),
                "ema20": round(fast,6), "ema50": round(slow,6), "atr": round(volatility,6),
                "news_score": ns, "reason": "No aligned trend/momentum/news setup"}
    sized = engine.size_trade(direction, price, 1.5 * volatility, RISK_USDT, MAX_NOTIONAL, FEE_RATE)
    if sized is None:
        return {"symbol": symbol, "signal": "WAIT", "reason": "Stop or target would be below zero"}
    return {"symbol": symbol, "signal": direction, "price": price, **sized,
            "rsi": round(momentum,2), "ema20": round(fast,6), "ema50": round(slow,6),
            "atr": round(volatility,6), "news_score": ns, "reason": "Trend + momentum + news filter"}

def close_trade(exit_price, reason):
    t = state["open_trade"]
    if not t: return None
    pnl, fees = engine.net_pnl(t, exit_price, FEE_RATE)
    t.update({"exit": exit_price, "pnl": pnl, "fees": fees, "close_reason": reason,
              "closed_at": datetime.now(timezone.utc).isoformat()})
    state["paper_balance"] += pnl
    state["realized_pnl"] += pnl
    state["trades"].insert(0, t.copy())
    state["open_trade"] = None
    persist()
    return t

def open_trade(symbol, side, entry, stop, target, qty):
    state["open_trade"] = {"symbol": symbol, "side": side, "entry": entry, "stop": stop, "target": target,
        "qty": qty, "risk_usdt": abs(entry - stop) * qty, "opened_ms": int(time.time() * 1000),
        "opened_at": datetime.now(timezone.utc).isoformat(), "mode": "PAPER"}
    persist()

def manage_open_trade():
    """Check every 1m candle since the last check, so wicks and downtime are not missed."""
    t = state["open_trade"]
    if not t: return
    candles = get_klines(t["symbol"], "1m", 1500, start_ms=t.get("checked_ms", t["opened_ms"]))
    found = engine.find_exit(t, candles, SLIPPAGE_RATE)
    if found:
        close_trade(found[0], found[1])
        return
    done = engine.closed_only(candles, int(time.time() * 1000))
    if done:
        t["checked_ms"] = done[-1]["time"]
        persist()

def tick():
    results = []
    for symbol in SYMBOLS:
        try:
            results.append(analyse(symbol))
        except Exception as e:
            results.append({"symbol": symbol, "signal": "ERROR", "reason": str(e)[:180]})
    with lock:
        state["last_scan"] = datetime.now(timezone.utc).isoformat()
        state["last_error"] = None
        try:
            manage_open_trade()
        except Exception as e:
            state["last_error"] = str(e)[:180]
        if engine.entry_block_reason(state, MAX_DAILY_LOSS, MAX_TRADES_PER_DAY) is None:
            c = next((x for x in results if x.get("signal") in engine.SIDES), None)
            if c:
                open_trade(c["symbol"], c["signal"], c["price"], c["stop"], c["target"], c["qty"])
        return {"results": results, "open_trade": state["open_trade"], "mode": "PAPER ONLY"}

@app.get("/")
def home():
    return FileResponse(STATIC_DIR / "index.html")

@app.get("/api/status")
def status():
    with lock:
        return {"mode": "PAPER ONLY", "symbols": SYMBOLS, "interval": INTERVAL,
                "risk_per_trade_usdt": RISK_USDT, "reward_risk": "9R",
                "paper_balance": round(state["paper_balance"], 4),
                "realized_pnl": round(state["realized_pnl"], 4),
                "open_trade": state["open_trade"], "trades_today": len([t for t in state["trades"] if t["opened_at"][:10] == engine.utc_day()]),
                "last_scan": state["last_scan"], "last_error": state["last_error"],
                "news_headlines": state["news"][:10]}

@app.get("/api/scan")
def scan():
    return tick()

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
    if req.side not in engine.SIDES: raise HTTPException(400, "side must be LONG or SHORT")
    if req.symbol not in SYMBOLS: raise HTTPException(400, "symbol is not in the trading list")
    ordered = req.stop < req.entry < req.target if req.side == "LONG" else req.target < req.entry < req.stop
    if not ordered: raise HTTPException(400, "stop and target are on the wrong side of entry")
    risk = abs(req.entry-req.stop)*req.qty
    reward = abs(req.target-req.entry)*req.qty
    if abs(reward/risk - 9) > 0.15: raise HTTPException(400, "Target must be approximately 9R from entry")
    if risk > RISK_USDT + 0.000001: raise HTTPException(400, f"Risk exceeds configured ${RISK_USDT}")
    if req.entry*req.qty > MAX_NOTIONAL + 0.000001: raise HTTPException(400, "Position exceeds max notional")
    price = get_klines(req.symbol, "1m", 1)[-1]["close"]
    if abs(req.entry/price - 1) > 0.002: raise HTTPException(400, f"Entry must be near the market price {price}")
    with lock:
        blocked = engine.entry_block_reason(state, MAX_DAILY_LOSS, MAX_TRADES_PER_DAY)
        if blocked: raise HTTPException(409, blocked)
        open_trade(req.symbol, req.side, req.entry, req.stop, req.target, req.qty)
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
