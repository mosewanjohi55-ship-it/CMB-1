import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { QueryClient, QueryClientProvider, useQueryClient } from '@tanstack/react-query';
import { ErrorBoundary } from '@/components/error-boundary';
import { Toaster } from '@/components/ui/toaster';
import { TooltipProvider } from '@/components/ui/tooltip';
import NotFound from '@/pages/not-found';
import { Route, Switch, useLocation, Link, Router as WouterRouter } from 'wouter';
import {
  useHealthCheck, useGetFuturesDashboard, useGetFuturesSettings, useUpdateFuturesSettings,
  useListBacktests, useCreateBacktest, useGetBacktest, getGetBacktestQueryKey,
  useGetPnlCalendar, getGetPnlCalendarQueryKey, useListPaperTrades, getListPaperTradesQueryKey,
  useOpenPaperTrade, useClosePaperTrade, getGetFuturesDashboardQueryKey, getGetFuturesSettingsQueryKey,
  getListBacktestsQueryKey,
} from '@workspace/api-client-react';
import type { BacktestInput, BacktestReport, FuturesSettings, PaperTrade, CalendarDay, Candle } from '@workspace/api-client-react';
import { Activity, AlertTriangle, ArrowDownRight, ArrowLeft, ArrowRight, ArrowUpRight, BarChart3, CalendarDays, Check, ChevronDown, ChevronLeft, ChevronRight, CircleHelp, Clock3, Download, ExternalLink, FileText, Flag, Gauge, History, LayoutDashboard, LineChart, Menu, Plus, RefreshCw, Shield, ShieldCheck, SlidersHorizontal, Sparkles, Target, TrendingDown, TrendingUp, Upload, Wallet, X } from 'lucide-react';
import { Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip as ChartTooltip, XAxis, YAxis } from 'recharts';

const client = new QueryClient({ defaultOptions: { queries: { refetchOnWindowFocus: false, retry: 1 } } });
// Keep live paper-account figures current without reloading the application shell.
client.setQueryDefaults(getGetFuturesDashboardQueryKey(), {
  refetchInterval: 5_000,
  refetchIntervalInBackground: true,
});
// Refresh the persisted trade list independently so open-position status stays current.
client.setQueryDefaults(getListPaperTradesQueryKey({ status: 'all' }), {
  refetchInterval: 5_000,
  refetchIntervalInBackground: true,
});
const CANDLE_INTERVAL_MS = 15 * 60 * 1000;
const PAPER_MARKETS = ['BTCUSDT', 'ETHUSDT', 'BNBUSDT', 'SOLUSDT', 'XRPUSDT', 'DOGEUSDT', 'ADAUSDT', 'AVAXUSDT', 'LINKUSDT', 'DOTUSDT', 'LTCUSDT', 'BCHUSDT', 'NEARUSDT', 'APTUSDT', 'ARBUSDT', 'OPUSDT', 'SUIUSDT', 'TRXUSDT', 'ATOMUSDT', 'ETCUSDT', 'FILUSDT', 'INJUSDT', 'UNIUSDT', 'AAVEUSDT', '1000PEPEUSDT'];
const money = (n?: number | null) => n == null || Number.isNaN(n) ? '—' : `${n < 0 ? '−' : ''}$${Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const num = (n?: number | null, digits = 2) => n == null || Number.isNaN(n) ? '—' : n.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });
const dt = (s?: string | null) => s ? new Date(s).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—';
const monthFmt = (value: string) => new Date(`${value}-01T12:00:00`).toLocaleDateString([], { month: 'long', year: 'numeric' });
function apiErrorMessage(error: unknown, fallback: string) {
  if (error && typeof error === 'object') {
    const candidate = error as { message?: unknown; data?: unknown; response?: { data?: unknown } };
    for (const payload of [candidate.data, candidate.response?.data]) {
      if (payload && typeof payload === 'object' && 'error' in payload && typeof (payload as { error?: unknown }).error === 'string') return (payload as { error: string }).error;
      if (payload && typeof payload === 'object' && 'message' in payload && typeof (payload as { message?: unknown }).message === 'string') return (payload as { message: string }).message;
    }
    if (typeof candidate.message === 'string' && candidate.message.trim()) return candidate.message;
  }
  return fallback;
}
const defaultSettings: FuturesSettings = { initialBalance: 100, targetRR: 3, leverage: 5, riskPerTrade: 5, maxAggregateOpenRiskPercent: 10, dailyLossCap: 10, maxTradesPerDay: 3, feeBps: 4, slippageBps: 2, fundingBpsPer8h: 1 };

function App() {
  return <QueryClientProvider client={client}><TooltipProvider><WouterRouter base={import.meta.env.BASE_URL.replace(/\/$/, '')}><Router /></WouterRouter><Toaster /></TooltipProvider></QueryClientProvider>;
}
function Router() {
  const [loc] = useLocation();
  return <ErrorBoundary resetKey={loc}><Shell><Switch><Route path="/" component={Overview} /><Route path="/backtests" component={Backtests} /><Route path="/paper" component={Paper} /><Route path="/opportunities" component={IndependentOpportunities} /><Route path="/order-book" component={OrderBookPage} /><Route path="/command-centre" component={CommandCentre} /><Route component={NotFound} /></Switch></Shell></ErrorBoundary>;
}

function MarketFeedStatus() {
  const [connected, setConnected] = useState(false);
  const [quotes, setQuotes] = useState<Array<{ symbol: string; lastPrice: number | null; changePercent24h: number | null }>>([]);

  useEffect(() => {
    const source = new EventSource(`${import.meta.env.BASE_URL.replace(/\/$/, '')}/api/futures/market-events`);
    const onSnapshot = (event: MessageEvent<string>) => {
      try {
        const snapshot = JSON.parse(event.data) as { connected?: boolean; quotes?: typeof quotes };
        setConnected(Boolean(snapshot.connected));
        setQuotes((snapshot.quotes ?? []).filter((q) => q.lastPrice != null).slice(0, 4));
      } catch {
        setConnected(false);
      }
    };
    const onQuote = (event: MessageEvent<string>) => {
      try {
        const quote = JSON.parse(event.data) as typeof quotes[number];
        setConnected(true);
        setQuotes((current) => {
          const next = new Map(current.map((item) => [item.symbol, item]));
          next.set(quote.symbol, quote);
          return [...next.values()].sort((a, b) => a.symbol.localeCompare(b.symbol)).slice(0, 4);
        });
      } catch {
        // Ignore malformed events; the next valid market update will recover the display.
      }
    };
    source.addEventListener('snapshot', onSnapshot as EventListener);
    source.addEventListener('status', onSnapshot as EventListener);
    source.addEventListener('quote', onQuote as EventListener);
    source.onerror = () => setConnected(false);
    return () => source.close();
  }, []);

  return <div className={`health-label ${connected ? '' : 'offline'}`} title="Binance USDⓈ-M public market-data WebSocket">
    <span className="health-dot" />{connected ? 'MARKET FEED' : 'MARKET CONNECTING'}
    {quotes.map((quote) => <span key={quote.symbol} className={`market-quote ${quote.changePercent24h != null && quote.changePercent24h < 0 ? 'down' : 'up'}`}>
      <b>{quote.symbol.replace('USDT', '')}</b><strong className="mono">{quote.lastPrice == null ? '—' : quote.lastPrice.toLocaleString('en-US', { maximumFractionDigits: 4 })}</strong>{quote.changePercent24h != null && <small className="mono">{quote.changePercent24h > 0 ? '+' : ''}{quote.changePercent24h.toFixed(2)}%</small>}
    </span>)}
  </div>;
}

function Shell({ children }: { children: ReactNode }) {
  const [path] = useLocation();
  const health = useHealthCheck();
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const active = path === '/' ? 'overview' : path.slice(1);
  const links = [{ href: '/', label: 'Overview', icon: LayoutDashboard }, { href: '/backtests', label: 'Backtests', icon: BarChart3 }, { href: '/paper', label: 'Paper account', icon: Wallet }, { href: '/opportunities', label: 'Opportunities', icon: Sparkles }, { href: '/order-book', label: 'Order book', icon: Activity }, { href: '/command-centre', label: 'Command centre', icon: Gauge }];

  useEffect(() => {
    if (!sidebarOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setSidebarOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [sidebarOpen]);

  useEffect(() => {
    setSidebarOpen(false);
  }, [path]);

  return <div className="app-frame">
    {createPortal(<>
    <button className={`scrim ${sidebarOpen ? 'scrim-visible' : ''}`} type="button" aria-label="Close navigation" tabIndex={sidebarOpen ? 0 : -1} onClick={() => setSidebarOpen(false)} />
    <aside id="cmb-primary-navigation" className={`sidebar sidebar-docked ${sidebarOpen ? 'sidebar-open' : ''}`} aria-label="Primary navigation" aria-hidden={!sidebarOpen}>
      <div className="drawer-topline">
        <div className="brand-block"><img src="/brand/cmb-ai-futures-logo.png" alt="CMB AI Futures Engine" className="brand-logo" onError={(e) => { e.currentTarget.style.display = 'none'; const fallback = e.currentTarget.nextElementSibling as HTMLElement | null; if (fallback) fallback.style.display = 'flex'; }} /><div className="brand-fallback"><div className="brand-mark">CMB<span>.</span></div><small>AI FUTURES ENGINE</small></div></div>
        <button className="drawer-close premium-close-control" type="button" aria-label="Close navigation" onClick={() => setSidebarOpen(false)}><X size={17} /></button>
      </div>
      <div className="workspace-label">RESEARCH TERMINAL</div>
      <nav className="nav-list" aria-label="Main navigation">{links.map(item => { const Icon = item.icon; return <Link key={item.href} href={item.href} onClick={() => setSidebarOpen(false)} className={`nav-link ${active === item.href.slice(1) || (item.href === '/' && path === '/') ? 'is-active' : ''}`} data-testid={`link-${item.label.toLowerCase().replace(' ', '-')}`}><Icon size={17} strokeWidth={1.8} /><span>{item.label}</span>{item.href === '/paper' && <span className="nav-dot" />}</Link>; })}</nav>
      <div className="sidebar-spacer" />
      <div className="side-disclaimer"><Shield size={15} /><div><strong>VALIDATION ENVIRONMENT</strong><span>Paper simulation active · Live execution disabled.</span></div></div>
      <div className="sidebar-foot"><div className="rv-stamp">R.V EMPIRE</div><span>MARKET RESEARCH / 01</span></div>
    </aside>
    </>, document.body)}
    <main className="main-shell">
      <header className="topbar"><div className="topbar-leading"><button className="menu-btn" type="button" aria-label={sidebarOpen ? 'Close navigation' : 'Open navigation'} aria-controls="cmb-primary-navigation" aria-expanded={sidebarOpen} onClick={() => setSidebarOpen(open => !open)}>{sidebarOpen ? <X size={18} /> : <Menu size={18} />}</button><div className="crumb"><span>R.V EMPIRE</span><span className="crumb-slash">/</span><b>{active === 'overview' ? 'Overview' : active === 'backtests' ? 'Backtest lab' : active === 'opportunities' ? 'Independent opportunities' : active === 'order-book' ? 'Order-book intelligence' : active === 'command-centre' ? 'Command centre' : 'Paper account'}</b></div></div><div className="topbar-right"><MarketFeedStatus /><span className="mode-pill"><span className="live-dot" />VALIDATION MODE</span><div className={`health-label ${health.isError ? 'offline' : ''}`} data-testid="status-api-health"><span className="health-dot" />{health.isLoading ? 'CHECKING' : health.isError ? 'API OFFLINE' : 'SYSTEM READY'}</div></div></header>
      <div className="page-wrap">{children}</div>
      <footer className="site-footer"><span>CMB AI FUTURES ENGINE <i>·</i> R.V EMPIRE</span><span>CMB AI FUTURES ENGINE · VALIDATION BUILD · LIVE EXECUTION DISABLED</span></footer>
    </main>
  </div>;
}
function PageTitle({ eyebrow, title, description, action }: { eyebrow: string; title: string; description: string; action?: ReactNode }) {
  return <div className="page-title"><div><div className="eyebrow">{eyebrow}</div><h1>{title}</h1><p>{description}</p></div>{action && <div className="title-action">{action}</div>}</div>;
}
function LoadingPanel({ label = 'Loading persisted research data' }: { label?: string }) { return <div className="panel loading-panel" data-testid="status-loading"><span className="skeleton-line wide" /><span className="skeleton-line" /><span className="skeleton-line short" /><small>{label}</small></div>; }
function QueryError({ retry, label = 'Could not load this record.' }: { retry: () => void; label?: string }) { return <div className="error-panel" data-testid="status-query-error"><AlertTriangle size={19} /><div><strong>{label}</strong><p>Check the API connection, then try again.</p></div><button className="btn-secondary" onClick={retry} data-testid="button-retry-query"><RefreshCw size={14} /> Retry</button></div>; }
function EmptyState({ title, note, icon: Icon = History, action }: { title: string; note: string; icon?: typeof History; action?: ReactNode }) { return <div className="empty-state"><div className="empty-icon"><Icon size={22} /></div><strong>{title}</strong><p>{note}</p>{action}</div>; }
function Metric({ label, value, note, accent = false, tone, icon: Icon }: { label: string; value: string; note?: string; accent?: boolean; tone?: 'positive' | 'negative'; icon?: typeof Activity }) { return <div className="metric-card panel">{Icon && <div className={`metric-icon ${accent ? 'red' : ''}`}><Icon size={16} /></div>}<span className="metric-label">{label}</span><strong className={`metric-value mono ${tone ?? (accent ? 'red-text' : '')}`} data-testid={`metric-${label.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`}>{value}</strong>{note && <small>{note}</small>}</div>; }
function SectionHeader({ title, detail, action }: { title: string; detail?: string; action?: ReactNode }) { return <div className="section-header"><div><h2>{title}</h2>{detail && <span>{detail}</span>}</div>{action}</div>; }
function statusLabel(status?: string | null) { return String(status ?? 'unknown').replaceAll('_', ' '); }

function Overview() {
  const q = useGetFuturesDashboard();
  const runs = useListBacktests();
  const settingsQ = useGetFuturesSettings();
  const account = q.data?.paperAccount;
  const risk = q.data?.risk;
  return <div className="page-content terminal-console">
    <section className="terminal-masthead" aria-label="CMB trading environment">
      <div className="terminal-brandline"><span className="terminal-emblem">CMB<span> / </span>01</span><span className="terminal-kicker">R.V EMPIRE · QUANTITATIVE RESEARCH DIVISION</span></div>
      <div className="terminal-context">
        <div><span>VENUE</span><b>BINANCE USDⓈ-M</b></div>
        <div><span>ANALYSIS FRAME</span><b>15 MIN · CLOSED CANDLES</b></div>
        <div><span>EXECUTION GATE</span><b className="gate-locked"><Shield size={12}/> LIVE ORDERS DISABLED</b></div>
      </div>
      <div className="terminal-masthead-mark" aria-hidden="true">CMB</div>
    </section>
    <PageTitle eyebrow="01 / ACCOUNT SNAPSHOT" title="Research overview" description="A clear view of the persisted paper account, current guardrails, and historical research." action={<Link href="/backtests" className="btn-primary" data-testid="link-run-backtest"><BarChart3 size={15} /> Open backtest lab <ArrowRight size={15} /></Link>} />
    <section className="system-pulse panel" aria-label="System status overview">
      <div className="system-pulse-heading"><div><span className="card-kicker"><Activity size={14}/> ENGINE PULSE</span><strong>Validation systems</strong></div><span className="pulse-caption">LIVE STATUS · SOURCE VERIFIED</span></div>
      <div className="system-pulse-grid">
        <div className={`pulse-item ${q.isError ? 'pulse-warn' : q.isLoading ? 'pulse-wait' : 'pulse-good'}`}><span className="pulse-led"/><div><b>ACCOUNT DATA</b><small>{q.isError ? 'API unavailable' : q.isLoading ? 'Checking connection' : 'Dashboard data received'}</small></div></div>
        <div className={`pulse-item ${risk?.status === 'within_limits' ? 'pulse-good' : risk ? 'pulse-warn' : 'pulse-wait'}`}><span className="pulse-led"/><div><b>RISK GUARDRAIL</b><small>{risk ? statusLabel(risk.status) : 'Awaiting risk status'}</small></div></div>
        <div className="pulse-item pulse-good"><span className="pulse-led"/><div><b>EXECUTION GATE</b><small>Live orders locked</small></div></div>
        <div className="pulse-item pulse-neutral"><span className="pulse-led"/><div><b>MARKET VENUE</b><small>Binance USDⓈ-M · 15m analysis</small></div></div>
      </div>
    </section>
    {q.isLoading ? <LoadingPanel /> : q.isError ? <QueryError retry={() => q.refetch()} /> : q.data && account && risk ? <>
      <div className="overview-grid">
        <div className="account-hero panel chart-grid"><div className="hero-top"><span className="metric-label">PAPER ACCOUNT EQUITY</span><span className="tag-outline"><span className="paper-dot" />PAPER ONLY</span></div><strong className={`hero-balance mono ${account.equity == null ? 'not-marked' : ''}`} data-testid="text-paper-equity">{account.equity == null ? 'Not marked' : money(account.equity)}</strong>{account.equity == null && <span className="mark-note">Unavailable — no fresh market mark</span>}<div className="hero-meta"><span>Starting balance <b className="mono">{money(account.initialBalance)}</b></span><span>Account balance <b className="mono">{money(account.balance)}</b></span></div><div className="hero-rule" /><div className="hero-pnl"><div><span>REALIZED P&L</span><b className={`mono ${account.realizedPnl >= 0 ? 'positive' : 'negative'}`}>{money(account.realizedPnl)}</b></div><div><span>UNREALIZED P&L</span><b className={`mono ${account.unrealizedPnl == null ? 'not-marked' : account.unrealizedPnl >= 0 ? 'positive' : 'negative'}`}>{account.unrealizedPnl == null ? 'Not marked' : money(account.unrealizedPnl)}</b></div></div><img className="watermark" src="/brand/rv-empire-watermark.png" alt="" aria-hidden="true" onError={e => { e.currentTarget.style.display = 'none'; }} /></div>
        <div className="risk-card panel"><div className="card-kicker"><Shield size={16} /> RISK CONTROL</div><div className={`risk-state ${risk.status === 'within_limits' ? 'good' : 'warn'}`} data-testid="status-risk-state"><span className="state-led" />{statusLabel(risk.status)}</div><div className="risk-track"><div className="risk-track-head"><span>Daily loss used</span><b className="mono">{money(risk.realizedLossToday)} <i>/</i> {money(risk.dailyLossCap)}</b></div><div className="track"><span style={{ width: `${Math.min(100, risk.realizedLossToday / risk.dailyLossCap * 100)}%` }} /></div></div><div className="risk-pairs"><div><span>Risk per trade</span><b className="mono">{money(risk.riskPerTrade)}</b></div><div><span>Trades today</span><b className="mono">{risk.tradesToday}<i> / {risk.maxTradesPerDay}</i></b></div></div><div className="risk-foot"><span>DAILY GUARDRAIL</span><span>{Math.max(0, risk.maxTradesPerDay - risk.tradesToday)} trades remaining</span></div></div>
      </div>
      <div className="metric-grid three"><Metric icon={Wallet} label="Open positions" value={String(account.openPositionCount)} note="Persisted simulated positions" /><Metric icon={Activity} label="Paper balance" value={money(account.balance)} note="After realized results" /><Metric icon={Gauge} label="Leverage setting" value={`${settingsQ.data?.leverage ?? '—'}×`} note="Configured paper leverage" /></div>
      <div className="content-grid overview-lower">
        <section className="panel section-panel"><SectionHeader title="Open positions" detail={`${account.openPositions.length} persisted position${account.openPositions.length === 1 ? '' : 's'}`} action={<Link href="/paper" className="text-link" data-testid="link-view-paper">Manage paper account <ArrowRight size={14} /></Link>} />
          {account.openPositions.length ? <div className="table-scroll"><table><thead><tr><th>MARKET / SIDE</th><th>ENTRY</th><th>STOP</th><th>TARGET</th><th>AI MANAGEMENT</th><th>RISK</th><th>OPENED</th></tr></thead><tbody>{account.openPositions.map(t => <tr key={t.id} data-testid={`row-open-position-${t.id}`}><td><b>{t.symbol}</b><span className={`side-label ${t.side}`}>{t.side}</span></td><td className="mono">{num(t.entryPrice)}</td><td className="mono">{num(t.stopPrice)}</td><td className="mono">{num(t.targetPrice)}</td><td><span className={`status-chip ${t.managementMode === "fixed_target" ? "pending" : "open"}`}>{String(t.managementMode ?? 'unknown').replaceAll("_", " ")}</span><span className="mono">{num(t.continuationScore, 0)}/100</span></td><td className="mono">{money(t.riskDollars)}</td><td>{dt(t.openedAt)}</td></tr>)}</tbody></table></div> : <EmptyState title="No open paper positions" note="Open a simulated position from Paper account. Nothing is traded live." icon={Target} action={<Link href="/paper" className="btn-secondary" data-testid="link-open-paper-account">Go to paper account</Link>} />}
        </section>
        <aside className="stack-panels">
          <div className="panel scanner-card"><div className="card-kicker"><Activity size={15} /> MARKET SCANNER</div><strong>Independent coin opportunities</strong><p>Read-only Binance USDT-M scan across eligible markets. No orders are placed.</p><div className="scanner-foot"><span>15M CLOSED-CANDLE ANALYSIS</span><Link href="/opportunities" className="text-link" data-testid="link-open-opportunities">Open scanner <ArrowRight size={13} /></Link></div></div>
          <div className="panel latest-card"><SectionHeader title="Latest backtest" action={<Link href="/backtests" className="icon-link" aria-label="Open backtests" data-testid="link-latest-backtest"><ArrowRight size={16} /></Link>} />{q.data.latestBacktest ? <><div className="latest-run"><span>{q.data.latestBacktest.symbol} · {q.data.latestBacktest.dataSource === 'csv_import' ? 'CSV IMPORT' : 'BINANCE USDⓈ-M'}</span><b className={`mono ${q.data.latestBacktest.netPnl >= 0 ? 'positive' : 'negative'}`}>{money(q.data.latestBacktest.netPnl)}</b></div><div className="latest-meta"><span>{q.data.latestBacktest.tradeCount} trades</span><span>{num(q.data.latestBacktest.winRate, 1)}% win rate</span></div><small>Saved {dt(q.data.latestBacktest.createdAt)}</small></> : <div className="compact-empty">No saved backtests yet.</div>}</div>
        </aside>
      </div>
      <section className="panel section-panel saved-section"><SectionHeader title="Saved research runs" detail="Persisted backtest records" action={<Link href="/backtests" className="text-link" data-testid="link-all-backtests">View backtest lab <ArrowRight size={14} /></Link>} />
        {runs.isLoading ? <div className="inline-loading">Loading saved runs…</div> : runs.isError ? <QueryError retry={() => runs.refetch()} /> : !Array.isArray(runs.data) ? <QueryError retry={() => runs.refetch()} label="Backtest API returned an unexpected response." /> : runs.data.length ? <div className="table-scroll"><table><thead><tr><th>MARKET / SOURCE</th><th>PERIOD</th><th>TRADES</th><th>WIN RATE</th><th>NET P&L</th><th>PROFIT FACTOR</th></tr></thead><tbody>{runs.data.slice(0, 5).map(r => <tr key={r.id}><td><b>{r.symbol}</b><span>{r.dataSource === 'csv_import' ? 'CSV import' : 'Binance USDⓈ-M'}</span></td><td>{new Date(r.startTime).toLocaleDateString()} — {new Date(r.endTime).toLocaleDateString()}</td><td className="mono">{r.tradeCount}</td><td className="mono">{num(r.winRate, 1)}%</td><td className={`mono ${r.netPnl >= 0 ? 'positive' : 'negative'}`}>{money(r.netPnl)}</td><td className="mono">{r.profitFactor == null ? '—' : num(r.profitFactor)}</td></tr>)}</tbody></table></div> : <EmptyState title="Your research history starts here" note="No backtest records are saved yet. Configure a six-month 15-minute study to create the first persisted run." icon={LineChart} action={<Link href="/backtests" className="btn-primary" data-testid="link-start-first-backtest"><BarChart3 size={15} /> Configure a backtest</Link>} />}
      </section>
      <SettingsCard />
    </> : null}
  </div>;
}

function SettingsCard() {
  const q = useGetFuturesSettings();
  const qc = useQueryClient();
  const mutation = useUpdateFuturesSettings();
  const [form, setForm] = useState<FuturesSettings>(defaultSettings);
  const [editing, setEditing] = useState(false);
  useEffect(() => { if (q.data && !editing) setForm(q.data); }, [q.data, editing]);
  const set = (key: keyof FuturesSettings, value: number) => setForm(curr => ({ ...curr, [key]: value } as FuturesSettings));
  const save = () => mutation.mutate({ data: form }, { onSuccess: (value) => { qc.setQueryData(getGetFuturesSettingsQueryKey(), value); qc.invalidateQueries({ queryKey: getGetFuturesDashboardQueryKey() }); setEditing(false); } });
  if (q.isLoading || q.isError || !q.data) return null;
  return <section className="panel settings-panel"><div className="settings-heading"><div><div className="card-kicker"><SlidersHorizontal size={15} /> PAPER RISK PROFILE</div><p>Saved assumptions applied to paper entries and new backtests.</p></div>{editing ? <div className="button-row"><button className="btn-quiet" onClick={() => { setForm(q.data!); setEditing(false); }} data-testid="button-cancel-settings">Cancel</button><button className="btn-primary small" onClick={save} disabled={mutation.isPending} data-testid="button-save-settings">{mutation.isPending ? 'Saving…' : 'Save assumptions'}</button></div> : <button className="btn-secondary" onClick={() => setEditing(true)} data-testid="button-edit-settings"><SlidersHorizontal size={14} /> Edit assumptions</button>}</div>
    <div className="settings-grid">{([
      ['initialBalance', 'Initial balance', 'USD'], ['targetRR', 'Default target', 'R'], ['leverage', 'Leverage', '×'], ['riskPerTrade', 'Risk per trade', '%'], ['maxAggregateOpenRiskPercent', 'Maximum aggregate open risk', '%'], ['dailyLossCap', 'Daily loss cap', '%'], ['maxTradesPerDay', 'Max trades / day', 'trades'], ['feeBps', 'Fee', 'bps'], ['slippageBps', 'Slippage', 'bps'], ['fundingBpsPer8h', 'Funding / 8h', 'bps']
    ] as [keyof FuturesSettings, string, string][]).map(([key, label, unit]) => <label key={key} className="setting-field"><span>{label}</span>{editing ? key === 'targetRR' ? <select value={form.targetRR} onChange={e => set(key, Number(e.target.value))} data-testid={`select-setting-${key}`}><option value={9}>1:9</option><option value={2}>1:2</option><option value={1.5}>1:1.5</option><option value={3}>1:3</option></select> : <input type="number" min={key === 'maxAggregateOpenRiskPercent' ? 0.1 : key === 'leverage' || key === 'maxTradesPerDay' ? 1 : 0} max={key === 'leverage' ? 10 : key === 'maxTradesPerDay' ? 3 : key === 'maxAggregateOpenRiskPercent' ? 100 : key === 'riskPerTrade' ? 5 : key === 'dailyLossCap' ? 100 : 100000000} step={key === 'initialBalance' || key === 'riskPerTrade' || key === 'dailyLossCap' || key === 'maxAggregateOpenRiskPercent' ? '0.1' : '1'} value={form[key]} onChange={e => set(key, Number(e.target.value))} data-testid={`input-setting-${key}`} /> : <b className="mono">{key === 'initialBalance' ? money(q.data[key] as number) : key === 'riskPerTrade' || key === 'dailyLossCap' ? `${num(q.data[key] as number, 1)}%` : key === 'targetRR' ? `1:${q.data.targetRR}` : `${q.data[key]}${unit === 'USD' ? '' : unit}`}</b>}</label>)}</div>
    {mutation.isError && <p className="mutation-error">Settings were not saved. Review the values and retry.</p>}
  </section>;
}

function Backtests() {
  const qc = useQueryClient();
  const settingsQ = useGetFuturesSettings();
  const runsQ = useListBacktests();
  const savedRuns = Array.isArray(runsQ.data) ? runsQ.data : [];
  const runsResponseInvalid = !runsQ.isLoading && !runsQ.isError && runsQ.data !== undefined && !Array.isArray(runsQ.data);
  const create = useCreateBacktest();
  const [targetRR, setTargetRR] = useState<FuturesSettings['targetRR']>(3);
  const [months, setMonths] = useState(6);
  const [settings, setSettings] = useState<FuturesSettings>(defaultSettings);
  const [candles, setCandles] = useState<Candle[] | undefined>();
  const [csvName, setCsvName] = useState('');
  const [selectedId, setSelectedId] = useState('');
  const [report, setReport] = useState<BacktestReport | null>(null);
  const [notice, setNotice] = useState('');
  useEffect(() => { if (settingsQ.data) { setSettings(settingsQ.data); setTargetRR(settingsQ.data.targetRR); } }, [settingsQ.data]);
  useEffect(() => { if (!selectedId && savedRuns.length) setSelectedId(savedRuns[0].id); }, [runsQ.data, selectedId]);
  const selectedQ = useGetBacktest(selectedId, { query: { enabled: !!selectedId, queryKey: getGetBacktestQueryKey(selectedId) } });
  useEffect(() => { if (selectedQ.data) setReport(selectedQ.data); }, [selectedQ.data]);
  const setNum = (key: keyof FuturesSettings, value: number) => setSettings(prev => ({ ...prev, [key]: value } as FuturesSettings));
  const onCsv = async (file?: File) => {
    setNotice('');
    if (!file) return;
    setCsvName(file.name);

    try {
      const raw = await file.text();
      const lines = raw.replace(/^\uFEFF/, '').split(/\r?\n/).filter(line => line.trim());

      if (lines.length < 2) throw new Error('CSV has no candle rows');

      const parseRow = (line: string) => {
        const fields: string[] = [];
        let field = '';
        let quoted = false;

        for (let i = 0; i < line.length; i++) {
          const char = line[i];

          if (char === '"') {
            if (quoted && line[i + 1] === '"') {
              field += '"';
              i++;
            } else {
              quoted = !quoted;
            }
          } else if (char === ',' && !quoted) {
            fields.push(field.trim());
            field = '';
          } else {
            field += char;
          }
        }

        if (quoted) throw new Error('CSV contains an unclosed quoted field');
        fields.push(field.trim());
        return fields;
      };

      const headers = parseRow(lines[0]).map(h => h.toLowerCase().replace(/[\s_-]/g, ''));
      const idx = (...names: string[]) => headers.findIndex(h => names.includes(h));
      const timeI = idx('opentime', 'timestamp', 'time', 'date');
      const openI = idx('open', 'o');
      const highI = idx('high', 'h');
      const lowI = idx('low', 'l');
      const closeI = idx('close', 'c');
      const volI = idx('volume', 'vol', 'v');

      if ([timeI, openI, highI, lowI, closeI].some(i => i < 0)) {
        throw new Error('CSV headers need time/open/high/low/close columns');
      }

      const parsed = lines.slice(1).map((line, index) => {
        const row = parseRow(line);

        if (row.length < headers.length) {
          throw new Error(`CSV row ${index + 2} has missing columns`);
        }

        const timestamp = row[timeI];
        const numericTime = /^\d+(?:\.\d+)?$/.test(timestamp) ? Number(timestamp) : NaN;
        const openTime = Number.isFinite(numericTime)
          ? (numericTime < 1e12 ? numericTime * 1000 : numericTime)
          : Date.parse(timestamp);

        const open = Number(row[openI]);
        const high = Number(row[highI]);
        const low = Number(row[lowI]);
        const close = Number(row[closeI]);
        const volume = volI >= 0 && row[volI] !== '' ? Number(row[volI]) : 0;

        if (
          !Number.isSafeInteger(openTime) ||
          ![open, high, low, close, volume].every(Number.isFinite) ||
          open <= 0 || high <= 0 || low <= 0 || close <= 0 || volume < 0 ||
          high < Math.max(open, close, low) ||
          low > Math.min(open, close, high)
        ) {
          throw new Error(`CSV row ${index + 2} contains invalid candle values`);
        }

        if (openTime % CANDLE_INTERVAL_MS !== 0) {
          throw new Error(`CSV row ${index + 2} is not aligned to a 15-minute candle`);
        }

        return { openTime, open, high, low, close, volume };
      });

      parsed.sort((a, b) => a.openTime - b.openTime);

      if (parsed.length < 50) {
        throw new Error(`At least 50 valid 15-minute candles are required; found ${parsed.length}`);
      }

      for (let i = 1; i < parsed.length; i++) {
        const difference = parsed[i].openTime - parsed[i - 1].openTime;

        if (difference === 0) {
          throw new Error('CSV contains duplicate candle timestamps');
        }

        if (difference !== CANDLE_INTERVAL_MS) {
          throw new Error('CSV contains missing 15-minute candles');
        }
      }

      setCandles(parsed);
      setNotice(`${parsed.length.toLocaleString()} continuous 15-minute candles loaded from CSV.`);
    } catch (e) {
      setCandles(undefined);
      setCsvName('');
      setNotice(e instanceof Error ? e.message : 'Unable to read CSV file.');
    }
  };
  const run = () => {
    const input: BacktestInput = { months, targetRR, leverage: settings.leverage, riskPerTrade: 1, atrMultiplier: 2.5, dailyLossCap: settings.dailyLossCap, maxTradesPerDay: settings.maxTradesPerDay, feeBps: settings.feeBps, slippageBps: settings.slippageBps, fundingBpsPer8h: settings.fundingBpsPer8h, ...(candles ? { candles } : {}) };
    create.mutate({ data: input }, { onSuccess: async value => { setReport(value); setSelectedId(value.run.id); setNotice(`Saved run ${value.run.id.slice(0, 8)}…`); await qc.invalidateQueries({ queryKey: getListBacktestsQueryKey() }); await qc.invalidateQueries({ queryKey: getGetFuturesDashboardQueryKey() }); qc.setQueryData(getGetBacktestQueryKey(value.run.id), value); } });
  };
  const exportTrades = () => {
    if (!report?.trades.length) return;
    const headers = ['id','side','entryTime','exitTime','entryPrice','stopPrice','targetPrice','exitPrice','quantity','leverage','marginRequired','plannedRiskDollars','grossPnl','fees','slippage','funding','netPnl','exitReason','managementMode','continuationScore'];
    const csv = [headers.join(','), ...report.trades.map(t => headers.map(h => JSON.stringify((t as unknown as Record<string, unknown>)[h] ?? '')).join(','))].join('\n');
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    const a = document.createElement('a'); a.href = url; a.download = `cmb-backtest-${report.run.id}.csv`; a.click(); URL.revokeObjectURL(url);
  };
  const chartData = useMemo(() => report?.equityCurve ?? [], [report]);
  return <div className="page-content">
    <PageTitle eyebrow="02 / HISTORICAL RESEARCH" title="Backtest lab" description={`Evaluate BTCUSDT on closed 15-minute candles across the most recent ${months} ${months === 1 ? "month" : "months"}. Every run is saved for comparison.`} action={<span className="tag-outline"><Clock3 size={13} /> {`15 MIN · ${months} ${months === 1 ? "MONTH" : "MONTHS"}`}</span>} />
    <div className="backtest-layout">
      <aside className="config-column">
        <section className="panel config-panel"><div className="config-head"><div className="card-kicker"><SlidersHorizontal size={15} /> RUN CONFIGURATION</div><span className="locked-note"><Check size={12} /> PERSISTED PROFILE</span></div>
          <div className="config-market"><span className="market-icon">₿</span><div><b>BTCUSDT</b><small>USDⓈ-M perpetual · 15-minute</small></div><span className="historical-chip">HISTORICAL</span></div>
          <label className="field-label">BACKTEST WINDOW <span>SELECT PERIOD</span><div className="input-wrap"><select value={months} onChange={e => setMonths(Number(e.target.value))} data-testid="input-backtest-window"><option value={6}>6 months</option><option value={12}>12 months</option></select><Clock3 size={15} /></div></label>
          <label className="field-label">TARGET RISK / REWARD <span>EXPLICIT SELECTION</span><div className="rr-selector" role="group" aria-label="Target risk reward"><button className={targetRR === 9 ? 'selected' : ''} onClick={() => setTargetRR(9)} data-testid="button-target-rr-9"><b>1 : 9</b><small>Additional target</small></button><button className={targetRR === 2 ? 'selected' : ''} onClick={() => setTargetRR(2)} data-testid="button-target-rr-2"><b>1 : 2</b><small>Comparison target</small></button><button className={targetRR === 1.5 ? 'selected' : ''} onClick={() => setTargetRR(1.5)} data-testid="button-target-rr-1-5"><b>1 : 1.5</b><small>Additional target</small></button><button className={targetRR === 3 ? 'selected' : ''} onClick={() => setTargetRR(3)} data-testid="button-target-rr-3"><b>1 : 3</b><small>Default target</small></button></div></label>
          <div className="config-divider"><span>RISK & COST ASSUMPTIONS</span></div>
          <div className="config-fields">{([['leverage','Leverage','×'],['dailyLossCap','Daily loss cap','$'],['maxTradesPerDay','Max trades / day',''],['feeBps','Fee','bps'],['slippageBps','Slippage','bps'],['fundingBpsPer8h','Funding / 8h','bps']] as [keyof FuturesSettings,string,string][]).map(([key,label,unit])=><label className="mini-field" key={key}><span>{label}</span><div><input type="number" min={key === 'leverage' || key === 'maxTradesPerDay' ? 1 : 0} max={key === 'leverage' ? 10 : key === 'maxTradesPerDay' ? 3 : 100} step={key === 'riskPerTrade' || key === 'dailyLossCap' ? '0.01' : '1'} value={settings[key]} onChange={e => setNum(key, Number(e.target.value))} data-testid={`input-backtest-${key}`} /><small>{unit}</small></div></label>)}</div>
          <label className="field-label upload-label">CANDLE SOURCE <span>OPTIONAL</span><div className="upload-box"><input type="file" accept=".csv,text/csv" onChange={e => onCsv(e.target.files?.[0])} data-testid="input-candle-csv" /><Upload size={18} /><b>{csvName || 'Import candle CSV'}</b><small>{candles ? `${candles.length.toLocaleString()} parsed 15-minute candles` : 'Otherwise use public USDⓈ-M historical candles'}</small></div></label>
          {notice && <div className={`form-note ${candles ? 'success' : ''}`} data-testid="text-csv-status">{notice}</div>}
          {create.isError && <div className="mutation-error" data-testid="status-backtest-error">{apiErrorMessage(create.error, 'Backtest could not be completed. Check Binance access or import a valid 15-minute CSV.')}</div>}
          <button className="btn-primary run-button" onClick={run} disabled={create.isPending} data-testid="button-run-backtest">{create.isPending ? <><span className="button-pulse" /> Running {months}-month study…</> : <><Sparkles size={16} /> Run backtest <ArrowRight size={15} /></>}</button>
          <p className="subtle-note">The selected 1:{targetRR} target is sent as configured. No silent changes.</p>
        </section>
        <section className="panel run-list"><SectionHeader title="Saved runs" detail={`${runsQ.data?.length ?? 0} records`} action={<History size={14} className="muted-icon" />} />
          {runsQ.isLoading ? <div className="inline-loading">Retrieving saved runs…</div> : runsQ.isError ? <QueryError retry={() => runsQ.refetch()} /> : runsResponseInvalid ? <QueryError retry={() => runsQ.refetch()} label="Backtest API returned an unexpected response." /> : savedRuns.length ? savedRuns.map(r => <button key={r.id} onClick={() => { setSelectedId(r.id); setReport(null); }} className={`run-item ${selectedId === r.id ? 'active' : ''}`} data-testid={`button-select-run-${r.id}`}><span className="run-target">{r.symbol}<i>{r.dataSource === 'csv_import' ? 'CSV' : 'USDⓈ-M'}</i></span><b className={`mono ${r.netPnl >= 0 ? 'positive' : 'negative'}`}>{money(r.netPnl)}</b><small>{r.tradeCount} trades · {num(r.winRate, 1)}% win · {new Date(r.createdAt).toLocaleDateString()}</small></button>) : <div className="compact-empty">No saved runs. Configure and run your first study.</div>}
        </section>
         <section className="panel methodology-panel">
           <div className="card-kicker"><CircleHelp size={15} /> STRATEGY & MODELING RULES</div>
           <ul>
             <li><b>Long:</b> closed candle EMA20 above EMA50 and RSI14 from 52 to 68.</li>
             <li><b>Short:</b> closed candle EMA20 below EMA50 and RSI14 from 32 to 48.</li>
             <li><b>Execution:</b> signal on a closed 15-minute candle; enter at the next candle open.</li>
             <li><b>Stop and target:</b> stop distance is 2.5× ATR14 from entry; target is the selected 1:9 or 1:2 multiple.</li>
             <li><b>Same-candle ambiguity:</b> if stop and target both trade, assume the stop fills first. A stop gap fills at the candle open.</li>
             <li><b>Size and leverage:</b> quantity = dollar risk ÷ stop distance. Leverage changes required margin only.</li>
             <li><b>Costs:</b> configured fees and slippage apply on entry and exit. Funding uses the configured rate per 8 hours, prorated by holding time; it is an estimate, not historical funding data.</li>
             <li><b>Limits:</b> maximum entries are counted by UTC entry day; the loss cap uses realized net P&amp;L by UTC exit day.</li>
           </ul>
         </section>
      </aside>
      <section className="report-column">
        {selectedQ.isError && selectedId ? <QueryError retry={() => selectedQ.refetch()} label="Could not load this saved backtest." /> : null}
        {create.isPending || (selectedQ.isLoading && selectedId && !report) ? <LoadingPanel label="Loading backtest report and trade ledger" /> : report ? <BacktestReportView report={report} chartData={chartData} onExport={exportTrades} /> : <div className="panel report-placeholder chart-grid"><div className="placeholder-emblem"><LineChart size={28} /></div><span className="eyebrow">REPORT VIEW</span><h2>Research begins with<br />a clear hypothesis.</h2><p>Run a six-month BTCUSDT study or select a saved run to inspect its metrics, equity curve, and complete ledger.</p><div className="placeholder-tags"><span>15M CANDLES</span><span>FEE-AWARE</span><span>REPRODUCIBLE</span></div></div>}
      </section>
    </div>
  </div>;
}

function BacktestReportView({ report, chartData, onExport }: { report: BacktestReport; chartData: { time: string; equity: number }[]; onExport: () => void }) {
  const [tab, setTab] = useState<'ledger' | 'daily'>('ledger');
  const m = report.metrics;
  return <div className="report-stack"><section className="panel report-head"><div><div className="card-kicker"><FileText size={14} /> BACKTEST REPORT</div><h2>{report.run.symbol} <span className="tag-outline">1:{report.configuration.targetRR} TARGET</span></h2><p>{new Date(report.run.startTime).toLocaleDateString()} – {new Date(report.run.endTime).toLocaleDateString()} <i>·</i> {report.run.dataSource === 'csv_import' ? 'Imported CSV candles' : 'Binance USDⓈ-M candles'}</p></div><div className="report-id">RUN ID <b className="mono">{report.run.id}</b></div></section>
      <div className="metric-grid report-metrics"><Metric label="Net P&L" value={money(m.netPnl)} tone={m.netPnl >= 0 ? 'positive' : 'negative'} note="After fees, slippage & funding" /><Metric label="Win rate" value={`${num(m.winRate, 1)}%`} note={`${m.wins} wins · ${m.losses} losses`} /><Metric label="Profit factor" value={m.profitFactor == null ? '—' : num(m.profitFactor)} note="Gross wins / gross losses" /><Metric label="Expectancy" value={money(m.expectancy)} tone={m.expectancy >= 0 ? 'positive' : 'negative'} note="Average net P&L per trade" /><Metric label="Max drawdown" value={money(m.maxDrawdown)} tone={m.maxDrawdown > 0 ? 'negative' : 'positive'} note="Peak-to-trough equity" /><Metric label="Trade count" value={String(m.tradeCount)} note={`Longest losing streak · ${m.longestLosingStreak}`} /></div>
      <section className="panel equity-panel"><SectionHeader title="Equity curve" detail="Persisted report equity · USD" action={<span className="chart-legend"><i /> EQUITY</span>} />{chartData.length > 1 ? <div className="equity-chart" data-testid="chart-equity-curve"><ResponsiveContainer width="100%" height="100%"><AreaChart data={chartData} margin={{ top: 10, right: 12, left: 0, bottom: 0 }}><defs><linearGradient id="equityFill" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor="#db343a" stopOpacity={0.22} /><stop offset="100%" stopColor="#db343a" stopOpacity={0} /></linearGradient></defs><CartesianGrid stroke="rgba(255,255,255,.055)" vertical={false} /><XAxis dataKey="time" tickFormatter={v => new Date(v).toLocaleDateString([], { month: 'short', day: 'numeric' })} tick={{ fill: '#74777e', fontSize: 10 }} axisLine={false} tickLine={false} minTickGap={38} /><YAxis tickFormatter={v => `$${(v / 1000).toFixed(1)}k`} tick={{ fill: '#74777e', fontSize: 10 }} axisLine={false} tickLine={false} width={48} /><ChartTooltip contentStyle={{ background: '#17181b', border: '1px solid #36383e', borderRadius: 6, fontSize: 12 }} labelFormatter={v => dt(String(v))} formatter={(v: number) => [money(v), 'Equity']} /><Area type="monotone" dataKey="equity" stroke="#d83a40" strokeWidth={2} fill="url(#equityFill)" activeDot={{ r: 4, fill: '#e24b51', stroke: '#151618', strokeWidth: 2 }} /></AreaChart></ResponsiveContainer></div> : <EmptyState title="No equity points in this report" note="The API returned no persisted equity curve for this run." icon={LineChart} />}</section>
      <section className="panel ledger-panel"><div className="ledger-heading"><div><SectionHeader title="Trade detail" detail={`${report.trades.length} historical fills`} /></div><button className="btn-secondary" onClick={onExport} disabled={!report.trades.length} data-testid="button-export-backtest-csv"><Download size={14} /> Export CSV</button></div><div className="tab-row"><button className={tab === 'ledger' ? 'active' : ''} onClick={() => setTab('ledger')} data-testid="tab-trade-ledger">Trade ledger</button><button className={tab === 'daily' ? 'active' : ''} onClick={() => setTab('daily')} data-testid="tab-daily-pnl">Daily P&amp;L</button></div>{tab === 'ledger' ? report.trades.length ? <div className="table-scroll"><table><thead><tr><th>SIDE</th><th>ENTRY / EXIT</th><th>PRICES · ENTRY / EXIT</th><th>EXIT REASON</th><th>MANAGEMENT</th><th>GROSS</th><th>COSTS</th><th>NET P&amp;L</th></tr></thead><tbody>{report.trades.map(t => <tr key={t.id} data-testid={`row-backtest-trade-${t.id}`}><td><span className={`side-label ${t.side}`}>{t.side}</span></td><td>{dt(t.entryTime)}<span>{dt(t.exitTime)}</span></td><td className="mono">{num(t.entryPrice)} <ArrowRight size={11} /> {num(t.exitPrice)}</td><td><span className="exit-reason">{statusLabel(t.exitReason)}</span></td><td><span className="exit-reason">{String(t.managementMode ?? "unknown").replace(/_/g, " ")}</span><span className="mono">{num(t.continuationScore, 0)}/100</span></td><td className="mono">{money(t.grossPnl)}</td><td className="mono">{money(t.fees + t.slippage + t.funding)}</td><td className={`mono ${t.netPnl >= 0 ? 'positive' : 'negative'}`}>{money(t.netPnl)}</td></tr>)}</tbody></table></div> : <EmptyState title="No trades in this report" note="The selected persisted run contains no ledger rows." icon={History} /> : report.dailyPnl.length ? <div className="table-scroll"><table><thead><tr><th>DATE</th><th>TRADES</th><th>NET P&amp;L</th><th>RUNNING VIEW</th></tr></thead><tbody>{report.dailyPnl.map(day => <tr key={day.date}><td>{day.date}</td><td className="mono">{day.tradeCount}</td><td className={`mono ${day.netPnl >= 0 ? 'positive' : 'negative'}`}>{money(day.netPnl)}</td><td><span className={`pnl-meter ${day.netPnl >= 0 ? 'up' : 'down'}`} style={{ width: `${Math.max(6, Math.min(100, Math.abs(day.netPnl) / Math.max(1, ...report.dailyPnl.map(d => Math.abs(d.netPnl))) * 100))}%` }} /></td></tr>)}</tbody></table></div> : <EmptyState title="No daily P&amp;L records" note="There are no persisted daily aggregates for this backtest." icon={CalendarDays} />}</section>
      <div className="cost-breakdown">{[['Gross P&L', m.grossPnl], ['Fees', -m.totalFees], ['Slippage', -m.totalSlippage], ['Funding', -m.totalFunding]].map(([label, value]) => <div key={String(label)}><span>{label}</span><b className={`mono ${Number(value) >= 0 ? 'positive' : 'negative'}`}>{money(Number(value))}</b></div>)}</div>
    </div>;
}


type OpportunityScanItem = {
  symbol: string;
  side: "long" | "short";
  entryPrice: number;
  secondEntryPrice?: number;
  currentPrice?: number;
  stopPrice: number;
  targetPrice: number;
  riskReward: 3;
  strength: number;
  explanation: string;
  signalTime: string;
  signalAgeMinutes: number;
  quoteVolume24h: number;
  chartCandles?: Array<{ openTime: number; open: number; high: number; low: number; close: number }>;
};
type OpportunityScanResponse = {
  scannedAt: string;
  marketUniverse: number;
  marketsAnalyzed: number;
  marketsSucceeded: number;
  marketDataFailures: number;
  skippedNoVolumeCount: number;
  scanComplete: boolean;
  scanCoverage: string;
  opportunities: OpportunityScanItem[];
  strategy: string;
  source: string;
  executionEnabled: false;
  activity: {
    trading: string[];
    awaitingEntry: string[];
    awaitingEntryStatus: string;
    signalScan: {
      signalCount: number;
      marketUniverse: number;
      evaluatedSymbolCount: number;
      marketDataFailures: number;
      scanComplete: boolean;
    };
  };
};

const priceFmt = (value?: number | null) => {
  if (value == null || !Number.isFinite(value)) return "—";
  const decimals = value >= 1000 ? 2 : value >= 1 ? 4 : value >= 0.01 ? 6 : 8;
  return value.toLocaleString("en-US", { minimumFractionDigits: Math.min(2, decimals), maximumFractionDigits: decimals });
};
const compactDuration = (minutes: number) => minutes < 60 ? `${minutes}m` : `${Math.floor(minutes / 60)}h ${minutes % 60}m`;

function CoinLogo({ symbol, size = 35 }: { symbol: string; size?: number }) {
  const normalized = String(symbol ?? "").trim().toUpperCase().replace(/\s+/g, "");
  // Binance perpetual symbols can include quote assets and contract multipliers.
  // Keep genuine numeric tickers (notably 1INCH) intact.
  const withoutContract = normalized.replace(/_PERP$/, "").replace(/(USDT|USDC|BUSD|FDUSD|TUSD|USD)$/, "");
  const rawBase = withoutContract.replace(/^(?:1000|10000|100000|1000000)(?=[A-Z])/, "").toLowerCase() || "coin";
  // Icon-pack filenames are usually tickers; CoinCap uses asset IDs for some coins.
  const iconAliases: Record<string, string> = {
    xbt: "btc", bcc: "bch", xdg: "doge", miota: "iota", inch: "1inch",
  };
  const coinCapAliases: Record<string, string> = {
    xbt: "bitcoin", bcc: "bitcoin-cash", matic: "polygon", xdg: "dogecoin",
    miota: "iota", arb: "arbitrum", op: "optimism", wif: "dogwifhat",
    btt: "bittorrent", people: "constitutiondao", cake: "pancakeswap",
    fil: "filecoin", shib: "shiba-inu", fet: "fetch-ai", tao: "bittensor",
    render: "render-token", near: "near-protocol", pol: "polygon",
    apt: "aptos", tia: "celestia",
  };
  const iconAsset = encodeURIComponent(iconAliases[rawBase] ?? rawBase);
  const coinCapAsset = encodeURIComponent(coinCapAliases[rawBase] ?? rawBase);
  const sources = [
    `https://cdn.jsdelivr.net/gh/spothq/cryptocurrency-icons@master/128/color/${iconAsset}.png`,
    `https://assets.coincap.io/assets/icons/${coinCapAsset}@2x.png`,
    `https://cdn.jsdelivr.net/npm/cryptocurrency-icons@0.18.1/128/color/${iconAsset}.png`,
  ];
  const [imageState, setImageState] = useState({ symbol: normalized, index: 0, loaded: false });
  // Derive state by symbol so a recycled list row never briefly shows the previous coin.
  const active = imageState.symbol === normalized ? imageState : { symbol: normalized, index: 0, loaded: false };
  const initials = rawBase.toUpperCase().slice(0, 4) || "COIN";
  const fallbackHue = [...rawBase].reduce((sum, char) => sum + char.charCodeAt(0), 0) % 360;
  const updateImage = (next: { symbol: string; index: number; loaded: boolean }) => {
    setImageState(current => current.symbol === normalized ? next : current);
  };
  return <span className="coin-logo-wrap" style={{ width: size, height: size, flexBasis: size, "--coin-hue": fallbackHue } as React.CSSProperties} role="img" aria-label={`${rawBase.toUpperCase()} logo`} title={normalized || "Unknown coin"}>
    <span className="coin-logo-fallback" aria-hidden="true">{initials}</span>
    {active.index < sources.length && <img key={`${normalized}-${active.index}`} className={`coin-logo${active.loaded ? " coin-logo-loaded" : ""}`} src={sources[active.index]} alt="" loading="lazy" decoding="async" referrerPolicy="no-referrer" onLoad={() => updateImage({ symbol: normalized, index: active.index, loaded: true })} onError={() => updateImage({ symbol: normalized, index: active.index + 1, loaded: false })} />}
  </span>;
}

async function fetchOpportunityCandles(symbol: string): Promise<NonNullable<OpportunityScanItem["chartCandles"]>> {
  const basePath = import.meta.env.BASE_URL.replace(/\/$/, "");
  const apiUrl = `${basePath}/api/futures/opportunities/${encodeURIComponent(symbol)}/candles`;
  let apiFailure: Error | null = null;
  try {
    const response = await fetch(apiUrl, { headers: { accept: "application/json" }, cache: "no-store" });
    const payload = await response.json() as { candles?: OpportunityScanItem["chartCandles"]; error?: string };
    if (!response.ok) throw new Error(payload.error || `Candle API failed (${response.status}).`);
    const valid = (payload.candles ?? []).filter(c => c &&
      [c.openTime, c.open, c.high, c.low, c.close].every(Number.isFinite) &&
      c.openTime > 0 && c.open > 0 && c.high >= Math.max(c.open, c.close, c.low) &&
      c.low <= Math.min(c.open, c.close, c.high) && c.low > 0 && c.close > 0)
      .sort((a, b) => a.openTime - b.openTime);
    if (valid.length >= 2) return valid;
    throw new Error("The CMB candle API returned fewer than two valid closed candles.");
  } catch (error) {
    apiFailure = error instanceof Error ? error : new Error("CMB candle API request failed.");
  }

  // Direct public Binance fallback: charts remain independent of the local API proxy.
  const url = new URL("https://fapi.binance.com/fapi/v1/klines");
  url.searchParams.set("symbol", symbol);
  url.searchParams.set("interval", "15m");
  url.searchParams.set("limit", "60");
  const response = await fetch(url, { headers: { accept: "application/json" }, cache: "no-store" });
  if (!response.ok) throw new Error(`CMB API: ${apiFailure.message} Direct Binance fallback: HTTP ${response.status}.`);
  const payload: unknown = await response.json();
  if (!Array.isArray(payload)) throw new Error("Binance returned an invalid candle payload.");
  const now = Date.now();
  const byTime = new Map<number, NonNullable<OpportunityScanItem["chartCandles"]>[number]>();
  for (const row of payload) {
    if (!Array.isArray(row) || row.length < 7) continue;
    const candle = { openTime: Number(row[0]), open: Number(row[1]), high: Number(row[2]), low: Number(row[3]), close: Number(row[4]) };
    const closeTime = Number(row[6]);
    if (!Number.isSafeInteger(candle.openTime) || !Number.isFinite(closeTime) || closeTime >= now ||
        ![candle.open, candle.high, candle.low, candle.close].every(Number.isFinite) ||
        candle.open <= 0 || candle.high < Math.max(candle.open, candle.close, candle.low) ||
        candle.low > Math.min(candle.open, candle.close, candle.high) || candle.low <= 0 || candle.close <= 0) continue;
    byTime.set(candle.openTime, candle);
  }
  const candles = [...byTime.values()].sort((a, b) => a.openTime - b.openTime).slice(-48);
  if (candles.length < 2) throw new Error(`Not enough closed Binance candles for ${symbol}. ${apiFailure.message}`);
  return candles;
}

function MiniCandlestickChart({ candles, symbol, large = false }: { candles?: OpportunityScanItem["chartCandles"]; symbol: string; large?: boolean }) {
  const rows = (candles ?? []).filter(c => [c.openTime, c.open, c.high, c.low, c.close].every(Number.isFinite) &&
    c.open > 0 && c.high > 0 && c.low > 0 && c.close > 0 &&
    c.high >= Math.max(c.open, c.close, c.low) && c.low <= Math.min(c.open, c.close, c.high))
    .sort((a, b) => a.openTime - b.openTime);
  if (rows.length < 2) return <div className="opportunity-chart-empty">Candlestick history is being refreshed for this market.</div>;
  const width = large ? 960 : 360; const height = large ? 300 : 112; const pad = large ? 18 : 7;
  const min = Math.min(...rows.map(c => c.low)); const max = Math.max(...rows.map(c => c.high));
  const span = Math.max(max - min, Math.abs(max) * 0.000001, 0.00000001);
  const y = (price: number) => pad + ((max - price) / span) * (height - pad * 2);
  const step = (width - pad * 2) / rows.length;
  const bodyWidth = Math.max(2, Math.min(7, step * 0.62));
  return <div className="opportunity-chart" role="img" aria-label={`48 recent closed 15-minute candlesticks for ${symbol}`}>
    <div className="opportunity-chart-head"><span>15M PRICE ACTION</span><span>{rows.length} CLOSED CANDLES</span></div>
    <svg viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none">
      {[0,1,2,3].map(n => <line key={n} x1="0" x2={width} y1={pad + n * (height - pad * 2) / 3} y2={pad + n * (height - pad * 2) / 3} className="candle-gridline" />)}
      {rows.map((candle, index) => {
        const x = pad + index * step + step / 2;
        const rising = candle.close >= candle.open;
        const top = y(Math.max(candle.open, candle.close));
        const bottom = y(Math.min(candle.open, candle.close));
        return <g key={candle.openTime}>
          <line x1={x} x2={x} y1={y(candle.high)} y2={y(candle.low)} className={rising ? "candle-wick up" : "candle-wick down"} />
          <rect x={x - bodyWidth / 2} y={top} width={bodyWidth} height={Math.max(1.5, bottom - top)} rx=".6" className={rising ? "candle-body up" : "candle-body down"} />
        </g>;
      })}
    </svg>
    <div className="opportunity-chart-foot"><span>{priceFmt(rows[0].open)} <i>START</i></span><span>{priceFmt(rows[rows.length - 1].close)} <i>LATEST CLOSE</i></span></div>
  </div>;
}

function OpportunityCard({ item, scannedAt, onSelect }: { item: OpportunityScanItem; scannedAt: string; onSelect: (item: OpportunityScanItem) => void }) {
  const isLong = item.side === "long";
  const riskDistance = Math.abs(item.entryPrice - item.stopPrice);
  const target = (multiple: number) => item.entryPrice + (isLong ? 1 : -1) * riskDistance * multiple;
  const scanAgeSeconds = Math.max(0, Math.floor((Date.now() - Date.parse(scannedAt)) / 1000));
  const zoneTwo = item.secondEntryPrice ?? (item.entryPrice + (isLong ? -1 : 1) * riskDistance * 0.2);
  return <article className={`opportunity-card panel ${item.side}`} data-testid={`card-opportunity-${item.symbol}`} onClick={() => onSelect(item)}>
    <div className="opportunity-card-head">
      <div className="opportunity-identity">
        <span className={`direction-arrow ${item.side}`} aria-label={isLong ? "Uptrend" : "Downtrend"}>{isLong ? <svg viewBox="0 0 32 24" width="30" height="24" fill="none" aria-hidden="true"><path d="M2 20 L8 12 L12 15 L19 7 L23 10 L30 2" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" /></svg> : <svg viewBox="0 0 32 24" width="30" height="24" fill="none" aria-hidden="true"><path d="M2 2 L8 10 L12 7 L19 15 L23 12 L30 20" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" /></svg>}</span>
        <CoinLogo symbol={item.symbol} />
        <div><b>{item.symbol.replace(/USDT$/, "")}<small> / USDT PERPETUAL</small></b><span>{item.symbol} · BINANCE USDⓈ-M</span></div>
      </div>
      <div className={`direction-chip ${item.side}`}>{isLong ? "BULLISH · LONG" : "BEARISH · SHORT"}</div>
    </div>
    <div className="opportunity-meta">
      <span><i>TIMEFRAME</i><b>15 MIN</b></span>
      <span><i>EST. HOLD</i><b>45 MIN – 3 HRS</b></span>
      <span><i>LAST AUTO-SCAN</i><b className="mono">{scanAgeSeconds}s AGO</b></span>
      <span><i>SETUP SCORE</i><b className="mono">{item.strength}/100</b></span>
    </div>
    <div className="opportunity-live">
      <div><i>LIVE MARKET PRICE</i><strong className="mono">{priceFmt(item.currentPrice)}</strong></div>
      <span className="live-price-note">Latest Binance 24h ticker · public market data</span>
    </div>
    <MiniCandlestickChart candles={item.chartCandles} symbol={item.symbol} />
    <div className="opportunity-levels">
      <div className="level-block entry-level"><i>ENTRY ZONES</i><div><span>ZONE 01 <b className="mono">{priceFmt(item.entryPrice)}</b></span><small>Signal reference</small></div><div><span>ZONE 02 <b className="mono">{priceFmt(zoneTwo)}</b></span><small>Deeper pullback · indicative</small></div></div>
      <div className="level-block stop-level"><i>STOP LOSS</i><strong className="mono">{priceFmt(item.stopPrice)}</strong><small>2.5 × ATR(14)</small></div>
    </div>
    <div className={`trade-route ${item.side}`} aria-label="Trade plan from protected entry to take profit">
      <div className="trade-route-track">
        <span className="route-node route-shield"><ShieldCheck size={16} strokeWidth={2.2} /><i>PROTECTED</i></span>
        <span className="route-line"><span /></span>
        <span className="route-node route-target"><Flag size={16} fill="currentColor" /><i>TP DESTINATION</i></span>
      </div>
      <div className="trade-route-labels">
        <span><b>ENTRY</b><small>{priceFmt(item.entryPrice)}</small></span>
        <span className="route-mid-label"><b>RISK CONTROL</b><small>2.5× ATR STOP</small></span>
        <span><b>TP3 · 3R</b><small>{priceFmt(target(3))}</small></span>
      </div>
    </div>
    <div className="opportunity-risk">
      <span><i>LEVERAGE REFERENCE</i><b>1×</b></span>
      <span><i>RISK BUDGET</i><b>1% EQUITY</b></span>
      <span><i>PLANNED R:R</i><b>1 : 3</b></span>
      <span><i>24H QUOTE VOL.</i><b className="mono">{money(item.quoteVolume24h)}</b></span>
    </div>
    <div className="take-profit-block"><i>TAKE-PROFIT TARGETS <small> · MAX 3</small></i><div className="take-profit-grid">
      {[1,2,3].map((multiple) => <div key={multiple}><span>TP{multiple} · {multiple}R</span><b className="mono">{priceFmt(target(multiple))}</b></div>)}
    </div></div>
    <div className="opportunity-card-foot"><span>{item.explanation}</span><span className="mono">SIGNAL AGE {compactDuration(item.signalAgeMinutes)}</span></div>
    <div className="opportunity-card-actions"><span className="opportunity-open-hint">OPEN FULL ANALYSIS <ArrowRight size={13} /></span><button type="button" className="btn-primary small" data-testid={`button-open-paper-${item.symbol}`} onClick={event => { event.stopPropagation(); onSelect(item); }}><Wallet size={13} /> Review &amp; open paper trade</button></div>
  </article>;
}

function OpportunityDetailModal({ item, scannedAt, onClose, onOpenPaper }: { item: OpportunityScanItem; scannedAt: string; onClose: () => void; onOpenPaper: (item: OpportunityScanItem) => void }) {
  const [candles, setCandles] = useState<OpportunityScanItem["chartCandles"]>(item.chartCandles);
  const [loadingCandles, setLoadingCandles] = useState(true);
  const [candleError, setCandleError] = useState("");
  const [candleReloadKey, setCandleReloadKey] = useState(0);
  const isLong = item.side === "long";
  const riskDistance = Math.abs(item.entryPrice - item.stopPrice);
  const target = (multiple: number) => item.entryPrice + (isLong ? 1 : -1) * riskDistance * multiple;
  const zoneTwo = item.secondEntryPrice ?? (item.entryPrice + (isLong ? -1 : 1) * riskDistance * 0.2);
  const scanAgeSeconds = Math.max(0, Math.floor((Date.now() - Date.parse(scannedAt)) / 1000));

  useEffect(() => {
    let active = true;
    setLoadingCandles(true);
    setCandles(item.chartCandles);
    setCandleError("");
    fetchOpportunityCandles(item.symbol)
      .then(nextCandles => { if (active) { setCandles(nextCandles); setCandleError(""); } })
      .catch(error => { if (active) setCandleError(error instanceof Error ? error.message : "Unable to load Binance candle history."); })
      .finally(() => { if (active) setLoadingCandles(false); });
    return () => { active = false; };
  }, [item.symbol, candleReloadKey]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => { if (event.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  return createPortal(<div className="opportunity-modal-backdrop" role="presentation" onMouseDown={event => { if (event.target === event.currentTarget) onClose(); }}>
    <section className="opportunity-detail-modal panel" style={{ display: "block", position: "relative", visibility: "visible", opacity: 1, color: "#e8ebf0" }} role="dialog" aria-modal="true" aria-labelledby="opportunity-detail-title" onMouseDown={event => event.stopPropagation()}>
      <header className="opportunity-detail-head">
        <div className="opportunity-identity">
          <span className={`direction-arrow ${item.side}`} aria-label={isLong ? "Uptrend" : "Downtrend"}>{isLong ? <svg viewBox="0 0 32 24" width="30" height="24" fill="none" aria-hidden="true"><path d="M2 20 L8 12 L12 15 L19 7 L23 10 L30 2" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" /></svg> : <svg viewBox="0 0 32 24" width="30" height="24" fill="none" aria-hidden="true"><path d="M2 2 L8 10 L12 7 L19 15 L23 12 L30 20" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" /></svg>}</span>
          <CoinLogo symbol={item.symbol} />
          <div><h2 id="opportunity-detail-title">{item.symbol.replace(/USDT$/, "")} <small>/ USDT PERPETUAL</small></h2><span>BINANCE USDⓈ-M · 15-MINUTE CLOSED CANDLES</span></div>
        </div>
        <div className="opportunity-detail-actions"><span className={`direction-chip ${item.side}`}>{isLong ? "BULLISH · LONG" : "BEARISH · SHORT"}</span><button className="opportunity-close-btn premium-close-control" onClick={onClose} aria-label="Close opportunity details" title="Close"><X size={19} /></button></div>
      </header>
      <div className="opportunity-detail-summary">
        <div><i>LIVE MARKET PRICE</i><strong className="mono">{priceFmt(item.currentPrice)}</strong></div>
        <div><i>SETUP SCORE</i><strong className="mono">{item.strength}/100</strong><small>Rule-based score, not win probability</small></div>
        <div><i>ESTIMATED HOLD</i><strong>45M – 3H</strong></div>
        <div><i>LAST SCAN</i><strong className="mono">{scanAgeSeconds}s AGO</strong></div>
      </div>
      <div className="opportunity-detail-chart-wrap">
        <div className="opportunity-detail-section-title"><div><span className="card-kicker">PRICE ACTION</span><h3>Recent candlestick history</h3></div><span className="detail-source">BINANCE PUBLIC KLINES · 15M</span></div>
        {loadingCandles && (!candles || candles.length < 2) ? <div className="opportunity-chart-status"><RefreshCw size={15} /> Loading closed Binance candles…</div> : null}
        {candleError && (!candles || candles.length < 2) ? <div className="opportunity-chart-status error"><AlertTriangle size={15} /><span>{candleError}</span><button className="btn-secondary" onClick={() => { setCandleError(""); setLoadingCandles(true); setCandleReloadKey(value => value + 1); }}>Retry candle request</button></div> : null}
        <MiniCandlestickChart candles={candles && candles.length >= 2 ? candles : item.chartCandles} symbol={item.symbol} large />
        <small className="detail-chart-caption">Each candle represents 15 minutes. Only completed candles are displayed; the currently forming candle is excluded.</small>
      </div>
      <div className="opportunity-detail-level-grid">
        <div className="detail-level-card entry-level"><i>ENTRY ZONES</i><div><span>ZONE 01 · SIGNAL REFERENCE</span><b className="mono">{priceFmt(item.entryPrice)}</b></div><div><span>ZONE 02 · INDICATIVE PULLBACK</span><b className="mono">{priceFmt(zoneTwo)}</b></div></div>
        <div className="detail-level-card stop-level"><i>STOP LOSS · 2.5 × ATR(14)</i><b className="mono">{priceFmt(item.stopPrice)}</b><small>Planned invalidation level; execution price is not guaranteed.</small></div>
      </div>
      <div className="opportunity-detail-section-title targets-title"><div><span className="card-kicker">TRADE PLAN</span><h3>Take-profit ladder · planned 1:3 R:R</h3></div></div>
      <div className="opportunity-detail-targets">{[1,2,3].map(multiple => <div key={multiple}><span>TP{multiple} · {multiple}R</span><b className="mono">{priceFmt(target(multiple))}</b></div>)}</div>
      <div className="opportunity-detail-risk"><div><i>REFERENCE LEVERAGE</i><b>1×</b></div><div><i>REFERENCE RISK</i><b>1% EQUITY</b></div><div><i>24H QUOTE VOLUME</i><b className="mono">{money(item.quoteVolume24h)}</b></div><div><i>SIGNAL AGE</i><b>{compactDuration(item.signalAgeMinutes)}</b></div></div>
      <div className="opportunity-detail-reasons"><span className="card-kicker">WHY THIS SETUP QUALIFIED</span><p>{item.explanation}</p></div>
      <footer className="opportunity-detail-foot"><Shield size={14} /><span>Paper simulation only. Binance price is refreshed before confirming the simulated entry.</span><button className="btn-primary" onClick={() => onOpenPaper(item)} data-testid="button-open-opportunity-paper"><Wallet size={15} /> Open manual paper trade <ArrowRight size={14} /></button></footer>
    </section>
  </div>, document.body);
}

function IndependentOpportunities() {
  const [, navigate] = useLocation();
  const dashboard = useGetFuturesDashboard();
  const backtests = useListBacktests();
  const [scan, setScan] = useState<OpportunityScanResponse | null>(null);
  const [scanError, setScanError] = useState("");
  const [scanLoading, setScanLoading] = useState(false);
  const [sideFilter, setSideFilter] = useState<"all" | "long" | "short">("all");
  const [clock, setClock] = useState(Date.now());
  const [selectedOpportunity, setSelectedOpportunity] = useState<OpportunityScanItem | null>(null);

  const loadScan = async () => {
    setScanLoading(true);
    try {
      const basePath = import.meta.env.BASE_URL.replace(/\/$/, "");
      const response = await fetch(`${basePath}/api/futures/opportunities`, { headers: { accept: "application/json" } });
      const payload = await response.json() as OpportunityScanResponse & { error?: string };
      if (!response.ok) throw new Error(payload.error || `Scanner request failed (${response.status}).`);
      setScan(payload);
      setScanError("");
    } catch (error) {
      setScanError(error instanceof Error ? error.message : "Market scan failed.");
    } finally {
      setScanLoading(false);
    }
  };

  useEffect(() => {
    void loadScan();
    const interval = window.setInterval(() => void loadScan(), 60_000);
    const ticker = window.setInterval(() => setClock(Date.now()), 1_000);
    return () => { window.clearInterval(interval); window.clearInterval(ticker); };
  }, []);

  const opportunities = (scan?.opportunities ?? []).filter(item => sideFilter === "all" || item.side === sideFilter);
  const isInitialLoading = scan === null && scanLoading;

  return <div className="page-content">
    <PageTitle eyebrow="04 / INDEPENDENT MARKET RESEARCH" title="Independent opportunities" description="Review qualified LONG and SHORT setups, then confirm a CMB-calculated paper trade directly from the opportunity." action={<button className="btn-secondary" onClick={() => { dashboard.refetch(); void loadScan(); }} disabled={scanLoading} data-testid="button-refresh-opportunities"><RefreshCw size={14} /> {scanLoading ? "Scanning…" : "Refresh scan"}</button>} />
    {isInitialLoading ? <LoadingPanel label="Scanning eligible Binance USDT-M markets…" /> : null}
    {scanError && <QueryError retry={() => void loadScan()} label={scanError} />}
    {scan && <>
      <section className="panel section-panel">
        <SectionHeader title="Market coverage and CMB exclusions" detail={`Last scan ${dt(scan.scannedAt)} · ${Math.max(0, Math.floor((clock - Date.parse(scan.scannedAt)) / 1000))}s ago`} />
        <div className="metric-grid three">
          <Metric icon={BarChart3} label="Markets analyzed" value={String(scan.marketsAnalyzed)} note={`${scan.marketsSucceeded} succeeded · ${Math.max(0, scan.marketUniverse - scan.skippedNoVolumeCount - scan.marketsAnalyzed)} pending of ${scan.marketUniverse} eligible`} />
          <Metric icon={Wallet} label="Currently trading" value={String(scan.activity.trading.length)} note="Open CMB paper positions · excluded" />
          <Metric icon={Clock3} label="Awaiting CMB entry" value={String(scan.activity.awaitingEntry.length)} note="Active CMB AI signals · excluded" />
        </div>
        {!scan.scanComplete && <p className="mutation-error">Partial market coverage: {scan.marketDataFailures} candle requests failed. Failed markets are unknown, not negative signals.</p>}
        {scan.skippedNoVolumeCount > 0 && <p className="compact-empty">{scan.skippedNoVolumeCount} eligible markets had no positive 24-hour quote volume and were skipped.</p>}
        {scan.activity.trading.length > 0 && <p className="compact-empty">Trading: {scan.activity.trading.join(", ")}</p>}
        {scan.activity.awaitingEntry.length > 0 && <p className="compact-empty">CMB AI is privately monitoring {scan.activity.awaitingEntry.length} highest-confidence, order-book-confirmed setup(s). Their symbols are intentionally withheld from the manual opportunity board.</p>}
      </section>
      <section className="opportunities-section">
        <div className="opportunities-heading"><div><div className="card-kicker">LIVE SETUP BOARD</div><h2>Potential manual opportunities</h2><p>{scan.opportunities.length} qualifying setups · refresh every 60 seconds</p></div>
          <div className="tab-row"><button className={sideFilter === "all" ? "active" : ""} onClick={() => setSideFilter("all")}>ALL</button><button className={sideFilter === "long" ? "active" : ""} onClick={() => setSideFilter("long")}>BULLISH</button><button className={sideFilter === "short" ? "active" : ""} onClick={() => setSideFilter("short")}>BEARISH</button></div>
        </div>
        {opportunities.length ? <div className="opportunity-card-grid">{opportunities.map(item => <OpportunityCard key={item.symbol} item={item} scannedAt={scan.scannedAt} onSelect={setSelectedOpportunity} />)}</div> : <div className="panel section-panel"><EmptyState title={scanLoading ? "Refreshing market scan…" : "No qualifying opportunities right now"} note="A coin appears only when its closed-candle trend, momentum, volatility and confirmation score meet the scanner rules." icon={Sparkles} /></div>}
        <div className="form-bottom"><span>{scan.strategy}. Failed market requests are excluded from the evaluated set.</span><span className="mono">{scan.scanCoverage}</span></div>
      </section>
    </>}
    {selectedOpportunity && scan && <OpportunityDetailModal item={selectedOpportunity} scannedAt={scan.scannedAt} onClose={() => setSelectedOpportunity(null)} onOpenPaper={item => { const params = new URLSearchParams({ symbol: item.symbol, side: item.side, stop: String(item.stopPrice), source: "manual_ai", referenceEntry: String(item.entryPrice), targetRR: String(item.riskReward), risk: "1" }); setSelectedOpportunity(null); navigate('/paper?' + params.toString()); }} />}
  </div>;
}



type OrderBookSnapshot = {
  symbol: string; bestBid: number; bestAsk: number; midPrice: number;
  weightedMidPrice: number; weightedMidOffsetBps: number; spreadBps: number;
  topBidNotional: number; topAskNotional: number; bidNotional: number;
  askNotional: number; totalDepthNotional: number; imbalance: number;
  depthImbalance5: number; depthImbalance10: number; depthImbalance20: number;
  pressure: "bullish" | "bearish" | "balanced"; bidDepth: number; askDepth: number;
  bidLevels: Array<{price:number;quantity:number;notional:number}>;
  askLevels: Array<{price:number;quantity:number;notional:number}>; observedAt: string;
};
function normalizeOrderBookSnapshot(raw: unknown): OrderBookSnapshot | null {
  if (!raw || typeof raw !== "object") return null;
  const item = raw as Record<string, unknown>;
  if (typeof item.symbol !== "string") return null;
  const levels = (value: unknown) => Array.isArray(value) ? value.flatMap(level => {
    const row = level as Record<string, unknown>;
    const price = Number(Array.isArray(level) ? level[0] : row?.price);
    const quantity = Number(Array.isArray(level) ? level[1] : row?.quantity);
    if (!Number.isFinite(price) || price <= 0 || !Number.isFinite(quantity) || quantity <= 0) return [];
    return [{ price, quantity, notional: price * quantity }];
  }) : [];
  const bidLevels = levels(item.bidLevels ?? item.bids);
  const askLevels = levels(item.askLevels ?? item.asks);
  const sum = (rows: typeof bidLevels) => rows.reduce((total, level) => total + level.notional, 0);
  const bidNotional = Number.isFinite(Number(item.bidNotional)) ? Number(item.bidNotional) : bidLevels.length ? sum(bidLevels) : Number.NaN;
  const askNotional = Number.isFinite(Number(item.askNotional)) ? Number(item.askNotional) : askLevels.length ? sum(askLevels) : Number.NaN;
  const bestBid = Number.isFinite(Number(item.bestBid)) ? Number(item.bestBid) : bidLevels[0]?.price ?? Number.NaN;
  const bestAsk = Number.isFinite(Number(item.bestAsk)) ? Number(item.bestAsk) : askLevels[0]?.price ?? Number.NaN;
  const midPrice = Number.isFinite(Number(item.midPrice)) ? Number(item.midPrice) :
    Number.isFinite(bestBid) && Number.isFinite(bestAsk) ? (bestBid + bestAsk) / 2 : Number.NaN;
  const bidQty = bidLevels[0]?.quantity ?? Number.NaN;
  const askQty = askLevels[0]?.quantity ?? Number.NaN;
  const weightedMidPrice = Number.isFinite(Number(item.weightedMidPrice)) ? Number(item.weightedMidPrice) :
    Number.isFinite(bestBid) && Number.isFinite(bestAsk) && Number.isFinite(bidQty) && Number.isFinite(askQty) && bidQty + askQty > 0
      ? (bestAsk * bidQty + bestBid * askQty) / (bidQty + askQty) : Number.NaN;
  const imbalance = (bid: number, ask: number) => bid + ask > 0 ? (bid - ask) / (bid + ask) : Number.NaN;
  const depthImbalance5 = Number.isFinite(Number(item.depthImbalance5)) ? Number(item.depthImbalance5) : imbalance(sum(bidLevels.slice(0, 5)), sum(askLevels.slice(0, 5)));
  const depthImbalance10 = Number.isFinite(Number(item.depthImbalance10)) ? Number(item.depthImbalance10) : imbalance(sum(bidLevels.slice(0, 10)), sum(askLevels.slice(0, 10)));
  const depthImbalance20 = Number.isFinite(Number(item.depthImbalance20)) ? Number(item.depthImbalance20) : imbalance(bidNotional, askNotional);
  const spreadBps = Number.isFinite(Number(item.spreadBps)) ? Number(item.spreadBps) :
    Number.isFinite(midPrice) && midPrice > 0 ? (bestAsk - bestBid) / midPrice * 10_000 : Number.NaN;
  const weightedMidOffsetBps = Number.isFinite(Number(item.weightedMidOffsetBps)) ? Number(item.weightedMidOffsetBps) :
    Number.isFinite(midPrice) && midPrice > 0 && Number.isFinite(weightedMidPrice) ? (weightedMidPrice - midPrice) / midPrice * 10_000 : Number.NaN;
  const pressure = item.pressure === "bullish" || item.pressure === "bearish" || item.pressure === "balanced"
    ? item.pressure : depthImbalance10 >= 0.15 ? "bullish" : depthImbalance10 <= -0.15 ? "bearish" : "balanced";
  return {
    symbol: item.symbol, bestBid, bestAsk, midPrice, weightedMidPrice, weightedMidOffsetBps, spreadBps,
    topBidNotional: Number.isFinite(Number(item.topBidNotional)) ? Number(item.topBidNotional) : bestBid * bidQty,
    topAskNotional: Number.isFinite(Number(item.topAskNotional)) ? Number(item.topAskNotional) : bestAsk * askQty,
    bidNotional, askNotional,
    totalDepthNotional: Number.isFinite(Number(item.totalDepthNotional)) ? Number(item.totalDepthNotional) :
      Number.isFinite(bidNotional) && Number.isFinite(askNotional) ? bidNotional + askNotional : Number.NaN,
    imbalance: Number.isFinite(Number(item.imbalance)) ? Number(item.imbalance) : depthImbalance10,
    depthImbalance5, depthImbalance10, depthImbalance20, pressure,
    bidDepth: bidLevels.length, askDepth: askLevels.length, bidLevels, askLevels,
    observedAt: typeof item.observedAt === "string" ? item.observedAt : new Date().toISOString(),
  };
}
function OrderBookPage() {
  const [books, setBooks] = useState<OrderBookSnapshot[]>([]);
  const [unavailable, setUnavailable] = useState<string[]>([]);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [updatedAt, setUpdatedAt] = useState<string | null>(null);
  const [selected, setSelected] = useState("");
  const [selectedDepth, setSelectedDepth] = useState<OrderBookSnapshot | null>(null);
  const [selectedDepthLoading, setSelectedDepthLoading] = useState(false);
  const [selectedDepthError, setSelectedDepthError] = useState("");
  const [selectedDepthRefresh, setSelectedDepthRefresh] = useState(0);
  const load = async () => {
    if (loading) return;
    setLoading(true);
    try {
      const response = await fetch(`${import.meta.env.BASE_URL.replace(/\/$/, "")}/api/futures/order-book`, { headers: { accept: "application/json" }, cache: "no-store" });
      const body = await response.json() as { orderBooks?: unknown; unavailableSymbols?: unknown; error?: string };
      if (!response.ok) throw new Error(body.error || `Order-book request failed (HTTP ${response.status}).`);
      // Older API processes may still return snapshots without the newer level arrays.
      // Normalize every response so an absent field can never crash the page on .map().
      const returnedBooks = Array.isArray(body.orderBooks) ? body.orderBooks as Partial<OrderBookSnapshot>[] : [];
      const normalizedBooks = returnedBooks
        .map(item => normalizeOrderBookSnapshot(item))
        .filter((item): item is OrderBookSnapshot => item !== null);
      const returnedUnavailable = Array.isArray(body.unavailableSymbols)
        ? body.unavailableSymbols.filter((symbol): symbol is string => typeof symbol === "string")
        : [];
      setBooks(normalizedBooks); setUnavailable(returnedUnavailable);
      setSelected(current => normalizedBooks.some(item => item.symbol === current) ? current : normalizedBooks[0]?.symbol ?? "");
      setUpdatedAt(new Date().toISOString()); setError("");
    } catch (e) { setError(e instanceof Error ? e.message : "Order-book intelligence unavailable."); }
    finally { setLoading(false); }
  };
  useEffect(() => { void load(); const timer = window.setInterval(() => void load(), 15_000); return () => window.clearInterval(timer); }, []);
  useEffect(() => {
    setSelectedDepth(null);
    if (!selected) return;
    const controller = new AbortController();
    const fetchSelectedDepth = async () => {
      setSelectedDepthLoading(true);
      setSelectedDepthError("");
      try {
        const base = import.meta.env.BASE_URL.replace(/\/$/, "");
        const response = await fetch(`${base}/api/futures/order-book?symbols=${encodeURIComponent(selected)}`, {
          headers: { accept: "application/json" }, cache: "no-store", signal: controller.signal,
        });
        const payload = await response.json() as { orderBooks?: unknown; unavailableSymbols?: string[]; unavailableReasons?: Array<{ symbol: string; reason: string }>; error?: string };
        if (!response.ok) throw new Error(payload.error || `Depth request failed (HTTP ${response.status}).`);
        const rawSnapshot = Array.isArray(payload.orderBooks)
          ? payload.orderBooks.find((item: unknown) => Boolean(item && typeof item === "object" && (item as Record<string, unknown>).symbol === selected))
          : undefined;
        const snapshot = normalizeOrderBookSnapshot(rawSnapshot);
        if (!snapshot) {
          const reason = payload.unavailableReasons?.find(item => item.symbol === selected)?.reason;
          throw new Error(reason ? `Binance depth request failed for ${selected}: ${reason}` :
            payload.unavailableSymbols?.includes(selected) ? `Binance depth is currently unavailable for ${selected}.` :
            `The API returned no valid bid/ask levels for ${selected}.`);
        }
        if (!snapshot.bidLevels.length || !snapshot.askLevels.length) throw new Error(`Binance returned an incomplete order book for ${selected}: ${snapshot.bidLevels.length} bids and ${snapshot.askLevels.length} asks.`);
        setSelectedDepth(snapshot);
        setBooks(current => current.map(item => item.symbol === selected ? snapshot : item));
      } catch (e) {
        if (!controller.signal.aborted) {
          setSelectedDepth(null);
          setSelectedDepthError(e instanceof Error ? e.message : `Could not load ${selected} depth.`);
        }
      } finally {
        if (!controller.signal.aborted) setSelectedDepthLoading(false);
      }
    };
    void fetchSelectedDepth();
    return () => controller.abort();
  }, [selected, selectedDepthRefresh]);
  const book = selectedDepth ?? books.find(item => item.symbol === selected);
  const pct = (value?: number | null) => Number.isFinite(value) ? `${(value! * 100).toFixed(1)}%` : "—";
  return <div className="page-content">
    <PageTitle eyebrow="06 / MARKET MICROSTRUCTURE" title="Order-book intelligence" description="Live Binance USDⓈ-M depth snapshots across the most liquid eligible markets. Read-only analysis; no orders are placed." action={<button className="btn-secondary" onClick={() => void load()} disabled={loading}><RefreshCw size={14}/>{loading ? "Refreshing…" : "Refresh depth"}</button>} />
    {error && <div className="error-panel"><AlertTriangle size={18}/><div><strong>Order-book feed unavailable</strong><p>{error}</p></div><button className="btn-secondary" onClick={() => void load()}>Retry</button></div>}
    <div className="metric-grid three">
      <Metric icon={Activity} label="Markets with depth" value={String(books.length)} note="Up to 20 liquid markets · 20 levels per side"/>
      <Metric icon={Gauge} label="Wide spreads" value={String(books.filter(item => item.spreadBps > 10).length)} note="Quoted spread above 10 bps"/>
      <Metric icon={Clock3} label="Last snapshot" value={updatedAt ? dt(updatedAt) : "Waiting"} note="Auto-refresh every 15 seconds"/>
    </div>
    <section className="panel section-panel">
      <SectionHeader title="Market depth monitor" detail="Select a market to inspect bid and ask pressure"/>
      {books.length ? <div className="table-scroll"><table><thead><tr><th>MARKET</th><th>PRESSURE</th><th>SPREAD</th><th>5 LEVEL</th><th>10 LEVEL</th><th>20 LEVEL</th><th>DEPTH NOTIONAL</th></tr></thead><tbody>
        {books.map(item => <tr key={item.symbol} onClick={() => setSelected(item.symbol)} style={{cursor:"pointer",background:selected===item.symbol?"rgba(210,40,55,.09)":undefined}}>
          <td><button className="text-link" onClick={() => setSelected(item.symbol)}>{item.symbol}</button></td>
          <td className={item.pressure==="bullish"?"positive":item.pressure==="bearish"?"negative":""}>{item.pressure.toUpperCase()}</td>
          <td className="mono">{num(item.spreadBps,2)} bps</td><td className="mono">{pct(item.depthImbalance5)}</td><td className="mono">{pct(item.depthImbalance10)}</td><td className="mono">{pct(item.depthImbalance20)}</td><td className="mono">{money(item.totalDepthNotional)}</td>
        </tr>)}
      </tbody></table></div> : !error ? <LoadingPanel label="Fetching Binance order-book snapshots"/> : null}
    </section>
    {selectedDepthLoading && <div className="inline-loading">Loading live Binance depth for {selected}…</div>}
    {selectedDepthError && <div className="error-panel"><AlertTriangle size={18}/><div><strong>Selected market depth unavailable</strong><p>{selectedDepthError}</p></div><button className="btn-secondary" onClick={() => setSelectedDepthRefresh(value => value + 1)}>Retry</button></div>}
    {book && <section className="panel section-panel">
      <SectionHeader title={book.symbol} detail={`Observed ${dt(book.observedAt)} · weighted midpoint offset ${num(book.weightedMidOffsetBps,2)} bps`}/>
      <div className="metric-grid three">
        <Metric label="Best bid" value={num(book.bestBid,6)} note={`Top bid notional ${money(book.topBidNotional)}`}/>
        <Metric label="Best ask" value={num(book.bestAsk,6)} note={`Top ask notional ${money(book.topAskNotional)}`}/>
        <Metric label="Quoted midpoint" value={num(book.midPrice,6)} note={`Weighted midpoint ${num(book.weightedMidPrice,6)}`}/>
      </div>
      <div className="content-grid">
        <div className="panel section-panel"><SectionHeader title="Bids" detail="20 price levels · highest first"/><div className="table-scroll"><table><thead><tr><th>PRICE</th><th>QUANTITY</th><th>NOTIONAL</th></tr></thead><tbody>{(Array.isArray(book.bidLevels) ? book.bidLevels : []).map((level,i)=><tr key={i}><td className="mono positive">{num(level.price,6)}</td><td className="mono">{num(level.quantity,5)}</td><td className="mono">{money(level.notional)}</td></tr>)}{!book.bidLevels?.length && <tr><td colSpan={3}>Bid depth levels unavailable in this snapshot.</td></tr>}</tbody></table></div></div>
        <div className="panel section-panel"><SectionHeader title="Asks" detail="20 price levels · lowest first"/><div className="table-scroll"><table><thead><tr><th>PRICE</th><th>QUANTITY</th><th>NOTIONAL</th></tr></thead><tbody>{(Array.isArray(book.askLevels) ? book.askLevels : []).map((level,i)=><tr key={i}><td className="mono negative">{num(level.price,6)}</td><td className="mono">{num(level.quantity,5)}</td><td className="mono">{money(level.notional)}</td></tr>)}{!book.askLevels?.length && <tr><td colSpan={3}>Ask depth levels unavailable in this snapshot.</td></tr>}</tbody></table></div></div>
      </div>
      <p className="compact-empty">Depth imbalance is calculated from notional values. Positive values indicate relatively greater bid depth; negative values indicate relatively greater ask depth. These snapshots do not identify spoofing.</p>
    </section>}
    {unavailable.length>0 && <p className="compact-empty">Unavailable markets in this snapshot: {unavailable.join(", ")}</p>}
    <p className="compact-empty">Source: Binance USDⓈ-M public depth endpoint · execution disabled · {books.length} markets analyzed.</p>
  </div>;
}

function CommandCentre() {
  const dashboard = useGetFuturesDashboard();
  const backtests = useListBacktests();
  const [scan, setScan] = useState<OpportunityScanResponse | null>(null);
  const [scanError, setScanError] = useState("");
  const [loading, setLoading] = useState(false);
  const loadingRef = useRef(false);
  const [clock, setClock] = useState(Date.now());
  const [events, setEvents] = useState<Array<{ id: string; time: string; title: string; detail: string; tone: "good" | "warn" | "neutral" }>>([]);
  const [services, setServices] = useState<{
    marketFeed?: { connected?: boolean; symbolCount?: number; lastMessageAt?: string | null };
    blackSwan?: { mode?: string; allowNewEntries?: boolean; reason?: string };
    orderBook?: { analyzedSymbolCount?: number; unavailableSymbols?: string[]; orderBooks?: Array<{ symbol: string; pressure: string; spreadBps: number; imbalance: number }> };
    strategies?: { total?: number; byFamily?: Record<string, number> };
    errors: string[];
  }>({ errors: [] });
  const load = async () => {
    if (loadingRef.current) return;
    loadingRef.current = true;
    setLoading(true);
    const basePath = import.meta.env.BASE_URL.replace(/\/$/, "");
    const getJson = async <T,>(path: string): Promise<T> => {
      const response = await fetch(`${basePath}${path}`, { headers: { accept: "application/json" }, cache: "no-store" });
      const body = await response.json() as T & { error?: string };
      if (!response.ok) throw new Error(body.error || `${path} failed (HTTP ${response.status}).`);
      return body;
    };
    try {
      const payload = await getJson<OpportunityScanResponse>("/api/futures/opportunities");
      setScan(payload); setScanError("");
      const time = new Date().toISOString();
      setEvents(current => [{ id: `${payload.scannedAt}-${payload.marketsSucceeded}`, time, title: payload.scanComplete ? "Market scan completed" : "Market scan partially completed", detail: `${payload.marketsSucceeded}/${payload.marketsAnalyzed} markets successfully evaluated overall · ${Math.max(0, payload.marketUniverse - payload.skippedNoVolumeCount - payload.marketsAnalyzed)} pending · ${payload.marketUniverse} eligible · ${payload.opportunities.length} qualifying setups`, tone: payload.scanComplete ? "good" as const : "warn" as const }, ...current].slice(0, 12));

      const serviceErrors: string[] = [];
      const nextServices: typeof services = { errors: [] };
      const [feedResult, swanResult, bookResult, strategyResult] = await Promise.allSettled([
        getJson<typeof services.marketFeed>("/api/futures/market-data"),
        getJson<typeof services.blackSwan>("/api/futures/black-swan"),
        payload.opportunities.length
          ? getJson<NonNullable<typeof services.orderBook>>(`/api/futures/order-book?symbols=${payload.opportunities.slice(0, 5).map(item => item.symbol).join(",")}`)
          : Promise.resolve(undefined),
        getJson<typeof services.strategies>("/api/futures/strategy-catalog"),
      ]);
      if (feedResult.status === "fulfilled") nextServices.marketFeed = feedResult.value; else serviceErrors.push(`Market feed: ${String(feedResult.reason)}`);
      if (swanResult.status === "fulfilled") nextServices.blackSwan = swanResult.value; else serviceErrors.push(`Black Swan: ${String(swanResult.reason)}`);
      if (bookResult.status === "fulfilled") nextServices.orderBook = bookResult.value; else serviceErrors.push(`Order book: ${String(bookResult.reason)}`);
      if (strategyResult.status === "fulfilled") nextServices.strategies = strategyResult.value; else serviceErrors.push(`Strategy catalogue: ${String(strategyResult.reason)}`);
      nextServices.errors = serviceErrors;
      setServices(nextServices);
      const liveAlerts: string[] = [];
      if (nextServices.marketFeed && !nextServices.marketFeed.connected) liveAlerts.push("Binance live market stream is disconnected");
      if (nextServices.blackSwan && nextServices.blackSwan.mode !== "NORMAL") liveAlerts.push(`Black Swan protocol ${nextServices.blackSwan.mode}: ${nextServices.blackSwan.reason ?? "risk gate active"}`);
      for (const book of nextServices.orderBook?.orderBooks ?? []) {
        if (book.spreadBps > 10) liveAlerts.push(`${book.symbol} quoted spread is elevated at ${num(book.spreadBps, 1)} bps`);
      }
      if (serviceErrors.length) liveAlerts.push(...serviceErrors);
      if (liveAlerts.length) {
        const alertTime = new Date().toISOString();
        setEvents(current => [...liveAlerts.map((detail, index) => ({ id: `alert-${Math.floor(Date.now() / 90_000)}-${index}`, time: alertTime, title: "Operational alert", detail, tone: "warn" as const })), ...current].slice(0, 12));
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : "Market scan unavailable.";
      setScanError(message);
      setEvents(current => [{ id: `error-${Date.now()}`, time: new Date().toISOString(), title: "Market scan unavailable", detail: message, tone: "warn" as const }, ...current].slice(0, 12));
    } finally { loadingRef.current = false; setLoading(false); }
  };
  useEffect(() => {
    void load();
    const scanTimer = window.setInterval(() => void load(), 90_000);
    const clockTimer = window.setInterval(() => setClock(Date.now()), 1_000);
    return () => { window.clearInterval(scanTimer); window.clearInterval(clockTimer); };
  }, []);
  useEffect(() => {
    const basePath = import.meta.env.BASE_URL.replace(/\/$/, "");
    const stream = new EventSource(`${basePath}/api/futures/market-events`);
    const updateSnapshot = (event: Event) => {
      try {
        const snapshot = JSON.parse((event as MessageEvent<string>).data) as { connected?: boolean; symbolCount?: number; lastMessageAt?: string | null };
        setServices(current => ({ ...current, marketFeed: snapshot }));
      } catch { /* Ignore malformed feed status events. */ }
    };
    const updateQuote = () => {
      setServices(current => ({ ...current, marketFeed: { ...current.marketFeed, connected: true, lastMessageAt: new Date().toISOString() } }));
    };
    stream.addEventListener("snapshot", updateSnapshot);
    stream.addEventListener("status", updateSnapshot);
    stream.addEventListener("quote", updateQuote);
    stream.onerror = () => setServices(current => ({ ...current, marketFeed: { ...current.marketFeed, connected: false } }));
    return () => {
      stream.removeEventListener("snapshot", updateSnapshot);
      stream.removeEventListener("status", updateSnapshot);
      stream.removeEventListener("quote", updateQuote);
      stream.close();
    };
  }, []);
  const account = dashboard.data?.paperAccount;
  const risk = dashboard.data?.risk;
  const lastScanAge = scan ? Math.max(0, Math.floor((clock - Date.parse(scan.scannedAt)) / 1000)) : null;
  const modules = [
    { name: "Market intelligence", state: scan ? "Connected" : "Unavailable", detail: "Binance USDⓈ-M · rotating 60-market liquid batches", tone: scan ? "good" : "warn" },
    { name: "AI signal evaluation", state: scan ? "Evaluating" : "Waiting", detail: "Closed-candle setup ranking; not a probability", tone: scan ? "good" : "wait" },
    { name: "Order-book intelligence", state: services.orderBook?.analyzedSymbolCount ? "Connected" : "Unavailable", detail: "Live bid/ask imbalance and quoted spread snapshots", tone: services.orderBook?.analyzedSymbolCount ? "good" : "wait", href: "/order-book" },
    { name: "Economic event radar", state: "Provider required", detail: "No trusted macro calendar configured", tone: "wait" },
    { name: "Strategy laboratory", state: services.strategies ? "Catalogue loaded" : "Unavailable", detail: "Research definitions; execution disabled", tone: services.strategies ? "good" : "wait" },
    { name: "Live execution gateway", state: "LOCKED", detail: "No live order routing or exchange credentials", tone: "warn" },
  ];
  return <div className="page-content command-centre">
    <PageTitle eyebrow="05 / OPERATIONS & INTELLIGENCE" title="Command centre" description="A consolidated view of market coverage, account guardrails, scanner activity and upcoming integrations." action={<button className="btn-secondary" onClick={() => { dashboard.refetch(); void load(); }} disabled={loading}><RefreshCw size={14}/>{loading ? "Updating…" : "Refresh systems"}</button>} />
    <section className="command-hero panel">
      <div><span className="card-kicker"><Activity size={14}/> CMB OPERATIONS MONITOR</span><h2>Market awareness. Risk first. Execution gated.</h2><p>Market scanning is read-only. Signal scores are research rankings, not measured win probabilities.</p></div>
      <div className="command-hero-status"><span className={scan?.scanComplete ? "state-good" : scan ? "state-warn" : "state-wait"}><i/>{scan?.scanComplete ? "SCAN HEALTHY" : scan ? "PARTIAL COVERAGE" : "SCANNER CONNECTING"}</span><b>{lastScanAge == null ? "—" : `${lastScanAge}s`}</b><small>since last scan</small></div>
    </section>
    <div className="metric-grid three command-metrics">
      <Metric icon={BarChart3} label="Markets evaluated" value={scan ? String(scan.marketsSucceeded) : "—"} note={scan ? `Of ${scan.marketUniverse} eligible markets` : "Waiting for scanner"} />
      <Metric icon={Sparkles} label="Independent setups" value={scan ? String(scan.opportunities.length) : "—"} note="Potential manual research candidates" />
      <Metric icon={ShieldCheck} label="Execution gateway" value="LOCKED" note="Live orders disabled" />
    </div>
    <section className="panel section-panel command-performance">
      <SectionHeader title="Research performance" detail="Persisted backtest results · each point is a saved run" action={<Link href="/backtests" className="text-link">Open backtest lab <ArrowRight size={14}/></Link>} />
      {backtests.isLoading ? <LoadingPanel label="Loading saved backtest results"/> : backtests.isError ? <QueryError retry={() => backtests.refetch()}/> : Array.isArray(backtests.data) && backtests.data.length ? <>
        <div className="command-performance-stats"><div><small>SAVED RUNS</small><b>{backtests.data.length}</b></div><div><small>COMBINED NET P&amp;L*</small><b className={backtests.data.reduce((sum, run) => sum + run.netPnl, 0) >= 0 ? "positive" : "negative"}>{money(backtests.data.reduce((sum, run) => sum + run.netPnl, 0))}</b></div><div><small>AVERAGE WIN RATE</small><b>{num(backtests.data.reduce((sum, run) => sum + run.winRate, 0) / backtests.data.length, 1)}%</b></div></div>
        <div className="command-performance-chart"><ResponsiveContainer width="100%" height="100%"><AreaChart data={[...backtests.data].reverse().map((run, index) => ({ run: `RUN ${index + 1}`, netPnl: run.netPnl }))} margin={{ top: 12, right: 12, left: 2, bottom: 0 }}><defs><linearGradient id="cmbResearchFill" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor="#bd5961" stopOpacity={0.35}/><stop offset="95%" stopColor="#bd5961" stopOpacity={0.015}/></linearGradient></defs><CartesianGrid stroke="rgba(180,190,205,.10)" vertical={false}/><XAxis dataKey="run" tick={{ fill:"#84909e",fontSize:9 }} axisLine={false} tickLine={false}/><YAxis tick={{ fill:"#84909e",fontSize:9 }} axisLine={false} tickLine={false} tickFormatter={value => `${Number(value).toFixed(0)}`}/><ChartTooltip contentStyle={{ background:"#151920",border:"1px solid #343b46",borderRadius:5,color:"#e8ebf0" }} formatter={(value) => [money(Number(value)), "Net P&L"]}/><Area type="monotone" dataKey="netPnl" stroke="#c66a72" strokeWidth={2} fill="url(#cmbResearchFill)" activeDot={{ r:4,fill:"#e18b91" }}/></AreaChart></ResponsiveContainer></div>
        <p className="command-chart-foot">*Combined net P&amp;L is a simple sum of saved run results; overlapping periods may make runs non-independent. It is not an account equity curve or a live return.</p>
      </> : <EmptyState title="No persisted backtest runs yet" note="Complete a six-month historical study to populate research performance. No synthetic performance series is shown." icon={LineChart} action={<Link href="/backtests" className="btn-secondary">Open backtest lab</Link>}/>}
    </section>
    <div className="command-grid">
      <section className="panel section-panel">
        <SectionHeader title="Market radar" detail={scan ? `Scan at ${dt(scan.scannedAt)} · refresh 60s` : "Waiting for first market scan"} action={<Link href="/opportunities" className="text-link">Full scanner <ArrowRight size={14}/></Link>} />
        {scanError && <p className="mutation-error">{scanError}</p>}
        {scan?.opportunities.length ? <div className="radar-list">{scan.opportunities.slice(0,8).map(item => <div className="radar-row" key={item.symbol}><CoinLogo symbol={item.symbol} size={31}/><div className="radar-market"><b>{item.symbol.replace(/USDT$/,"")} <small>/ USDT</small></b><span>{item.explanation}</span></div><span className={`radar-side ${item.side}`}>{item.side.toUpperCase()}</span><b className="radar-score mono">{item.strength}/100</b></div>)}</div> : <EmptyState title={loading ? "Scanning eligible markets…" : "No qualifying setups"} note="The radar only lists candidates returned by the Binance public market scanner. Failed markets are not treated as negative signals." icon={Target}/>}
        {scan && <div className="form-bottom"><span>{scan.marketDataFailures} market-data failures · {scan.skippedNoVolumeCount} zero-volume markets skipped</span><span className="mono">{scan.scanCoverage}</span></div>}
      </section>
      <section className="panel section-panel">
        <SectionHeader title="Account & risk watch" detail="Persisted paper account state"/>
        {dashboard.isLoading ? <LoadingPanel/> : dashboard.isError || !dashboard.data ? <QueryError retry={() => dashboard.refetch()}/> : <>
          <div className="command-account"><span>PAPER EQUITY</span><b className="mono">{account?.equity == null ? "Not marked" : money(account.equity)}</b><small>Balance {money(account?.balance)} · {account?.openPositionCount ?? 0} open positions</small></div>
          <div className={`command-risk ${risk?.status === "within_limits" ? "good" : "warn"}`}><Shield size={15}/><span>RISK STATUS</span><b>{risk ? statusLabel(risk.status) : "Unavailable"}</b></div>
          <div className="command-risk-pairs"><div><small>DAILY LOSS</small><b className="mono">{money(risk?.realizedLossToday)} / {money(risk?.dailyLossCap)}</b></div><div><small>TRADES USED</small><b className="mono">{risk?.tradesToday ?? "—"} / {risk?.maxTradesPerDay ?? "—"}</b></div></div>
          <Link href="/paper" className="text-link">Open paper account <ArrowRight size={14}/></Link>
        </>}
      </section>
    </div>
    <section className="panel section-panel">
      <SectionHeader title="Subsystem registry" detail="Connected, research-only and pending integrations"/>
      <div className="module-grid">{modules.map(module => <article className={`module-card module-${module.tone}`} key={module.name}><div><span className="module-led"/><b>{module.name}</b></div><strong>{module.state}</strong><p>{module.detail}</p></article>)}</div>
    </section>
    <section className="panel section-panel command-integrations">
      <SectionHeader title="Live service connections" detail="Direct API health checks · refreshed with each scan"/>
      <div className="module-grid">
        <article className="module-card"><div><span className={`module-led ${services.marketFeed?.connected ? "live" : ""}`}/><b>Binance WebSocket</b></div><strong>{services.marketFeed?.connected ? "Connected" : "Disconnected"}</strong><p>{services.marketFeed ? `${services.marketFeed.symbolCount ?? 0} symbols · last message ${services.marketFeed.lastMessageAt ? dt(services.marketFeed.lastMessageAt) : "not received"}` : "Waiting for feed status"}</p></article>
        <article className="module-card"><div><span className="module-led"/><b>Black Swan protocol</b></div><strong>{services.blackSwan?.mode ?? "Status unavailable"}</strong><p>{services.blackSwan ? `${services.blackSwan.allowNewEntries ? "New entries permitted by protocol" : "New entries blocked"} · ${services.blackSwan.reason ?? "No reason supplied"}` : "Waiting for risk protocol status"}</p></article>
        <article className="module-card"><div><span className="module-led"/><b>Order-book snapshots</b></div><strong>{services.orderBook?.analyzedSymbolCount ?? 0} symbols analysed</strong><p>{services.orderBook?.orderBooks?.slice(0,3).map(book => `${book.symbol}: ${book.pressure}, ${num(book.spreadBps,1)} bps spread`).join(" · ") || "No opportunity candidates available for depth checks"}</p></article>
        <article className="module-card"><div><span className="module-led"/><b>Strategy catalogue</b></div><strong>{services.strategies?.total ?? "—"} strategies</strong><p>{services.strategies ? `${Object.keys(services.strategies.byFamily ?? {}).length} strategy families loaded · research only` : "Waiting for catalogue endpoint"}</p></article>
      </div>
      {services.errors.length > 0 && <p className="mutation-error">{services.errors.join(" | ")}</p>}
    </section>
    <section className="panel section-panel">
      <SectionHeader title="Engine activity timeline" detail="Events recorded by this command-centre session"/>
      {events.length ? <div className="activity-timeline">{events.map(event => <div className={`activity-event event-${event.tone}`} key={event.id}><span className="activity-event-dot"/><div><b>{event.title}</b><p>{event.detail}</p><small>{dt(event.time)}</small></div></div>)}</div> : <EmptyState title="Waiting for first engine event" note="The timeline records scanner runs, integration failures and live operational alerts. It does not invent AI decisions." icon={Clock3}/>}
    </section>
    <section className="panel section-panel">
      <SectionHeader title="Integration roadmap" detail="Interfaces are visible; services remain inactive until configured"/>
      <div className="roadmap-grid"><div><span>01</span><b>Order-book depth</b><small>Binance depth feed, imbalance and spread gates</small></div><div><span>02</span><b>Macro event calendar</b><small>Economic releases, event windows and source attribution</small></div><div><span>03</span><b>Portfolio analytics</b><small>Equity curve, drawdown, expectancy and exposure attribution</small></div><div><span>04</span><b>Strategy validation</b><small>Walk-forward tests, costs, regime breakdown and calibration</small></div></div>
    </section>
    <section className="panel section-panel">
      <SectionHeader title="Dormant workspaces" detail="Designed interfaces awaiting their live data integrations"/>
      <div className="dormant-workspace-grid">
        <article className="dormant-workspace"><div className="dormant-workspace-top"><span>ORDER FLOW</span><span className="dormant-chip">{services.orderBook?.analyzedSymbolCount ? "CONNECTED" : "AWAITING CANDIDATES"}</span></div><h3>Order-book depth & liquidity</h3><div className="depth-empty"><span>BIDS</span><span>DEPTH STREAM NOT CONNECTED</span><span>ASKS</span></div><p>{services.orderBook?.orderBooks?.length ? services.orderBook.orderBooks.map(book => `${book.symbol}: ${book.pressure} pressure · ${num(book.spreadBps,1)} bps spread`).join(" | ") : "Depth snapshots are requested for the strongest qualifying opportunities after each market scan."}</p></article>
        <article className="dormant-workspace"><div className="dormant-workspace-top"><span>MACRO RADAR</span><span className="dormant-chip">PROVIDER REQUIRED</span></div><h3>Economic event calendar</h3><div className="dormant-empty-state"><CalendarDays size={22}/><b>Awaiting calendar source</b><small>Upcoming releases will appear here with source, timezone and impact classification.</small></div><p>No event times or impact labels are fabricated while a trusted provider is not connected.</p></article>
        <article className="dormant-workspace"><div className="dormant-workspace-top"><span>ALERT CENTRE</span><span className="dormant-chip">SESSION ALERTS ACTIVE</span></div><h3>Market & risk notifications</h3><div className="dormant-empty-state"><Activity size={22}/><b>{events.some(event => event.title === "Operational alert") ? "Operational alerts detected" : "Monitoring active"}</b><small>Scanner failures, stale/disconnected market feed, Black Swan risk gates and wide quoted spreads are recorded in the activity timeline.</small></div><p>Notification channels and user thresholds must be configured before alerts can be delivered.</p></article>
        <article className="dormant-workspace"><div className="dormant-workspace-top"><span>TRADE LIFECYCLE</span><span className="dormant-chip">PAPER DATA ONLY</span></div><h3>Position monitoring</h3><div className="lifecycle-stages"><span>SETUP</span><i/><span>ENTRY</span><i/><span>MONITOR</span><i/><span>EXIT</span></div><p>Lifecycle stages are a visual workflow preview. Persisted paper positions remain the only active position records.</p></article>
      </div>
    </section>
  </div>;
}

function Paper() {
  const entrySource = new URLSearchParams(window.location.search).get('source') === 'manual_ai' ? 'manual_ai' : 'manual';
  const entryParams = new URLSearchParams(window.location.search);
  const aiReferenceEntry = Number(entryParams.get('referenceEntry'));
  const requestedTargetRR = Number(entryParams.get('targetRR'));
  const qc = useQueryClient();
  const dashboard = useGetFuturesDashboard();
  const settingsQ = useGetFuturesSettings();
  const allTrades = useListPaperTrades({ status: 'all' }, { query: { queryKey: getListPaperTradesQueryKey({ status: 'all' }) } });
  const openTrade = useOpenPaperTrade();
  const closeTrade = useClosePaperTrade();
  const [month, setMonth] = useState(() => new Date().toISOString().slice(0, 7));
  const [selectedDay, setSelectedDay] = useState<CalendarDay | null>(null);
  const [showOpen, setShowOpen] = useState(() => new URLSearchParams(window.location.search).has('symbol'));
  const [form, setForm] = useState(() => { const params = new URLSearchParams(window.location.search); return { symbol: (params.get('symbol') || 'BTCUSDT').toUpperCase(), side: (params.get('side') === 'short' ? 'short' : 'long') as 'long' | 'short', entryPrice: '', stopPrice: params.get('stop') || '', riskPercent: params.get('risk') || '' }; });
  const [livePrice, setLivePrice] = useState<number | null>(null);
  const [livePriceAt, setLivePriceAt] = useState<number | null>(null);
  const [livePriceError, setLivePriceError] = useState('');
  const [error, setError] = useState('');
  const [selectedTrade, setSelectedTrade] = useState<PaperTrade | null>(null);
  const [detailMark, setDetailMark] = useState<number | null>(null);
  const [detailMarkError, setDetailMarkError] = useState('');
  const [positionMarks, setPositionMarks] = useState<Record<string, number>>({});
  const [managementEvents, setManagementEvents] = useState<Array<{
    id: string; eventType: string; managementMode: string; continuationScore: number;
    markPrice: number; previousStopPrice: number; newStopPrice: number;
    reason: string; evidence: string[]; occurredAt: string;
  }>>([]);
  const [managementEventsError, setManagementEventsError] = useState("");
  useEffect(() => {
    let active = true;
    if (!selectedTrade) {
      setManagementEvents([]);
      setManagementEventsError("");
      return () => { active = false; };
    }
    fetch(`/api/futures/paper-trades/${selectedTrade.id}/management-events`, { cache: "no-store" })
      .then(async response => {
        if (!response.ok) throw new Error(`Audit history returned HTTP ${response.status}.`);
        return response.json() as Promise<typeof managementEvents>;
      })
      .then(events => { if (active) { setManagementEvents(events); setManagementEventsError(""); } })
      .catch(error => { if (active) setManagementEventsError(error instanceof Error ? error.message : "Audit history unavailable."); });
    return () => { active = false; };
  }, [selectedTrade?.id]);
  const params = useMemo(() => ({ month, source: 'paper' as const }), [month]);
  const calendar = useGetPnlCalendar(params, { query: {
    queryKey: getGetPnlCalendarQueryKey(params),
    // Adaptive paper exits happen in the backend, outside this component's mutation handlers.
    // Poll the persisted monthly aggregate so automatic closes appear without a browser reload.
    refetchInterval: 5_000,
    refetchIntervalInBackground: true,
    refetchOnMount: 'always',
    refetchOnWindowFocus: true,
    staleTime: 0,
  } });
  const days = calendar.data ?? [];
  // API dates are ISO timestamps; calendar cells use YYYY-MM-DD keys.
  // Normalize both to the same UTC date so persisted daily P&L is visible.
  const dayMap = useMemo(() => new Map(days.map(d => [d.date.slice(0, 10), d])), [days]);
  const y = Number(month.slice(0, 4)); const m = Number(month.slice(5, 7)) - 1;
  const firstDay = new Date(y, m, 1).getDay(); const daysInMonth = new Date(y, m + 1, 0).getDate();
  const cells = [...Array(firstDay).fill(null), ...Array.from({ length: daysInMonth }, (_, i) => i + 1)];
  const allOpen = dashboard.data?.paperAccount.openPositions ?? [];
  const openTradeSymbols = useMemo(() => [...new Set((allTrades.data ?? []).filter(trade => trade.status === 'open').map(trade => trade.symbol))], [allTrades.data]);
  const settings = settingsQ.data ?? defaultSettings;
  const entryTargetRR = entrySource === 'manual_ai' && [1.5, 2, 3, 9].includes(requestedTargetRR)
    ? requestedTargetRR as FuturesSettings['targetRR']
    : settings.targetRR;
  const setFormVal = (key: keyof typeof form, value: string) => {
    setError('');
    setForm(prev => ({ ...prev, [key]: value, ...(key === 'symbol' || key === 'side' ? { stopPrice: '' } : {}) }));
  };
  const stopNumber = Number(form.stopPrice);
  const entryForValidation = livePrice ?? Number(form.entryPrice);
  const stopDirectionValid = stopNumber > 0 && entryForValidation > 0 && (form.side === 'long' ? stopNumber < entryForValidation : stopNumber > entryForValidation);
  const stopHint = !form.stopPrice ? 'Enter a stop-loss price to continue.' : !(stopNumber > 0) ? 'Stop-loss must be a positive number.' : entryForValidation > 0 && !stopDirectionValid ? (form.side === 'long' ? 'For LONG, set the stop below the live entry price.' : 'For SHORT, set the stop above the live entry price.') : stopDirectionValid ? 'Stop direction is valid. Final validation uses a freshly fetched Binance price.' : 'Waiting for a fresh Binance entry price.';
  const refreshLivePrice = async (symbol = form.symbol) => {
    const normalized = symbol.trim().toUpperCase();
    if (!/^[A-Z0-9]{2,20}USDT$/.test(normalized)) { setLivePrice(null); setLivePriceError('Enter a valid Binance USDT-M perpetual symbol.'); return null; }
    try {
      const url = new URL('https://fapi.binance.com/fapi/v1/ticker/price'); url.searchParams.set('symbol', normalized);
      const response = await fetch(url.toString(), { headers: { accept: 'application/json' }, cache: 'no-store' });
      const payload = await response.json() as { price?: string; msg?: string };
      const price = Number(payload.price);
      if (!response.ok || !Number.isFinite(price) || price <= 0) throw new Error(payload.msg || ('Binance quote unavailable (HTTP ' + response.status + ').'));
      setLivePrice(price); setLivePriceAt(Date.now()); setLivePriceError('');
      return price;
    } catch (cause) { const message = cause instanceof Error ? cause.message : 'Unable to retrieve a live Binance quote.'; setLivePrice(null); setLivePriceAt(null); setLivePriceError(message); return null; }
  };
  useEffect(() => { if (!showOpen) return; let active = true; const update = async () => { const price = await refreshLivePrice(); if (active && price != null) setForm(prev => prev.entryPrice ? prev : { ...prev, entryPrice: String(price) }); }; void update(); const timer = window.setInterval(() => { void update(); }, 5_000); return () => { active = false; window.clearInterval(timer); }; }, [showOpen, form.symbol]);
  useEffect(() => {
    if (!selectedTrade || selectedTrade.status !== 'open') { setDetailMark(null); setDetailMarkError(''); return; }
    let active = true;
    const refreshMark = async () => {
      try {
        const url = new URL('https://fapi.binance.com/fapi/v1/premiumIndex');
        url.searchParams.set('symbol', selectedTrade.symbol);
        const response = await fetch(url.toString(), { headers: { accept: 'application/json' }, cache: 'no-store' });
        const payload = await response.json() as { markPrice?: string; msg?: string };
        const price = Number(payload.markPrice);
        if (!response.ok || !Number.isFinite(price) || price <= 0) throw new Error(payload.msg || 'Live mark unavailable');
        if (active) { setDetailMark(price); setDetailMarkError(''); }
      } catch (cause) {
        if (active) setDetailMarkError(cause instanceof Error ? cause.message : 'Live mark unavailable');
      }
    };
    void refreshMark();
    const timer = window.setInterval(() => { void refreshMark(); }, 5_000);
    return () => { active = false; window.clearInterval(timer); };
  }, [selectedTrade?.id, selectedTrade?.status, selectedTrade?.symbol]);
  useEffect(() => {
    if (!openTradeSymbols.length) { setPositionMarks({}); return; }
    let active = true;
    const refreshPositionMarks = async () => {
      const entries = await Promise.all(openTradeSymbols.map(async symbol => {
        try {
          const url = new URL('https://fapi.binance.com/fapi/v1/premiumIndex');
          url.searchParams.set('symbol', symbol);
          const response = await fetch(url.toString(), { headers: { accept: 'application/json' }, cache: 'no-store' });
          const payload = await response.json() as { markPrice?: string };
          const mark = Number(payload.markPrice);
          return response.ok && Number.isFinite(mark) && mark > 0 ? [symbol, mark] as const : null;
        } catch { return null; }
      }));
      if (active) setPositionMarks(Object.fromEntries(entries.filter((entry): entry is readonly [string, number] => entry !== null)));
    };
    void refreshPositionMarks();
    const timer = window.setInterval(() => { void refreshPositionMarks(); }, 5_000);
    return () => { active = false; window.clearInterval(timer); };
  }, [openTradeSymbols]);
  const invalidatePaper = async () => { await Promise.all([qc.invalidateQueries({ queryKey: getGetFuturesDashboardQueryKey() }), qc.invalidateQueries({ queryKey: getListPaperTradesQueryKey({ status: 'all' }) }), qc.invalidateQueries({ queryKey: getListPaperTradesQueryKey({ status: 'open' }) }), qc.invalidateQueries({ queryKey: getListPaperTradesQueryKey({ status: 'closed' }) }), qc.invalidateQueries({ queryKey: getGetPnlCalendarQueryKey() })]); };
  const submitOpen = async () => {
    const entry = await refreshLivePrice(); const stop = Number(form.stopPrice); const risk = Number(form.riskPercent || '1');
    if (entry == null) { setError('A fresh Binance live price is required. Check the symbol or connection and retry.'); return; }
    if (entrySource === 'manual_ai' && Number.isFinite(aiReferenceEntry) && aiReferenceEntry > 0 &&
        Math.abs(entry - aiReferenceEntry) > Math.abs(aiReferenceEntry - stop) * 0.25) {
      setLivePrice(entry);
      setLivePriceAt(Date.now());
      setError('This AI opportunity has moved too far from its reference entry. Refresh the Opportunities scan and review the updated setup before opening a trade.');
      return;
    }
    if (!(stop > 0)) { setError('Enter a stop-loss price greater than zero.'); return; }
    if (!(risk >= 0.1 && risk <= 5)) { setError('Manual risk must be between 0.1% and 5% of current equity.'); return; }
    const stopIsWrongSide = form.side === 'long' ? stop >= entry : stop <= entry;
    if (stopIsWrongSide) {
      setLivePrice(entry);
      setLivePriceAt(Date.now());
      setError(`The Binance price moved before confirmation. Current entry is ${entry}; your ${form.side.toUpperCase()} stop is ${stop}. ${form.side === 'long' ? 'Move the stop below' : 'Move the stop above'} the current entry, then confirm again.`);
      return;
    }
    setLivePrice(entry);
    setLivePriceAt(Date.now());
    setError('');
    openTrade.mutate({ data: { symbol: form.symbol.trim().toUpperCase(), side: form.side, entryPrice: entry, stopPrice: stop, targetRR: entryTargetRR, leverage: settings.leverage, riskPercent: risk } }, { onSuccess: async () => { setShowOpen(false); setForm({ symbol: 'BTCUSDT', side: 'long', entryPrice: '', stopPrice: '', riskPercent: '' }); setLivePrice(null); setLivePriceAt(null); await invalidatePaper(); } });
  };
  const submitClose = async (trade: PaperTrade) => {
    setError('');
    let suggestedClosePrice: number;
    try {
      const url = new URL('https://fapi.binance.com/fapi/v1/premiumIndex');
      url.searchParams.set('symbol', trade.symbol);
      const response = await fetch(url.toString(), {
        headers: { accept: 'application/json' },
        cache: 'no-store',
      });
      const payload = await response.json() as { markPrice?: string; msg?: string };
      suggestedClosePrice = Number(payload.markPrice);
      if (!response.ok || !Number.isFinite(suggestedClosePrice) || suggestedClosePrice <= 0) {
        throw new Error(payload.msg || 'Binance mark price is unavailable.');
      }
    } catch (cause) {
      setError(cause instanceof Error
        ? `Could not fetch a live close price for ${trade.symbol}: ${cause.message} No trade was closed.`
        : `Could not fetch a live close price for ${trade.symbol}. No trade was closed.`);
      return;
    }

    // Send the fresh preview for API compatibility; the backend independently
    // fetches the authoritative mark price and never trusts this client value.
    closeTrade.mutate(
      { tradeId: trade.id, data: { exitPrice: suggestedClosePrice } },
      { onSuccess: invalidatePaper },
    );
  };
  const changeMonth = (step: number) => { const d = new Date(y, m + step, 1); setMonth(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`); setSelectedDay(null); };
  const detailQuantity = selectedTrade ? Number((selectedTrade as PaperTrade & { quantity?: number }).quantity ?? 0) : 0;
  const detailUnrealizedPnl = selectedTrade?.status === 'open' && detailMark != null && detailQuantity > 0
    ? (selectedTrade.side === 'short' ? -1 : 1) * (detailMark - selectedTrade.entryPrice) * detailQuantity
    : null;
  return <div className="page-content">
    <PageTitle eyebrow="03 / PERSISTED SIMULATION" title="Paper account" description="Manage simulated positions and review month-by-month realized results from persisted paper trades." action={<button className="btn-primary" onClick={() => setShowOpen(v => !v)} data-testid="button-toggle-open-paper"><Plus size={16} /> Open paper position</button>} />
    {dashboard.isLoading ? <LoadingPanel /> : dashboard.isError ? <QueryError retry={() => dashboard.refetch()} /> : dashboard.data ? <>
      <div className="metric-grid three paper-metrics"><Metric icon={Wallet} label="Account equity" value={dashboard.data.paperAccount.equity == null ? 'Not marked' : money(dashboard.data.paperAccount.equity)} note={dashboard.data.paperAccount.equity == null ? 'Unavailable — waiting for a fresh mark' : `Balance ${money(dashboard.data.paperAccount.balance)}`} /><Metric icon={Activity} label="Unrealized P&L" value={dashboard.data.paperAccount.unrealizedPnl == null ? 'Not marked' : money(dashboard.data.paperAccount.unrealizedPnl)} note={dashboard.data.paperAccount.unrealizedPnl == null ? 'No fresh market mark available' : dashboard.data.paperAccount.openPositionCount ? 'Public mark · after estimated costs' : 'No open positions'} tone={dashboard.data.paperAccount.unrealizedPnl == null ? undefined : dashboard.data.paperAccount.unrealizedPnl >= 0 ? 'positive' : 'negative'} /><Metric icon={Shield} label="Risk state" value={statusLabel(dashboard.data.risk.status)} note={`${dashboard.data.risk.tradesToday} of ${dashboard.data.risk.maxTradesPerDay} trades today`} /></div>
      {showOpen && <section className="panel open-form"><div className="open-form-head"><div><div className="card-kicker"><Plus size={14} /> {entrySource === 'manual_ai' ? 'NEW MANUAL AI PAPER ENTRY' : 'NEW SIMULATED POSITION'}</div><p>{entrySource === 'manual_ai' ? 'CMB AI supplied the direction and stop. CMB refreshes the Binance entry and calculates quantity, margin, costs and target; you decide whether to confirm.' : 'Position is recorded against the persisted paper risk limits.'}</p></div><button className="icon-btn" aria-label="Close form" onClick={() => setShowOpen(false)} data-testid="button-dismiss-open-form"><X size={17} /></button></div><div className="open-fields"><label>BINANCE USDT-M MARKET<select value={form.symbol} disabled={entrySource === 'manual_ai'} onChange={e => { setFormVal('symbol', e.target.value); setLivePrice(null); setLivePriceAt(null); setLivePriceError('Refreshing selected Binance market…'); }} data-testid="select-paper-symbol">{!PAPER_MARKETS.includes(form.symbol) && <option value={form.symbol}>{form.symbol.replace(/USDT$/, '')} / USDT · scanner selection</option>}{PAPER_MARKETS.map(symbol => <option key={symbol} value={symbol}>{symbol.replace(/USDT$/, '')} / USDT</option>)}</select><small>Liquid major and actively traded altcoin contracts. Live availability is checked with Binance.</small></label><label>SIDE<select value={form.side} disabled={entrySource === 'manual_ai'} onChange={e => setFormVal('side', e.target.value as 'long' | 'short')} data-testid="select-paper-side"><option value="long">Long</option><option value="short">Short</option></select></label><label>LIVE ENTRY PRICE<input type="number" min="0" step="any" placeholder="Waiting for Binance quote…" value={livePrice == null ? form.entryPrice : String(livePrice)} readOnly data-testid="input-paper-entry" /><small className="live-entry-meta">{livePrice != null ? 'Binance live quote · updated ' + (livePriceAt ? Math.max(0, Math.floor((Date.now() - livePriceAt) / 1000)) : 0) + 's ago' : livePriceError || 'Connecting to Binance market data…'}</small></label><label>STOP-LOSS / RISK BOUNDARY<input type="number" min="0" step="any" inputMode="decimal" placeholder={livePrice == null ? 'Waiting for live entry…' : form.side === 'long' ? 'Enter a price below live entry' : 'Enter a price above live entry'} value={form.stopPrice} readOnly={entrySource === 'manual_ai'} onChange={e => setFormVal('stopPrice', e.target.value)} aria-invalid={Boolean(form.stopPrice) && !stopDirectionValid} data-testid="input-paper-stop" /><small className={form.stopPrice && !stopDirectionValid ? 'negative' : stopDirectionValid ? 'positive' : ''}>{stopHint}</small></label><label>MANUAL RISK (%)<input type="number" min="0.1" max="5" step="0.1" value={form.riskPercent || '1'} onChange={e => setFormVal('riskPercent', e.target.value)} data-testid="input-paper-risk" /></label></div><div className="form-bottom"><span>Entry refreshed from Binance · target <b>1:{entryTargetRR}</b> · leverage <b>{settings.leverage}×</b> · risk <b>{num(Number(form.riskPercent || 1), 1)}%</b></span><button className="btn-primary" onClick={submitOpen} disabled={openTrade.isPending || livePrice == null} data-testid="button-submit-paper-trade">{openTrade.isPending ? 'Saving simulation…' : 'Confirm live-price paper entry'} <ArrowRight size={15} /></button></div>{error && <p className="mutation-error" data-testid="text-paper-form-error">{error}</p>}{openTrade.isError && <p className="mutation-error">{apiErrorMessage(openTrade.error, 'Paper position was not saved. Check daily limits and try again.')}</p>}</section>}
      <div className="paper-layout">
        <section className="panel calendar-panel"><div className="calendar-header"><div><div className="card-kicker"><CalendarDays size={15} /> PAPER ACCOUNT P&amp;L</div><h2>{monthFmt(month)}</h2></div><div className="month-controls"><button onClick={() => changeMonth(-1)} aria-label="Previous month" className="icon-btn" data-testid="button-calendar-previous"><ChevronLeft size={17} /></button><button onClick={() => setMonth(new Date().toISOString().slice(0, 7))} className="today-btn" data-testid="button-calendar-current">Current</button><button onClick={() => changeMonth(1)} aria-label="Next month" className="icon-btn" data-testid="button-calendar-next"><ChevronRight size={17} /></button></div></div>
          {calendar.isLoading ? <div className="calendar-loading">{Array.from({ length: 35 }, (_, i) => <i key={i} />)}</div> : calendar.isError ? <QueryError retry={() => calendar.refetch()} /> : <><div className="calendar-weekdays">{['SUN','MON','TUE','WED','THU','FRI','SAT'].map(x => <span key={x}>{x}</span>)}</div><div className="calendar-grid">{cells.map((day, i) => { if (!day) return <div key={`blank-${i}`} className="calendar-blank" />; const date = `${month}-${String(day).padStart(2,'0')}`; const record = dayMap.get(date); return <button key={date} className={`calendar-day ${record ? record.netPnl >= 0 ? 'has-profit' : 'has-loss' : ''} ${selectedDay?.date === date ? 'day-selected' : ''}`} disabled={!record} onClick={() => setSelectedDay(record ?? null)} data-testid={`button-calendar-day-${date}`}><span>{day}</span>{record && <><b className="mono">{money(record.netPnl)}</b><small>{record.tradeCount} {record.tradeCount === 1 ? 'trade' : 'trades'}</small></>}</button>; })}</div><div className="calendar-legend"><span><i className="legend-green" /> Net positive</span><span><i className="legend-red" /> Net negative</span><small>Days without a persisted record are left blank.</small></div></>}
        </section>
        <section className="panel day-detail"><SectionHeader title={selectedDay ? new Date(`${selectedDay.date.slice(0, 10)}T12:00:00`).toLocaleDateString([], { weekday: 'long', month: 'short', day: 'numeric' }) : 'Day detail'} detail={selectedDay ? `${selectedDay.tradeCount} persisted trades` : 'Select a populated day'} />
          {selectedDay ? <><div className="day-total"><span>DAILY NET P&amp;L</span><b className={`mono ${selectedDay.netPnl >= 0 ? 'positive' : 'negative'}`}>{money(selectedDay.netPnl)}</b></div><div className="day-trades">{selectedDay.trades.map(t => <div className="day-trade-row" key={t.id} data-testid={`row-calendar-trade-${t.id}`}><div className="trade-row-top"><span className={`side-label ${t.side}`}>{t.side}</span><b className={`mono ${t.netPnl >= 0 ? 'positive' : 'negative'}`}>{money(t.netPnl)}</b></div><div className="trade-row-price"><span>Entry <b className="mono">{num(t.entryPrice)}</b></span><span>Exit <b className="mono">{num(t.exitPrice)}</b></span><span>Leverage <b>{t.leverage}×</b></span><span>Fees <b className="mono">{money(t.fees)}</b></span></div><small>{dt(t.entryTime)} — {dt(t.exitTime)}</small></div>)}</div></> : <EmptyState title="Choose a recorded day" note={calendar.data?.length ? 'Calendar cells with persisted paper P&L are selectable.' : 'No paper P&L records exist for this month.'} icon={CalendarDays} />}
        </section>
      </div>
      <section className="panel section-panel positions-panel"><SectionHeader title="Persisted paper positions" detail={`${allOpen.length} open · ${allTrades.data?.filter(t => t.status === 'closed').length ?? 0} closed`} action={<button className="refresh-link" onClick={() => { dashboard.refetch(); allTrades.refetch(); }} data-testid="button-refresh-paper"><RefreshCw size={13} /> Refresh</button>} />
        {allTrades.isLoading ? <div className="inline-loading">Loading paper trade records…</div> : allTrades.isError ? <QueryError retry={() => allTrades.refetch()} /> : allTrades.data?.length ? <div className="table-scroll"><table><thead><tr><th>MARKET / SIDE</th><th>STATUS</th><th>ENTRY</th><th>STOP / TARGET</th><th>AI MANAGEMENT</th><th>LEVERAGE</th><th>RISK / GROSS UNREALIZED P&amp;L</th><th>OPENED</th><th></th></tr></thead><tbody>{allTrades.data.map(t => <tr key={t.id} className="paper-trade-clickable" onClick={() => setSelectedTrade(t)} data-testid={`row-paper-trade-${t.id}`} title="Open trade details"><td><span className="paper-market-cell"><CoinLogo symbol={t.symbol} size={30}/><span><b>{t.symbol}</b><span className={`side-label ${t.side}`}>{t.side}</span></span></span></td><td><span className={`status-chip ${t.status}`}>{t.status}</span></td><td className="mono">{num(t.entryPrice)}{t.exitPrice != null && <span>Exit {num(t.exitPrice)}</span>}</td><td className="mono">{num(t.stopPrice)} <span>/ {num(t.targetPrice)} · 1:{t.targetRR}</span></td><td><span className={`status-chip ${t.managementMode === "trend_runner" ? "open" : t.managementMode === "adaptive_break_even" ? "closed" : "pending"}`}>{String(t.managementMode ?? 'unknown').replaceAll("_", " ")}</span><span className="mono">{num(t.continuationScore, 0)}/100</span></td><td className="mono">{t.leverage}×</td><td className="mono">{t.status === 'open' ? <><span>{money(t.riskDollars)} risk</span>{(() => { const quantity = Number((t as PaperTrade & { quantity?: number }).quantity ?? 0); const mark = positionMarks[t.symbol]; const pnl = mark != null && quantity > 0 ? (t.side === 'short' ? -1 : 1) * (mark - t.entryPrice) * quantity : null; return <span className={pnl == null ? 'not-marked' : pnl >= 0 ? 'positive' : 'negative'}>{pnl == null ? 'P&L —' : money(pnl)}</span>; })()}</> : <span className={Number(t.netPnl) >= 0 ? 'positive' : 'negative'}>{money(t.netPnl)} net</span>}</td><td>{dt(t.openedAt)}</td><td>{t.status === 'open' && <button className="btn-close-position" onClick={event => { event.stopPropagation(); submitClose(t); }} disabled={closeTrade.isPending} data-testid={`button-close-paper-trade-${t.id}`}>Close at price</button>}</td></tr>)}</tbody></table></div> : <EmptyState title="No persisted paper trades" note="Simulated positions and closed history will appear here after they are recorded. No sample history is shown." icon={Wallet} action={<button className="btn-secondary" onClick={() => setShowOpen(true)} data-testid="button-create-first-paper-trade"><Plus size={14} /> Open paper position</button>} />}
        {closeTrade.isError && <p className="mutation-error">Unable to close this paper position. Confirm the close price and retry.</p>}
      </section>
      {selectedTrade && <div className="trade-detail-backdrop" role="presentation" onMouseDown={event => { if (event.target === event.currentTarget) setSelectedTrade(null); }}>
        <section className="trade-detail-modal" role="dialog" aria-modal="true" aria-labelledby="trade-detail-title">
          <header className="trade-detail-header"><div className="trade-detail-identity"><CoinLogo symbol={selectedTrade.symbol} size={48}/><div><span className="card-kicker">PAPER POSITION · {selectedTrade.status.toUpperCase()}</span><h2 id="trade-detail-title">{selectedTrade.symbol.replace(/USDT$/, '')}<small> / USDT</small></h2><span className={`side-label ${selectedTrade.side}`}>{selectedTrade.side.toUpperCase()} · {selectedTrade.leverage}×</span></div></div><button className="icon-btn premium-close-control" aria-label="Close trade details" onClick={() => setSelectedTrade(null)}><X size={18}/></button></header>
          <div className={`trade-detail-pnl ${selectedTrade.status === 'closed' ? (Number(selectedTrade.netPnl) >= 0 ? 'positive' : 'negative') : detailUnrealizedPnl == null ? 'neutral' : detailUnrealizedPnl >= 0 ? 'positive' : 'negative'}`}>
            <span>{selectedTrade.status === 'closed' ? 'REALIZED NET P&L' : 'LIVE UNREALIZED P&L · GROSS'}</span>
            <strong className="mono">{selectedTrade.status === 'closed' ? money(Number(selectedTrade.netPnl)) : detailUnrealizedPnl == null ? '—' : money(detailUnrealizedPnl)}</strong>
            <small>{selectedTrade.status === 'closed' ? 'Final simulated result after recorded costs' : detailMarkError || (detailMark == null ? 'Waiting for Binance mark price…' : `Mark price ${num(detailMark, 4)} · before fees, slippage and funding · refreshes every 5 seconds`)}</small>
          </div>
          <div className="trade-detail-grid">
            <div><span>OPEN PRICE</span><b className="mono">{num(selectedTrade.entryPrice, 4)}</b></div>
            <div><span>{selectedTrade.status === 'closed' ? 'CLOSE PRICE' : 'CURRENT STOP'}</span><b className="mono">{selectedTrade.status === 'closed' ? num(selectedTrade.exitPrice, 4) : num(selectedTrade.stopPrice, 4)}</b></div>
            <div><span>TAKE PROFIT</span><b className="mono">{num(selectedTrade.targetPrice, 4)}</b></div>
            <div><span>POSITION SIZE</span><b className="mono">{num(Number((selectedTrade as PaperTrade & { quantity?: number }).quantity), 5)}</b></div>
            <div><span>RISK ALLOCATED</span><b className="mono">{money(selectedTrade.riskDollars)}</b></div>
            <div><span>RISK / REWARD</span><b className="mono">1:{num(selectedTrade.targetRR, 1)}</b></div><div><span>AI MANAGEMENT</span><b>{String(selectedTrade.managementMode ?? 'unknown').replaceAll("_", " ")}</b></div><div><span>CONTINUATION SCORE</span><b className="mono">{num(selectedTrade.continuationScore, 0)}/100</b></div><div><span>BREAK-EVEN</span><b>{selectedTrade.breakEvenActivatedAt ? "PROTECTED" : "NOT ACTIVE"}</b></div>
          </div>
          <p className="trade-management-explanation">{selectedTrade.managementReason || "Waiting for the next adaptive management assessment."}</p><div className="management-audit-list"><b>MANAGEMENT AUDIT</b>{managementEventsError ? <small>{managementEventsError}</small> : managementEvents.length ? managementEvents.slice(0, 8).map(event => <div key={event.id}><span>{event.eventType.replace(/_/g, " ")} · {event.managementMode.replace(/_/g, " ")}</span><b>{num(event.continuationScore, 0)}/100</b><small>{dt(event.occurredAt)} · Stop {num(event.previousStopPrice, 4)} → {num(event.newStopPrice, 4)} · Mark {num(event.markPrice, 4)}</small><p>{event.reason}</p>{event.evidence.length > 0 && <small>{event.evidence.join(" · ")}</small>}</div>) : <small>No management changes recorded yet.</small>}</div><div className="trade-detail-timeline"><div><i className="timeline-entry"/> <span>OPENED</span><b>{dt(selectedTrade.openedAt)}</b></div><div><i className={selectedTrade.status === 'closed' ? 'timeline-exit' : 'timeline-active'}/> <span>{selectedTrade.status === 'closed' ? 'CLOSED' : 'CLOSING'}</span><b>{selectedTrade.status === 'closed' ? dt((selectedTrade as PaperTrade & { closedAt?: string }).closedAt) : 'Position still open'}</b></div></div>
          <footer className="trade-detail-actions">{selectedTrade.status === 'open' && <button className="btn-close-position" onClick={() => { submitClose(selectedTrade); setSelectedTrade(null); }}>Close paper position</button>}<button className="btn-secondary" onClick={() => setSelectedTrade(null)}>Done</button></footer>
        </section>
      </div>}
    </> : null}
  </div>;
}

export default App;
