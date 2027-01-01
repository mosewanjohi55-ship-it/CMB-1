import { getBlackSwanStatus } from "../../lib/black-swan-protocol.ts";
import { Router, type IRouter } from "express";
import {
  getLiveMarketSnapshot,
  subscribeToLiveMarket,
} from "../../lib/binance-live-market-data.ts";

const router: IRouter = Router();

router.get("/futures/black-swan", (_req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.json(getBlackSwanStatus());
});

router.get("/futures/market-data", (_req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.json(getLiveMarketSnapshot());
});

router.get("/futures/market-events", (_req, res) => {
  res.status(200);
  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache, no-transform");
  res.setHeader("Connection", "keep-alive");
  res.flushHeaders?.();

  const send = (event: string, data: unknown) => {
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  };
  send("snapshot", getLiveMarketSnapshot());
  const unsubscribe = subscribeToLiveMarket((quote) => send("quote", quote));
  const heartbeat = setInterval(() => {
    send("status", getLiveMarketSnapshot());
    res.write(": keep-alive\n\n");
  }, 20_000);
  heartbeat.unref?.();

  res.on("close", () => {
    clearInterval(heartbeat);
    unsubscribe();
  });
});

export default router;
