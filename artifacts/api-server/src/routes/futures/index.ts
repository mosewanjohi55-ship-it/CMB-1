import { Router, type IRouter } from "express";
import aiSignalsRouter from "./ai-signals";
import backtestsRouter from "./backtests";
import calendarRouter from "./calendar";
import dashboardRouter from "./dashboard";
import orderBookRouter from "./order-book";
import paperPerformanceRouter from "./paper-performance";
import paperTradesRouter from "./paper-trades";
import settingsRouter from "./settings";
import scannerRouter from "./scanner";
import marketDataRouter from "./market-data";
import opportunitiesRouter from "./opportunities";
import strategyCatalogRouter from "./strategy-catalog";
import binanceDemoRouter from "./binance-demo";

const router: IRouter = Router();

router.use(dashboardRouter);
router.use(settingsRouter);
router.use(backtestsRouter);
router.use(calendarRouter);
router.use(paperTradesRouter);
router.use(paperPerformanceRouter);
router.use(scannerRouter);
router.use(aiSignalsRouter);
router.use(orderBookRouter);
router.use(marketDataRouter);
router.use(opportunitiesRouter);
router.use(strategyCatalogRouter);
router.use(binanceDemoRouter);

export default router;
