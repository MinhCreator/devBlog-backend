import express, { Router } from "express";
import cors from "cors";
import { config } from "./config.js";
import { ApiError } from "./errors.js";
import { prisma } from "./prisma.js";
import { authRouter } from "./auth/router.js";
import { usersRouter } from "./users/router.js";
import { auditRouter } from "./audit/router.js";
import { adminRouter } from "./admin/router.js";
import { notificationRouter } from "./notification/index.js";
import { postsRouter } from "./posts/router.js";
import { tagsRouter } from "./tags/router.js";
import { commentsRouter } from "./comments/router.js";
import { discussionsRouter } from "./discussions/router.js";
import { profilesRouter } from "./profiles/router.js";
import { errorHandler } from "./middleware/error-handler.js";
import { globalLimiter } from "./middleware/rate-limiting.js";
import { requestContext } from "./middleware/request-context.js";
import { pinoHttpMiddleware } from "./middleware/pino-http.js";
import { mutationAudit } from "./middleware/mutation-audit.js";
import { uploadRouter } from "./upload/router.js";
import cookieParser from "cookie-parser";

function securityHeaders(req, res, next) {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader(
    "Permissions-Policy",
    "camera=(), microphone=(), geolocation=()",
  );
  res.setHeader("Cross-Origin-Resource-Policy", "same-site");
  if (config.isProduction) {
    res.setHeader(
      "Strict-Transport-Security",
      "max-age=15552000; includeSubDomains",
    );
  }
  next();
}

export default function createApp() {
  const app = express();

  app.disable("x-powered-by");
  app.set("trust proxy", config.trustProxyHops);
  app.use(securityHeaders);
  app.use(requestContext);
  app.use(pinoHttpMiddleware);
  app.use(mutationAudit);
  app.use(cors({ origin: config.corsOrigins, credentials: true }));
  app.use(express.json({ limit: "64kb" }));
  // Express 5 leaves req.body undefined when a request has no body at all.
  // Handlers treat it as an object, so normalize it once here.
  app.use((req, res, next) => {
    if (req.body === undefined) req.body = {};
    next();
  });
  app.use(cookieParser());
  app.use(globalLimiter);

  app.get("/health", (req, res) => {
    res.json({ status: "ok", uptime: process.uptime() });
  });

  app.get("/ready", async (req, res, next) => {
    try {
      await prisma.$queryRaw`SELECT 1`;
      res.json({ status: "ready" });
    } catch (err) {
      next(err);
    }
  });

  const api = Router();
  api.use("/auth", authRouter);
  api.use("/users", usersRouter);
  api.use("/audit", auditRouter);
  api.use("/admin", adminRouter);
  api.use("/notifications", notificationRouter);
  api.use("/posts", postsRouter);
  api.use("/tags", tagsRouter);
  api.use("/comments", commentsRouter);
  api.use("/discussions", discussionsRouter);
  api.use("/profiles", profilesRouter);
  api.use("/uploads", uploadRouter);

  // Versioned surface plus a compatibility alias for existing clients.
  app.use("/api", api);
  app.use("/api/v1", api);

  app.use(errorHandler);
  app.use((req, res, next) => {
    next(ApiError.notFound(`Route ${req.method} ${req.path} not found`));
  });
  return app;
}
