import { createPortal } from "./adapter.js";

export function mountPilot(authorize, provider, handleOtherRequest) {
  const portal = createPortal({
    authorize,
    provider,
    database: process.env.KPTV_PORTAL_DB,
    origin: process.env.KPTV_PORTAL_ORIGIN
  });

  return {
    async route(req, res) {
      try {
        if (await portal.handle(req, res)) return;
        return await handleOtherRequest(req, res);
      } catch {
        if (res.headersSent) return res.destroy();
        res.writeHead(503, {
          "Content-Type": "application/json",
          "Cache-Control": "no-store"
        });
        res.end(JSON.stringify({ error: "Service unavailable" }));
      }
    },
    close: () => portal.close()
  };
}
