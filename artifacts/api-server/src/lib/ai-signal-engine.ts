import type { Candle } from "./futures-calculations";

export type ActiveAiSignal = { symbol: string; side: "long" | "short"; confidence: number; evaluatedAt: string };
const BASE = "https://fapi.binance.com";
const INTERVAL = 15 * 60 * 1000;
const LIMIT = 300;
const CONCURRENCY = 8;

function ema(values: number[], period: number): Array<number | null> {
  const out: Array<number | null> = Array(values.length).fill(null);
  if (values.length < period) return out;
  let value = values.slice(0, period).reduce((a, b) => a + b, 0) / period;
  out[period - 1] = value;
  const alpha = 2 / (period + 1);
  for (let i = period; i < values.length; i++) {
    value += alpha * (values[i] - value);
    out[i] = value;
  }
  return out;
}
function rsi(values: number[], period = 14): Array<number | null> {
  const out: Array<number | null> = Array(values.length).fill(null);
  if (values.length <= period) return out;
  let gain = 0, loss = 0;
  for (let i = 1; i <= period; i++) {
    const d = values[i] - values[i - 1]; gain += Math.max(d, 0); loss += Math.max(-d, 0);
  }
  let ag = gain / period, al = loss / period;
  const calc = () => al === 0 ? (ag === 0 ? 50 : 100) : 100 - 100 / (1 + ag / al);
  out[period] = calc();
  for (let i = period + 1; i < values.length; i++) {
    const d = values[i] - values[i - 1];
    ag = (ag * (period - 1) + Math.max(d, 0)) / period;
    al = (al * (period - 1) + Math.max(-d, 0)) / period;
    out[i] = calc();
  }
  return out;
}
function atr(candles: Candle[], period = 14): Array<number | null> {
  const ranges = candles.map((c, i) => i === 0 ? c.high - c.low : Math.max(c.high - c.low, Math.abs(c.high - candles[i - 1].close), Math.abs(c.low - candles[i - 1].close)));
  const out: Array<number | null> = Array(candles.length).fill(null);
  if (ranges.length < period) return out;
  let value = ranges.slice(0, period).reduce((a,b)=>a+b,0)/period;
  out[period - 1] = value;
  for (let i = period; i < ranges.length; i++) { value = (value * (period - 1) + ranges[i]) / period; out[i] = value; }
  return out;
}
function evaluate(symbol: string, candles: Candle[]): ActiveAiSignal | null {
  if (candles.length < 250) return null;
  const i = candles.length - 1, prev = candles[i - 1], last = candles[i];
  const closes = candles.map(c => c.close);
  const e20 = ema(closes,20)[i], e50 = ema(closes,50)[i], e200 = ema(closes,200)[i];
  const rv = rsi(closes)[i], av = atr(candles)[i];
  const e12 = ema(closes,12), e26 = ema(closes,26);
  const macdValues = closes.map((_, n) => e12[n] != null && e26[n] != null ? e12[n]! - e26[n]! : 0);
  const macdSignal = ema(macdValues,9)[i];
  const macd = macdValues[i];
  const day = new Date(last.openTime).toISOString().slice(0,10);
  let volume=0, pv=0;
  for (const c of candles) if (new Date(c.openTime).toISOString().slice(0,10) === day) { volume += c.volume; pv += ((c.high+c.low+c.close)/3)*c.volume; }
  const vwap = volume > 0 ? pv/volume : null;
  const priorVol = candles.slice(-21,-1).reduce((s,c)=>s+c.volume,0)/20;
  const relativeVolume = priorVol > 0 ? last.volume/priorVol : 0;
  if ([e20,e50,e200,rv,av,macdSignal,vwap].some(v=>v==null) || av! <= 0) return null;
  const longChecks = [e20!>e50! && e50!>e200!, rv!>=52 && rv!<=68, last.close>e20! && last.close>prev.close, macd>macdSignal!, last.close>vwap!, relativeVolume>=0.8];
  const shortChecks = [e20!<e50! && e50!<e200!, rv!>=32 && rv!<=48, last.close<e20! && last.close<prev.close, macd<macdSignal!, last.close<vwap!, relativeVolume>=0.8];
  const ls=longChecks.filter(Boolean).length, ss=shortChecks.filter(Boolean).length;
  const side = ls>=5 && ls>ss ? "long" : ss>=5 && ss>ls ? "short" : null;
  return side ? {symbol,side,confidence:Math.min(99,Math.round(Math.max(ls,ss)/6*100)),evaluatedAt:new Date(last.openTime+INTERVAL).toISOString()} : null;
}
async function getJson<T>(url:string):Promise<T> {
  const response=await fetch(url,{headers:{accept:"application/json"},signal:AbortSignal.timeout(8000)});
  if(!response.ok) throw new Error(`Binance returned HTTP ${response.status}.`);
  return response.json() as Promise<T>;
}
async function candlesFor(symbol:string):Promise<Candle[]> {
  const url=new URL("/fapi/v1/klines",BASE); url.searchParams.set("symbol",symbol); url.searchParams.set("interval","15m"); url.searchParams.set("limit",String(LIMIT));
  const rows=await getJson<unknown[]>(url.toString()), now=Date.now();
  return rows.flatMap((row):Candle[]=>{
    if(!Array.isArray(row)||row.length<6) return [];
    const c={openTime:Number(row[0]),open:Number(row[1]),high:Number(row[2]),low:Number(row[3]),close:Number(row[4]),volume:Number(row[5])};
    return Object.values(c).every(Number.isFinite)&&c.openTime+INTERVAL<=now&&c.close>0?[c]:[];
  });
}
async function mapLimit<T,R>(items:T[],fn:(item:T)=>Promise<R>):Promise<{values:R[];failures:number}> {
  const values:R[]=new Array(items.length); let cursor=0,failures=0;
  await Promise.all(Array.from({length:Math.min(CONCURRENCY,items.length)},async()=>{
    while(true){const i=cursor++;if(i>=items.length)return;try{values[i]=await fn(items[i]);}catch{failures++;values[i]=null as R;}}
  }));
  return {values,failures};
}
export async function scanActiveAiSignals() {
  const [exchange,tickers]=await Promise.all([
    getJson<{symbols:Array<{symbol:string;quoteAsset:string;contractType:string;status:string}>}>(`${BASE}/fapi/v1/exchangeInfo`),
    getJson<Array<{symbol:string;quoteVolume:string}>>(`${BASE}/fapi/v1/ticker/24hr`)
  ]);
  const eligible=new Set(exchange.symbols.filter(s=>s.status==="TRADING"&&s.contractType==="PERPETUAL"&&s.quoteAsset==="USDT").map(s=>s.symbol));
  const markets=tickers.filter(t=>eligible.has(t.symbol)&&Number(t.quoteVolume)>0).sort((a,b)=>Number(b.quoteVolume)-Number(a.quoteVolume));
  const result=await mapLimit(markets,async m=>evaluate(m.symbol,await candlesFor(m.symbol)));
  return {signals:result.values.filter((s):s is ActiveAiSignal=>s!==null),marketUniverse:eligible.size,evaluatedSymbolCount:markets.length,marketDataFailures:result.failures,scanComplete:result.failures===0};
}
