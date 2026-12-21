import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import fs from "node:fs";
import path from "node:path";

const PLACEHOLDER_DOMAIN = "https://danaterbuka.example";

function applyProductionDomainToSeoFiles(): void {
  const domain = (process.env.DOMAIN_PRODUKSI ?? "").trim().replace(/\/+$/, "");
  if (!domain) return;

  const publicDir = path.resolve(__dirname, "./public");
  const sitemapPath = path.join(publicDir, "sitemap.xml");
  const robotsPath = path.join(publicDir, "robots.txt");

  if (fs.existsSync(sitemapPath)) {
    const sitemap = fs.readFileSync(sitemapPath, "utf-8");
    const next = sitemap
      .replace(/<!--[\s\S]*?-->\s*/g, "")
      .replaceAll(PLACEHOLDER_DOMAIN, domain);
    fs.writeFileSync(sitemapPath, next, "utf-8");
  }

  if (fs.existsSync(robotsPath)) {
    const robots = fs.readFileSync(robotsPath, "utf-8");
    const next = robots.replaceAll(PLACEHOLDER_DOMAIN, domain);
    fs.writeFileSync(robotsPath, next, "utf-8");
  }
}

export default defineConfig(({ command }) => {
  // DOMAIN_PRODUKSI is applied only at build time; an empty value leaves the
  // placeholder files in apps/web/public untouched.
  if (command === "build") {
    applyProductionDomainToSeoFiles();
  }

  return {
    plugins: [react()],
    resolve: {
      alias: {
        "@": path.resolve(__dirname, "./src"),
      },
    },
    server: {
      port: 5173,
      proxy: {
        "/api": {
          target: "http://localhost:3001",
          changeOrigin: true,
        },
      },
    },
    build: {
      target: "es2020",
      sourcemap: true,
      rollupOptions: {
        output: {
          manualChunks: {
            charts: ["recharts"],
          },
        },
      },
    },
  };
});
