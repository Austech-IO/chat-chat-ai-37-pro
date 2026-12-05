// @vitest-environment node
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { describe, it, expect } from "vitest";
import vercelApiHandler from "../../api/[...route]";

describe("Vercel Deployment Configuration & Serverless API Entrypoint", () => {
  const rootDir = path.resolve(__dirname, "../..");

  it("validates root vercel.json and package.json build/output alignment", () => {
    const vercelPath = path.join(rootDir, "vercel.json");
    const pkgPath = path.join(rootDir, "package.json");
    expect(fs.existsSync(vercelPath)).toBe(true);

    const vercelConfig = JSON.parse(fs.readFileSync(vercelPath, "utf-8")) as {
      framework?: string;
      buildCommand?: string;
      outputDirectory?: string;
      rewrites?: Array<{ source: string; destination: string }>;
    };
    const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf-8")) as {
      scripts?: Record<string, string>;
    };

    expect(vercelConfig.framework).toBe("vite");
    expect(vercelConfig.buildCommand).toBe("npm run build");
    expect(vercelConfig.outputDirectory).toBe("dist");

    // Ensure build script uses vite build (no dev-only tsx ... dev commands)
    expect(pkg.scripts?.build).toBe("vite build");
    expect(pkg.scripts?.build).not.toContain("tsx");

    // Ensure SPA rewrite falls back to /index.html while leaving /api/ and /assets/ untouched
    const spaRewrite = vercelConfig.rewrites?.find((r) => r.destination === "/index.html");
    expect(spaRewrite).toBeDefined();
    expect(spaRewrite?.source).toContain("api/");
    expect(spaRewrite?.source).toContain("assets/");
  });

  it("routes /api/* requests cleanly through api/[...route].ts without attaching Vite dev middleware", async () => {
    const server = http.createServer((req, res) => {
      void vercelApiHandler(req, res);
    });

    await new Promise<void>((resolve) => {
      server.listen(0, "127.0.0.1", () => resolve());
    });

    try {
      const addr = server.address() as AddressInfo;
      const resp = await fetch(`http://127.0.0.1:${addr.port}/api/health`);
      expect(resp.status).toBe(200);
      const data = (await resp.json()) as { status: string; environment: string };
      expect(data.status).toBe("ok");
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
