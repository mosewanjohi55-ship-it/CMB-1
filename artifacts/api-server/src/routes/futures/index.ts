import { Router, type IRouter } from "express";
import aiSignalsRouter from "./ai-signals";
import backtestsRouter from "./backtests";
import calendarRouter from "./calendar";
import dashboardRouter from "./dashboard";
import orderBookRouter from "./order-book";
import paperTradesRouter from "./paper-trades";
import settingsRouter from "./settings";
import scannerRouter from "./scanner";

const router: IRouter = Router();

router.use(dashboardRouter);
router.use(settingsRouter);
router.use(backtestsRouter);
router.use(calendarRouter);
router.use(paperTradesRouter);
router.use(scannerRouter);
router.use(aiSignalsRouter);
router.use(orderBookRouter);

export default router;
