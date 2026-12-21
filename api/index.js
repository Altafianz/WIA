// Vercel Function entry point. Vercel serves apps/web/dist from the static CDN
// and invokes this single Express app for every rewritten /api request.
// `apps/api/dist` is produced by `pnpm build` before Vercel bundles the function.
import { createApp } from "../apps/api/dist/app.js";

export default createApp({ normalizeVercelUrl: true });
