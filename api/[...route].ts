import type { IncomingMessage, ServerResponse } from "node:http";
import { createAppServer } from "../server";

let appPromise: ReturnType<typeof createAppServer> | null = null;

function getApp() {
  if (!appPromise) {
    appPromise = createAppServer({ attachVite: false });
  }
  return appPromise;
}

export default async function handler(req: IncomingMessage, res: ServerResponse) {
  const app = await getApp();
  return app(req as Parameters<typeof app>[0], res as Parameters<typeof app>[1]);
}
