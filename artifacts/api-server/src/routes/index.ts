import { Router, type IRouter } from "express";
import futuresRouter from "./futures";
import healthRouter from "./health";

const router: IRouter = Router();

router.use(healthRouter);
router.use(futuresRouter);

export default router;
