import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import { consumeSseStream } from "@/lib/chatStream";
import { MediaAttachmentGallery } from "@/components/MediaAttachmentGallery";
import { StreamingMarkdown } from "@/components/StreamingMarkdown";
import type { MediaAttachment } from "@/types/media";

describe("Rich Media Streaming & Inline Chat Gallery UI", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("parses progressive SSE text tokens followed by event: media attachments cleanly", async () => {
    const encoder = new TextEncoder();
    const sseChunks = [
      'data: {"choices":[{"delta":{"content":"Here is the workspace "}}]}\n\n',
      'data: {"choices":[{"delta":{"content":"diagram."}}]}\n\n',
      'event: media\ndata: [{"type":"image","url":"/api/mcp/media?path=assets%2Farch.png","title":"arch.png","source":"mcp","mimeType":"image/png"}]\n\n',
      "data: [DONE]\n\n",
    ];

    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const c of sseChunks) {
          controller.enqueue(encoder.encode(c));
        }
        controller.close();
      },
    });

    const tokens: string[] = [];
    let attachedMedia: MediaAttachment[] = [];

    const result = await consumeSseStream(stream.getReader(), {
      onToken: (t) => tokens.push(t),
      onMedia: (m) => {
        attachedMedia = m;
      },
    });

    expect(result.receivedDone).toBe(true);
    expect(tokens.join("")).toBe("Here is the workspace diagram.");
    expect(attachedMedia).toHaveLength(1);
    expect(attachedMedia[0]).toMatchObject({
      type: "image",
      source: "mcp",
      title: "arch.png",
    });
  });

  it("renders lazy images with source badges, lightbox modal actions, native <video>, and sandboxed YouTube <iframe>", () => {
    const media: MediaAttachment[] = [
      {
        type: "image",
        url: "/api/media/generated/diag-1",
        title: "Microservices Diagram",
        source: "generated",
        mimeType: "image/png",
      },
      {
        type: "video",
        url: "/api/mcp/media?path=demos%2Fwalkthrough.mp4",
        title: "walkthrough.mp4",
        source: "mcp",
        thumbnailUrl: "/api/mcp/media?path=demos%2Fposter.jpg",
        mimeType: "video/mp4",
      },
      {
        type: "video",
        url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
        title: "Tutorial Video",
        source: "web",
      },
    ];

    render(
      <div>
        <StreamingMarkdown content="### Summary\nAttached visual resources below." isStreaming={false} />
        <MediaAttachmentGallery media={media} />
      </div>
    );

    expect(screen.getByText(/Attached visual resources below/)).toBeInTheDocument();

    // Image card checks
    const img = screen.getByRole("img", { name: "Microservices Diagram" }) as HTMLImageElement;
    expect(img).toHaveAttribute("loading", "lazy");
    expect(img.className).toContain("max-h-72");
    expect(screen.getByText("AI Generated")).toBeInTheDocument();

    // Open lightbox modal
    fireEvent.click(screen.getByRole("button", { name: /Open Microservices Diagram in lightbox/i }));
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Download/i })).toHaveAttribute(
      "href",
      "/api/media/generated/diag-1"
    );
    expect(screen.getByRole("link", { name: /Open tab/i })).toHaveAttribute(
      "href",
      "/api/media/generated/diag-1"
    );

    // Native <video> check
    const nativeVideo = document.querySelector("video");
    expect(nativeVideo).not.toBeNull();
    expect(nativeVideo).toHaveAttribute("controls");
    expect(nativeVideo).toHaveAttribute("preload", "metadata");
    expect(nativeVideo).toHaveAttribute("poster", "/api/mcp/media?path=demos%2Fposter.jpg");
    expect(screen.getByText("Local MCP")).toBeInTheDocument();

    // Sandboxed YouTube <iframe> check
    const iframe = document.querySelector("iframe");
    expect(iframe).not.toBeNull();
    expect(iframe).toHaveAttribute("src", "https://www.youtube.com/embed/dQw4w9WgXcQ");
    expect(iframe?.getAttribute("sandbox")).toContain("allow-scripts");
    expect(screen.getByText("Web")).toBeInTheDocument();
  });

  it("renders a graceful fallback card with title and external link when image or video triggers onError", () => {
    const media: MediaAttachment[] = [
      {
        type: "image",
        url: "https://broken.example.com/missing.jpg",
        title: "Broken External Photo",
        source: "web",
      },
      {
        type: "video",
        url: "https://broken.example.com/video.mp4",
        title: "Broken External Video",
        source: "web",
      },
    ];

    render(<MediaAttachmentGallery media={media} />);

    const img = screen.getByRole("img", { name: "Broken External Photo" });
    fireEvent.error(img);

    const video = document.querySelector("video")!;
    fireEvent.error(video);

    const fallbacks = screen.getAllByTestId("media-fallback-card");
    expect(fallbacks).toHaveLength(2);
    expect(screen.getByText("Broken External Photo")).toBeInTheDocument();
    expect(screen.getByText("Broken External Video")).toBeInTheDocument();

    const links = screen.getAllByRole("link", { name: /Open link/i });
    expect(links[0]).toHaveAttribute("href", "https://broken.example.com/missing.jpg");
    expect(links[1]).toHaveAttribute("href", "https://broken.example.com/video.mp4");
  });

  it("renders 'Generating image...' shimmer skeleton and Download, Copy Prompt, and Regenerate image card actions", async () => {
    const writeTextMock = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: writeTextMock },
    });

    const { rerender } = render(
      <MediaAttachmentGallery
        media={[]}
        isGeneratingImage={true}
        generatingPrompt="Cyberpunk glassmorphism dashboard"
      />
    );

    expect(screen.getByTestId("image-generation-skeleton")).toBeInTheDocument();
    expect(screen.getByText("Generating image...")).toBeInTheDocument();
    expect(screen.getByText("Cyberpunk glassmorphism dashboard")).toBeInTheDocument();

    const onRegenerate = vi.fn();
    const generatedMedia: MediaAttachment[] = [
      {
        type: "image",
        url: "/api/media/generated/ui-card-1",
        title: "Cyberpunk Dashboard",
        source: "generated",
        mimeType: "image/png",
        prompt: "Cyberpunk glassmorphism dashboard in 16:9",
        aspectRatio: "16:9",
      },
    ];

    rerender(
      <MediaAttachmentGallery
        media={generatedMedia}
        isGeneratingImage={false}
        onRegenerate={onRegenerate}
      />
    );

    expect(screen.queryByTestId("image-generation-skeleton")).not.toBeInTheDocument();

    // Download button triggers anchor click cleanly
    const downloadBtn = screen.getByRole("button", { name: /Download Cyberpunk Dashboard/i });
    expect(downloadBtn).toBeInTheDocument();
    fireEvent.click(downloadBtn);

    // Copy Prompt copies original prompt
    const copyBtn = screen.getByRole("button", { name: /Copy prompt for Cyberpunk Dashboard/i });
    fireEvent.click(copyBtn);
    expect(writeTextMock).toHaveBeenCalledWith("Cyberpunk glassmorphism dashboard in 16:9");

    // Regenerate invokes callback with item & index
    const regenBtn = screen.getByRole("button", { name: /Regenerate Cyberpunk Dashboard/i });
    fireEvent.click(regenBtn);
    expect(onRegenerate).toHaveBeenCalledWith(generatedMedia[0], 0);
  });
});
