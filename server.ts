import express from "express";
import type { Request, Response } from "express";
import path from "path";
import { fileURLToPath } from "url";
import fs from "fs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const isProduction = process.env.NODE_ENV === "production";
const PORT = parseInt(process.env.PORT || "3000", 10);

async function createServer() {
  const app = express();

  // Basic security and json middleware
  app.use((_req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
    res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
    next();
  });
  app.use(express.json());

  // Health check API route
  app.get("/api/health", (_req: Request, res: Response) => {
    res.json({
      status: "ok",
      uptime: process.uptime(),
      timestamp: new Date().toISOString(),
      environment: process.env.NODE_ENV || "development",
    });
  });

  if (!isProduction) {
    // Development mode: Mount Vite dev server middleware
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        host: "0.0.0.0",
        port: PORT,
      },
      appType: "spa",
    });

    app.use(vite.middlewares);
  } else {
    // Production mode: Serve built static files from dist
    const distPath = path.resolve(__dirname, "dist");

    if (fs.existsSync(distPath)) {
      app.use(express.static(distPath, {
        maxAge: "1d",
        setHeaders: (res, filePath) => {
          if (filePath.includes("/assets/")) {
            res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
          }
        },
      }));

      // SPA fallback to index.html for React Router client-side routing
      app.get("*", (_req: Request, res: Response) => {
        res.sendFile(path.resolve(distPath, "index.html"));
      });
    } else {
      app.get("*", (_req: Request, res: Response) => {
        res.status(503).send("Application dist bundle not found. Please run 'npm run build' first.");
      });
    }
  }

  const server = app.listen(PORT, "0.0.0.0", () => {
    console.log(`[austech] Server running on http://0.0.0.0:${PORT} (${isProduction ? "production" : "development"})`);
  });

  // Graceful shutdown handling
  const shutdown = () => {
    console.log("[austech] Received termination signal. Closing server...");
    server.close(() => {
      console.log("[austech] Server closed.");
      process.exit(0);
    });
  };

  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);

  return { app, server };
}

createServer().catch((err) => {
  console.error("[austech] Failed to start server:", err);
  process.exit(1);
});
