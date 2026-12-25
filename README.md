# CMB AI Futures Engine — Premium Branded v0.2

A paper-trading prototype with the CMB AI Futures brand and R.V Empire parent-brand treatment.

## Branding updates
- Uses the supplied CMB AI Futures logo in the dashboard header.
- Adds a low-opacity R.V Empire logo watermark behind the dashboard.
- Aligns the interface accents with R.V Empire's charcoal, red, silver and white identity.
- Displays the relationship: “A branch of R.V Empire”.

## Current technical status
- PAPER MODE ONLY. No Binance orders are sent.
- Python/FastAPI backend is required for the scanner and paper-trading API.
- GitHub Pages can host a static frontend, but it cannot run the Python backend.
- The backend currently uses public market data and the starter strategy; this is not a validated profitable strategy.

## Run locally
```bash
pip install -r requirements.txt
uvicorn main:app --host 0.0.0.0 --port 8000
```
Open `http://localhost:8000`.

Keep the backend private until authentication is added. Do not add exchange API keys to GitHub.

## How paper trading behaves
- The engine scans every `TICK_SECONDS` (default 60) while the server is running.
- Signals use closed candles. Exits are checked on 1-minute candles; if one candle hits both levels, the stop counts.
- Profit and loss include `FEE_RATE` per side and `SLIPPAGE_RATE` on stops. Funding fees are not modelled.
- State is saved to `paper_state.json`. Daily limits reset at 00:00 UTC (03:00 Nairobi).

## Tests
```bash
python -m unittest discover tests
```
