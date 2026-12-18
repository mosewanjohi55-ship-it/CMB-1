import { Router, type IRouter } from "express";
import { db, futuresSettingsTable } from "@workspace/db";
import {
  GetFuturesSettingsResponse,
  UpdateFuturesSettingsBody,
  UpdateFuturesSettingsResponse,
} from "@workspace/api-zod";
import {
  getOrCreateFuturesSettings,
  serializeSettings,
} from "../../lib/futures-db";

const router: IRouter = Router();

router.get("/futures/settings", async (_req, res): Promise<void> => {
  const settings = await getOrCreateFuturesSettings();
  res.json(GetFuturesSettingsResponse.parse(serializeSettings(settings)));
});

router.put("/futures/settings", async (req, res): Promise<void> => {
  const parsed = UpdateFuturesSettingsBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }

  const [updated] = await db
    .insert(futuresSettingsTable)
    .values({ id: "default", ...parsed.data, updatedAt: new Date() })
    .onConflictDoUpdate({
      target: futuresSettingsTable.id,
      set: { ...parsed.data, updatedAt: new Date() },
    })
    .returning();
  res.json(UpdateFuturesSettingsResponse.parse(serializeSettings(updated)));
});

export default router;
