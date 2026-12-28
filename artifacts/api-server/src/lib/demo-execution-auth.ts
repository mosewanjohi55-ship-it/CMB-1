import { timingSafeEqual } from "node:crypto";
import type { Request, RequestHandler } from "express";

const MIN_TOKEN_LENGTH = 32;

export function isValidDemoExecutionToken(
  authorizationHeader: string | undefined,
  configuredToken: string | undefined,
): boolean {
  if (!configuredToken || configuredToken.length < MIN_TOKEN_LENGTH) return false;
  if (!authorizationHeader?.startsWith("Bearer ")) return false;

  const suppliedToken = authorizationHeader.slice("Bearer ".length);
  if (!suppliedToken || suppliedToken.length !== configuredToken.length) return false;

  return timingSafeEqual(
    Buffer.from(suppliedToken, "utf8"),
    Buffer.from(configuredToken, "utf8"),
  );
}

/**
 * Protects account-specific Binance Demo execution endpoints.
 * Fails closed unless a strong server-side CMB_DEMO_ADMIN_TOKEN is configured.
 */
export const requireDemoExecutionAuth: RequestHandler = (
  req: Request,
  res,
  next,
): void => {
  if (
    !isValidDemoExecutionToken(
      req.header("authorization"),
      process.env["CMB_DEMO_ADMIN_TOKEN"],
    )
  ) {
    res.status(401).json({ error: "Unauthorized demo execution request." });
    return;
  }

  next();
};
