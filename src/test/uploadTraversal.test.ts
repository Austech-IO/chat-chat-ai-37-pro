import { describe, it, expect } from "vitest";
import JSZip from "jszip";
import {
  collectFilesFromDataTransfer,
  collectFilesFromFileList,
  getKnowledgeMimeType,
  inferUploadSourceName,
  prepareKnowledgeUploads,
  sanitizeDocumentName,
  type FileSystemDirectoryEntryLike,
  type FileSystemEntryLike,
  type FileSystemFileEntryLike,
} from "@/lib/uploadTraversal";
import { extractAndChunkFiles, isAllowedFile } from "@/lib/localRag";

function makeMockFileEntry(name: string, fullPath: string, content: string, type = "text/plain"): FileSystemFileEntryLike {
  const file = new File([content], name, { type });
  return {
    isFile: true,
    isDirectory: false,
    name,
    fullPath,
    file: (cb) => cb(file),
  };
}

function makeMockDirEntry(
  name: string,
  fullPath: string,
  batches: FileSystemEntryLike[][]
): FileSystemDirectoryEntryLike {
  let idx = 0;
  return {
    isFile: false,
    isDirectory: true,
    name,
    fullPath,
    createReader: () => ({
      readEntries: (cb) => {
        const next = batches[idx] ?? [];
        idx++;
        cb(next);
      },
    }),
  };
}

describe("File & Folder Upload Traversal and Validation", () => {
  it("recursively collects nested files and multi-batch directory reads from DataTransfer", async () => {
    const subDir = makeMockDirEntry("src", "/my-app/src", [
      [makeMockFileEntry("App.tsx", "/my-app/src/App.tsx", "export function App() { return null; }")],
      [],
    ]);
    const rootDir = makeMockDirEntry("my-app", "/my-app", [
      [makeMockFileEntry("README.md", "/my-app/README.md", "# My App Documentation")],
      [subDir], // second readEntries batch (mimics >100 entry pagination)
      [],
    ]);

    const fakeDataTransfer = {
      items: [
        {
          kind: "file",
          webkitGetAsEntry: () => rootDir,
          getAsFile: () => null,
        },
      ],
      files: [],
    } as unknown as DataTransfer;

    const collected = await collectFilesFromDataTransfer(fakeDataTransfer);
    expect(collected).toHaveLength(2);
    expect(collected.map((c) => c.relativePath)).toEqual([
      "my-app/README.md",
      "my-app/src/App.tsx",
    ]);
    expect(inferUploadSourceName(collected)).toBe("my-app/ (2 files)");
  });

  it("collects webkitRelativePath when provided via folder input FileList", () => {
    const file = new File(["const x = 1;"], "index.ts", { type: "video/mp2t" });
    Object.defineProperty(file, "webkitRelativePath", {
      value: "project/src/index.ts",
    });

    const collected = collectFilesFromFileList([file]);
    expect(collected).toHaveLength(1);
    expect(collected[0].relativePath).toBe("project/src/index.ts");
  });

  it("normalizes browser misclassified TypeScript MIME types and sanitizes document names", () => {
    const tsFile = new File(["export const a = 1;"], "main.ts", { type: "video/mp2t" });
    expect(getKnowledgeMimeType(tsFile, "src/main.ts")).toBe("text/plain;charset=utf-8");

    const pdfFile = new File([new Uint8Array([0x25, 0x50, 0x44, 0x46])], "spec.pdf", {
      type: "application/octet-stream",
    });
    expect(getKnowledgeMimeType(pdfFile, "docs/spec.pdf")).toBe("application/pdf");

    expect(sanitizeDocumentName("../docs/architecture #1?.md")).toBe("docs/architecture _1_.md");
  });

  it("expands .zip archives while preserving PDF binary payloads and filtering ignored repo artifacts", async () => {
    const zip = new JSZip();
    zip.file("project/README.md", "# Project Architecture Overview\nDetails here.");
    zip.file("project/src/utils.ts", "export const add = (a: number, b: number) => a + b;");
    zip.file("project/node_modules/pkg/index.js", "ignored module");
    zip.file("project/.git/HEAD", "ref: refs/heads/main");
    zip.file("project/docs/manual.pdf", new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31]));

    const zipBytes = await zip.generateAsync({ type: "uint8array" });
    const zipFile = new File([zipBytes], "project.zip", { type: "application/zip" });

    const prepared = await prepareKnowledgeUploads([
      { file: zipFile, relativePath: "project.zip" },
    ]);

    expect(prepared.zipArchivesExpanded).toBe(1);
    expect(prepared.skippedIgnored).toBe(2);
    expect(prepared.filesToUpload.map((f) => f.relativePath)).toEqual([
      "project/README.md",
      "project/src/utils.ts",
      "project/docs/manual.pdf",
    ]);

    const pdfEntry = prepared.filesToUpload.find((f) => f.relativePath.endsWith(".pdf"));
    expect(pdfEntry?.file.type).toBe("application/pdf");
    const pdfBuf = await new Promise<Uint8Array>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(new Uint8Array(reader.result as ArrayBuffer));
      reader.onerror = () => reject(reader.error);
      reader.readAsArrayBuffer(pdfEntry!.file);
    });
    expect(Array.from(pdfBuf)).toEqual([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31]);
  });

  it("extracts and chunks multi-file folder uploads including csv, markdown, extensionless README, and skips node_modules", async () => {
    expect(isAllowedFile("docs/data.csv")).toBe(true);
    expect(isAllowedFile("my-app/README")).toBe(true);

    const files = [
      {
        file: new File(["# Architecture\nFull stack overview for retrieval testing."], "README.md"),
        relativePath: "my-repo/README.md",
      },
      {
        file: new File(["col1,col2\nval1,val2\nalpha,beta"], "metrics.csv"),
        relativePath: "my-repo/data/metrics.csv",
      },
      {
        file: new File(["module.exports = {};"], "index.js"),
        relativePath: "my-repo/node_modules/dep/index.js",
      },
      {
        file: new File(["short note"], "tiny.txt"),
        relativePath: "my-repo/tiny.txt",
      },
    ];

    const result = await extractAndChunkFiles(files);
    expect(result.sourceName).toBe("my-repo/ (3 files)");
    expect(result.files.map((f) => f.name)).toEqual([
      "my-repo/README.md",
      "my-repo/data/metrics.csv",
      "my-repo/tiny.txt",
    ]);
    expect(result.chunks.length).toBeGreaterThanOrEqual(3);
  });
});
