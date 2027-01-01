import { Router, type IRouter } from "express";
import {
  getProfessionalStrategyCatalog,
  getProfessionalStrategyCatalogSummary,
} from "../../lib/professional-strategy-catalog.ts";

const router: IRouter = Router();

router.get("/futures/strategy-catalog", (_req, res): void => {
  res.setHeader("Cache-Control", "no-store");
  res.json({
    ...getProfessionalStrategyCatalogSummary(),
    executionEnabled: false,
    strategies: getProfessionalStrategyCatalog(),
    note: "Catalogue and research roadmap only. No strategy in this registry is enabled for order execution.",
  });
});

export default router;
