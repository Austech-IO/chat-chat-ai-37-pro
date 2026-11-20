// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import {
  buildMcpHybridSystemInstruction,
  clearMcpWorkspace,
  readFileContentTool,
  readFolderStructureTool,
  registerUploadedWorkspace,
  searchWorkingSparks,
} from "../../server/mcpFileStore";
import { createAppServer } from "../../server";
import { parseChatErrorResponse } from "../lib/chatStream";

describe("MCP Working Sparks & Gemini Hybrid Server Pipeline", () => {
  beforeEach(() => {
    clearMcpWorkspace("test-ws");
    clearMcpWorkspace("default");
  });

  it("registers uploaded workspace files and builds ASCII folder structure", () => {
    const state = registerUploadedWorkspace({
      workspaceId: "test-ws",
      sourceName: "sample-repo/ (2 files)",
      files: [
        {
          name: "src/auth.ts",
          content: "export function verifyJwt(token: string) { return token.startsWith('eyJ'); }",
        },
        {
          name: "README.md",
          content: "# Sample Repo\nHandles JWT authentication and MCP file sparks.",
        },
        {
          name: "package-lock.json",
          content: "{ \"lockfileVersion\": 3 }",
        },
      ],
    });

    expect(state.files).toHaveLength(2);
    expect(state.folderTree).toContain("src/");
    expect(state.folderTree).toContain("auth.ts");
    expect(state.folderTree).toContain("README.md");
    expect(state.folderTree).not.toContain("package-lock.json");

    const sparks = searchWorkingSparks("verifyJwt authentication", 3, "test-ws");
    expect(sparks.length).toBeGreaterThan(0);
    expect(sparks[0].chunk.fileName).toBe("src/auth.ts");

    const prompt = buildMcpHybridSystemInstruction({
      workspace: state,
      retrievals: sparks,
      mode: "dev",
      tone: "blunt",
    });
    expect(prompt).toContain("MCP FOLDER STRUCTURE");
    expect(prompt).toContain("src/auth.ts");
    expect(prompt).toContain("MCP RETRIEVED WORKING SPARKS");
  });

  it("reads registered file content via readFileContentTool and blocks path traversal", () => {
    registerUploadedWorkspace({
      workspaceId: "test-ws",
      sourceName: "sparks",
      files: [{ name: "notes/spec.md", content: "MCP Working Sparks Specification v1" }],
    });

    const readRes = readFileContentTool("notes/spec.md", "test-ws");
    expect(readRes.source).toBe("sparks");
    expect(readRes.content).toContain("Working Sparks Specification");

    expect(() => readFolderStructureTool("../../../../etc", { register: false, workspaceId: "test-ws" })).toThrow(
      /Access denied/i
    );
    expect(() => readFileContentTool("../../../../etc/passwd", "test-ws")).toThrow(/Access denied/i);
  });

  it("scans real workspace subdirectory via readFolderStructureTool", () => {
    const { tree, workspace } = readFolderStructureTool("mcp_server", {
      register: true,
      workspaceId: "test-ws",
    });

    expect(tree).toContain("filesystem_mcp.py");
    expect(tree).toContain("hybrid_wrapper.py");
    expect(workspace?.files.length).toBeGreaterThanOrEqual(2);
  });

  describe("Express HTTP API Integration", () => {
    let server: Server;
    let baseUrl: string;
    const prevKey = process.env.GEMINI_API_KEY;

    beforeEach(async () => {
      delete process.env.GEMINI_API_KEY;
      const app = await createAppServer({ attachVite: false });
      await new Promise<void>((resolve) => {
        server = app.listen(0, "127.0.0.1", () => {
          const addr = server.address() as AddressInfo;
          baseUrl = `http://127.0.0.1:${addr.port}`;
          resolve();
        });
      });
    });

    afterEach(async () => {
      if (prevKey !== undefined) process.env.GEMINI_API_KEY = prevKey;
      else delete process.env.GEMINI_API_KEY;
      await new Promise<void>((resolve) => server.close(() => resolve()));
    });

    it("serves /api/mcp/status, registers sparks, reads folder structure, and reports missing GEMINI_API_KEY cleanly", async () => {
      const statusResp = await fetch(`${baseUrl}/api/mcp/status`);
      expect(statusResp.status).toBe(200);
      const statusJson = (await statusResp.json()) as {
        online: boolean;
        mcpServer: string;
        geminiConfigured: boolean;
        geminiModel: string;
      };
      expect(statusJson.online).toBe(true);
      expect(statusJson.mcpServer).toBe("LocalFileServer");
      expect(statusJson.geminiModel).toBe("gemini-4-hydrogen");
      expect(statusJson.geminiConfigured).toBe(false);

      const regResp = await fetch(`${baseUrl}/api/mcp/register`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          sourceName: "app.zip",
          files: [{ name: "src/main.ts", content: "console.log('MCP + Gemini Ready');" }],
        }),
      });
      expect(regResp.status).toBe(200);
      const regJson = (await regResp.json()) as { ok: boolean; chunkCount: number; folderTree: string };
      expect(regJson.ok).toBe(true);
      expect(regJson.chunkCount).toBe(1);
      expect(regJson.folderTree).toContain("main.ts");

      const scanResp = await fetch(`${baseUrl}/api/mcp/tools/read_folder_structure`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path: "mcp_server", register: false }),
      });
      expect(scanResp.status).toBe(200);
      const scanJson = (await scanResp.json()) as { ok: boolean; tree: string };
      expect(scanJson.ok).toBe(true);
      expect(scanJson.tree).toContain("filesystem_mcp.py");

      const hybridResp = await fetch(`${baseUrl}/api/gemini/hybrid`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ query: "Explain main.ts" }),
      });
      expect(hybridResp.status).toBe(503);
      const errRaw = await hybridResp.text();
      const banner = parseChatErrorResponse(hybridResp.status, errRaw, "Explain main.ts");
      expect(banner.message).toContain("GEMINI_API_KEY");
    });
  });
});
