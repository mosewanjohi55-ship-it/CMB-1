import { Router, type IRouter } from "express";
import backtestsRouter from "./backtests";
import calendarRouter from "./calendar";
import dashboardRouter from "./dashboard";
import opportunitiesRouter from "./opportunities";
import paperTradesRouter from "./paper-trades";
import settingsRouter from "./settings";

const router: IRouter = Router();

router.use(dashboardRouter);
router.use(settingsRouter);
router.use(backtestsRouter);
router.use(calendarRouter);
router.use(paperTradesRouter);
router.use(opportunitiesRouter);

export default router;
