import { beforeAll, describe, it, expect, vi } from "vitest";
import request from "supertest";
import { execFileSync, execSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type { Express } from "express";
import { toApiUrl } from "../vercel.js";
import {
  REPO_ROOT,
  SNAPSHOT_PATH,
  resolveFromRepoRoot,
} from "../config/constants.js";
import {
  createRepository,
  SnapshotRepository,
} from "../repositories/index.js";

const ROOT = path.resolve(import.meta.dirname, "..", "..", "..", "..");
const API_ENTRY = path.join(ROOT, "api", "index.js");
const API_DIST_ENTRY = path.join(ROOT, "apps", "api", "dist", "app.js");
const SHARED_DIST_ENTRY = path.join(
  ROOT,
  "packages",
  "shared",
  "dist",
  "index.js",
);

function ensureBuildOutputs(): void {
  if (fs.existsSync(API_DIST_ENTRY) && fs.existsSync(SHARED_DIST_ENTRY)) {
    return;
  }
  execSync(
    "pnpm --filter @danaterbuka/shared build && pnpm --filter @danaterbuka/api build",
    { cwd: ROOT, stdio: "pipe" },
  );
}

let vercelHandler: Express;

beforeAll(async () => {
  ensureBuildOutputs();
  const mod = (await import(pathToFileURL(API_ENTRY).href)) as {
    default: Express;
  };
  vercelHandler = mod.default;
}, 120000);

interface VercelConfig {
  framework: null;
  installCommand: string;
  buildCommand: string;
  outputDirectory: string;
  rewrites: Array<{ source: string; destination: string }>;
  headers: Array<{
    source: string;
    headers: Array<{ key: string; value: string }>;
  }>;
  functions: Record<string, { includeFiles?: unknown }>;
}

const vercelConfig = JSON.parse(
  fs.readFileSync(path.join(ROOT, "vercel.json"), "utf-8"),
) as VercelConfig;

function headerValue(source: string, key: string): string | undefined {
  const entry = vercelConfig.headers.find((item) => item.source === source);
  return entry?.headers.find((item) => item.key === key)?.value;
}

describe("Vercel function entry (api/index.js)", () => {
  it("answers /api/health through the exported handler", async () => {
    const res = await request(vercelHandler).get("/api/health");

    expect(res.status).toBe(200);
    expect(res.body.status).toBe("ok");
  });

  it("answers /api/meta through the exported handler", async () => {
    const res = await request(vercelHandler).get("/api/meta");

    expect(res.status).toBe(200);
    expect(res.body.meta).toBeDefined();
    expect(res.body.data.regions.length).toBeGreaterThan(0);
  });

  it("restores the /api prefix when Vercel hands over a rewritten URL", async () => {
    const health = await request(vercelHandler).get("/health");
    expect(health.status).toBe(200);
    expect(health.body.status).toBe("ok");

    const meta = await request(vercelHandler).get("/meta");
    expect(meta.status).toBe(200);
    expect(meta.body.data).toBeDefined();

    const summary = await request(vercelHandler)
      .get("/budget/summary")
      .query({ region: "provinsi-nusa-utara", year: 2024 });
    expect(summary.status).toBe(200);
    expect(summary.body.data.totalPagu).toBe(2_400_000_000_000);
  });

  it("does not call listen() and exports a single Express app", () => {
    expect(typeof vercelHandler).toBe("function");
  });

  it("normalises catch-all path params and keeps original query strings", () => {
    expect(toApiUrl("/", ["health"])).toBe("/api/health");
    expect(toApiUrl("/api", ["meta"])).toBe("/api/meta");
    expect(toApiUrl("/api", ["budget", "summary"])).toBe(
      "/api/budget/summary",
    );
    expect(toApiUrl("/api?path=health&year=2024", ["health"])).toBe(
      "/api/health?year=2024",
    );
    expect(toApiUrl("/api/budget/summary?year=2024")).toBe(
      "/api/budget/summary?year=2024",
    );
    expect(toApiUrl("/api/meta")).toBe("/api/meta");
  });

  it("resolves the snapshot from a repository-relative path", () => {
    expect(path.isAbsolute(REPO_ROOT)).toBe(true);
    expect(fs.existsSync(path.join(REPO_ROOT, "package.json"))).toBe(true);
    expect(SNAPSHOT_PATH).toBe(
      resolveFromRepoRoot(path.join("data", "processed", "snapshot.v1.json")),
    );

    const relativeSnapshot = path.relative(REPO_ROOT, SNAPSHOT_PATH);
    const repository = new SnapshotRepository(
      resolveFromRepoRoot(relativeSnapshot),
    );

    expect(repository.getMeta().recordCount).toBeGreaterThan(0);
    expect(repository.listRegions().length).toBeGreaterThan(0);
  });

  it("loads the snapshot from the module location regardless of process.cwd()", () => {
    const tempDir = fs.mkdtempSync(
      path.join(os.tmpdir(), "danaterbuka-cwd-"),
    );
    const constantsUrl = pathToFileURL(
      path.join(ROOT, "apps", "api", "dist", "config", "constants.js"),
    ).href;
    const script = [
      `import { REPO_ROOT, SNAPSHOT_PATH, FIXTURES_DIR, REFERENCE_DIR } from ${JSON.stringify(constantsUrl)};`,
      "console.log(JSON.stringify({ REPO_ROOT, SNAPSHOT_PATH, FIXTURES_DIR, REFERENCE_DIR }));",
    ].join(" ");

    try {
      const raw = execFileSync(
        process.execPath,
        ["--input-type=module", "-e", script],
        { cwd: tempDir, encoding: "utf-8" },
      );
      const loaded = JSON.parse(raw) as {
        REPO_ROOT: string;
        SNAPSHOT_PATH: string;
        FIXTURES_DIR: string;
        REFERENCE_DIR: string;
      };

      expect(path.resolve(loaded.REPO_ROOT)).toBe(path.resolve(ROOT));
      expect(path.resolve(loaded.SNAPSHOT_PATH)).toBe(
        path.resolve(SNAPSHOT_PATH),
      );
      expect(fs.existsSync(loaded.SNAPSHOT_PATH)).toBe(true);
      expect(fs.existsSync(loaded.REFERENCE_DIR)).toBe(true);
      expect(fs.existsSync(loaded.FIXTURES_DIR)).toBe(true);
      expect(new SnapshotRepository(loaded.SNAPSHOT_PATH).getMeta().recordCount).toBeGreaterThan(0);
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("logs SNAPSHOT_INVALID and falls back to degraded fixtures when snapshot is missing", () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      const repo = createRepository({
        adapter: "snapshot",
        snapshotPath: path.join(ROOT, "data", "processed", "tidak-ada.json"),
        fixturesDir: path.join(ROOT, "data", "fixtures"),
      });

      expect(
        spy.mock.calls.some((args) =>
          args.some((arg) => String(arg).includes("SNAPSHOT_INVALID")),
        ),
      ).toBe(true);
      expect(repo.getMeta().isFixture).toBe(true);
      expect(repo.getMeta().dataStatus).toBe("degraded");
    } finally {
      spy.mockRestore();
    }
  });
});

describe("vercel.json configuration", () => {
  it("uses the pnpm frozen install, full build, and static web output", () => {
    expect(vercelConfig.framework).toBeNull();
    expect(vercelConfig.installCommand).toBe(
      "pnpm install --frozen-lockfile",
    );
    expect(vercelConfig.buildCommand).toBe("pnpm build");
    expect(vercelConfig.outputDirectory).toBe("apps/web/dist");
  });

  it("rewrites /api to the single function and non-static routes to index.html", () => {
    expect(vercelConfig.rewrites[0]).toEqual({
      source: "/api/(.*)",
      destination: "/api",
    });

    const spaRewrite = vercelConfig.rewrites[1];
    expect(spaRewrite.destination).toBe("/index.html");
    expect(spaRewrite.source).toContain("(?!");
    expect(spaRewrite.source).toContain("api/");
    expect(spaRewrite.source).toContain("assets/");
    expect(spaRewrite.source).toContain("robots\\.txt");
    expect(spaRewrite.source).toContain("sitemap\\.xml");
    expect(spaRewrite.source).toContain("favicon\\.svg");
  });

  it("declares one api/index.js function with includeFiles as a single string", () => {
    const entries = Object.entries(vercelConfig.functions);
    expect(entries).toHaveLength(1);
    expect(entries[0][0]).toBe("api/index.js");

    const includeFiles = entries[0][1].includeFiles;
    expect(typeof includeFiles).toBe("string");
    const pattern = includeFiles as string;
    expect(pattern).toContain("data/processed/**");
    expect(pattern).toContain("data/reference/**");
    expect(pattern).toContain("apps/api/dist/**");
    expect(pattern).toContain("packages/shared/dist/**");

    const globSync = (
      fs as unknown as {
        globSync?: (pattern: string, options?: { cwd?: string }) => string[];
      }
    ).globSync;
    if (typeof globSync === "function") {
      const matches = globSync(pattern, { cwd: ROOT }).map((file) =>
        file.split(path.sep).join("/"),
      );
      expect(matches).toContain("data/processed/snapshot.v1.json");
      expect(matches).toContain("data/reference/regions.json");
      expect(matches).toContain("apps/api/dist/app.js");
      expect(matches).toContain("packages/shared/dist/index.js");
    }
  });

  it("sets long-lived asset caching, no-cache HTML, and helmet-equivalent security headers", () => {
    expect(headerValue("/assets/(.*)", "Cache-Control")).toBe(
      "public, max-age=31536000, immutable",
    );
    expect(headerValue("/index.html", "Cache-Control")).toBe("no-cache");
    expect(headerValue("/", "Cache-Control")).toBe("no-cache");

    const csp = headerValue("/(.*)", "Content-Security-Policy") ?? "";
    for (const directive of [
      "default-src 'self'",
      "script-src 'self'",
      "style-src 'self' 'unsafe-inline'",
      "img-src 'self' data:",
      "connect-src 'self'",
      "font-src 'self'",
      "object-src 'none'",
      "frame-ancestors 'none'",
      "base-uri 'self'",
      "form-action 'self'",
    ]) {
      expect(csp).toContain(directive);
    }
    expect(csp).not.toContain("upgrade-insecure-requests");
    expect(headerValue("/(.*)", "Referrer-Policy")).toBe(
      "strict-origin-when-cross-origin",
    );
    expect(headerValue("/(.*)", "X-Content-Type-Options")).toBe("nosniff");
  });

  it("allows the built app under the CDN CSP (self-hosted font, inline styles, favicon)", async () => {
    const csp = headerValue("/(.*)", "Content-Security-Policy") ?? "";
    expect(csp).toContain("style-src 'self' 'unsafe-inline'");
    expect(csp).toContain("font-src 'self'");
    expect(csp).toContain("img-src 'self' data:");

    const sourceIndex = fs.readFileSync(
      path.join(ROOT, "apps", "web", "index.html"),
      "utf-8",
    );
    const scriptTags = sourceIndex.match(/<script\b[^>]*>/gi) ?? [];
    for (const tag of scriptTags) {
      expect(tag).toMatch(/\bsrc=/i);
    }
    expect(sourceIndex).toContain("/favicon.svg");

    const distIndexPath = path.join(ROOT, "apps", "web", "dist", "index.html");
    if (fs.existsSync(distIndexPath)) {
      const distIndex = fs.readFileSync(distIndexPath, "utf-8");
      const distScripts = distIndex.match(/<script\b[^>]*>/gi) ?? [];
      for (const tag of distScripts) {
        expect(tag).toMatch(/\bsrc="\/assets\//i);
      }
      expect(distIndex).not.toMatch(/(?:src|href)="https?:\/\//i);
      expect(distIndex).toContain('href="/favicon.svg"');
    }

    const distAssets = path.join(ROOT, "apps", "web", "dist", "assets");
    if (fs.existsSync(distAssets)) {
      const files = fs.readdirSync(distAssets);
      expect(files.some((file) => file.endsWith(".woff2"))).toBe(true);
      const cssFile = files.find((file) => file.endsWith(".css"));
      if (cssFile) {
        const css = fs.readFileSync(path.join(distAssets, cssFile), "utf-8");
        expect(css).toContain("@font-face");
        expect(css).not.toMatch(/url\(["']?https?:\/\//i);
      }
    }
  });
});
