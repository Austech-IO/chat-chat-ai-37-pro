import { describe, it, expect } from "vitest";
import {
  chunkText,
  isAllowedFile,
  cosineSimilarity,
  buildRagSystemPrompt,
  type RetrievalResult,
} from "@/lib/localRag";

describe("Local RAG Pipeline Utilities", () => {
  describe("chunkText", () => {
    it("returns empty array for empty string", () => {
      expect(chunkText("")).toEqual([]);
      expect(chunkText("   \n\n  ")).toEqual([]);
    });

    it("returns a single chunk if text is smaller than chunkSize", () => {
      const text = "This is a concise software engineering architectural document.";
      const chunks = chunkText(text, 500, 50);
      expect(chunks).toHaveLength(1);
      expect(chunks[0]).toBe(text);
    });

    it("breaks large documents into chunks within 500-800 character window with overlap", () => {
      const paragraph =
        "The Austech AI pipeline integrates local embeddings with Ollama.\n" +
        "It supports nomic-embed-text for vector similarity and qwen2.5-coder for generation.\n";
      const repeatedText = paragraph.repeat(25); // ~3750 characters

      const chunks = chunkText(repeatedText, 600, 100);
      expect(chunks.length).toBeGreaterThan(3);

      for (const chunk of chunks) {
        expect(chunk.length).toBeGreaterThan(20);
        expect(chunk.length).toBeLessThanOrEqual(850);
      }
    });

    it("breaks on natural paragraph boundaries when possible", () => {
      const part1 = "First comprehensive architecture section with detailed explanations.".repeat(5);
      const part2 = "Second section with database schemas and vector indices.".repeat(5);
      const full = `${part1}\n\n${part2}`;

      const chunks = chunkText(full, 400, 50);
      expect(chunks.length).toBeGreaterThan(1);
    });
  });

  describe("isAllowedFile", () => {
    it("allows standard source code and documentation files", () => {
      expect(isAllowedFile("src/App.tsx")).toBe(true);
      expect(isAllowedFile("components/Button.jsx")).toBe(true);
      expect(isAllowedFile("index.js")).toBe(true);
      expect(isAllowedFile("types.ts")).toBe(true);
      expect(isAllowedFile("README.md")).toBe(true);
      expect(isAllowedFile("config.json")).toBe(true);
      expect(isAllowedFile("document.pdf")).toBe(true);
      expect(isAllowedFile("notes.txt")).toBe(true);
      expect(isAllowedFile(".env.example")).toBe(true);
    });

    it("filters out node_modules and dependencies", () => {
      expect(isAllowedFile("node_modules/react/index.js")).toBe(false);
      expect(isAllowedFile("my-project/node_modules/lodash/package.json")).toBe(false);
    });

    it("filters out lock files and build output", () => {
      expect(isAllowedFile("package-lock.json")).toBe(false);
      expect(isAllowedFile("yarn.lock")).toBe(false);
      expect(isAllowedFile("pnpm-lock.yaml")).toBe(false);
      expect(isAllowedFile("bun.lockb")).toBe(false);
      expect(isAllowedFile("dist/bundle.js")).toBe(false);
      expect(isAllowedFile("build/index.html")).toBe(false);
      expect(isAllowedFile(".next/server.js")).toBe(false);
    });

    it("filters out binary and media files", () => {
      expect(isAllowedFile("assets/logo.png")).toBe(false);
      expect(isAllowedFile("photo.jpeg")).toBe(false);
      expect(isAllowedFile("archive.zip")).toBe(false);
      expect(isAllowedFile("binary.exe")).toBe(false);
      expect(isAllowedFile("module.pyc")).toBe(false);
    });

    it("filters out hidden files and git directories", () => {
      expect(isAllowedFile(".DS_Store")).toBe(false);
      expect(isAllowedFile(".git/config")).toBe(false);
      expect(isAllowedFile(".env")).toBe(false);
      expect(isAllowedFile(".env.local")).toBe(false);
    });
  });

  describe("cosineSimilarity", () => {
    it("calculates 1.0 for identical vectors", () => {
      const v = [0.2, 0.5, 0.8, -0.3];
      expect(cosineSimilarity(v, v)).toBeCloseTo(1.0, 5);
    });

    it("calculates 0.0 for orthogonal vectors", () => {
      const v1 = [1, 0, 0];
      const v2 = [0, 1, 0];
      expect(cosineSimilarity(v1, v2)).toBeCloseTo(0.0, 5);
    });

    it("calculates -1.0 for diametrically opposed vectors", () => {
      const v1 = [1, 2, 3];
      const v2 = [-1, -2, -3];
      expect(cosineSimilarity(v1, v2)).toBeCloseTo(-1.0, 5);
    });

    it("handles zero vectors and mismatched dimensions gracefully", () => {
      expect(cosineSimilarity([0, 0], [0, 0])).toBe(0);
      expect(cosineSimilarity([1, 2], [1, 2, 3])).toBe(0);
      expect(cosineSimilarity([], [])).toBe(0);
    });
  });

  describe("buildRagSystemPrompt", () => {
    it("injects retrieved chunks into strict system prompt", () => {
      const mockRetrievals: RetrievalResult[] = [
        {
          chunk: {
            id: "chk-1",
            fileName: "server.ts",
            fileType: "ts",
            chunkIndex: 1,
            totalChunks: 2,
            text: "export const PORT = 3000;\napp.listen(PORT);",
            charCount: 42,
          },
          similarity: 0.94,
        },
        {
          chunk: {
            id: "chk-2",
            fileName: "client.ts",
            fileType: "ts",
            chunkIndex: 1,
            totalChunks: 1,
            text: "export const API_BASE = 'http://localhost:3000';",
            charCount: 48,
          },
          similarity: 0.87,
        },
      ];

      const prompt = buildRagSystemPrompt(mockRetrievals);
      expect(prompt).toContain("server.ts");
      expect(prompt).toContain("client.ts");
      expect(prompt).toContain("94.0%");
      expect(prompt).toContain("87.0%");
      expect(prompt).toContain("--- RETRIEVED CONTEXT START ---");
      expect(prompt).toContain("--- RETRIEVED CONTEXT END ---");
    });

    it("returns default assistant prompt when no retrievals exist", () => {
      const prompt = buildRagSystemPrompt([]);
      expect(prompt).toContain("expert full-stack AI engineer");
    });
  });
});
