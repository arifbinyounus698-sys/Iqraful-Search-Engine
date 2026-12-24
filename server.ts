import "dotenv/config";
import http from "http";
import express from "express";
import path from "path";
import fs from "fs";
import { createApp } from "./server/app.ts";
import { attachGeminiLiveServer } from "./server/lib/liveVoice.ts";

const app = createApp();

// ---------------------------------------------------------------------------
// Frontend Hosting (Vite dev middleware or built dist/)
// Anonymous Global Chat uses Supabase Realtime Broadcast + /api/chat/* serverless routes.
// Gemini Live API voice conversations stream over /ws/live when running the Node server.
// ---------------------------------------------------------------------------
async function startServer() {
  const port = Number(process.env.PORT ?? 3000);
  const isProd = process.env.NODE_ENV === "production";

  if (!isProd) {
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(process.cwd(), "dist");
    if (fs.existsSync(distPath)) {
      app.use(
        "/assets",
        express.static(path.join(distPath, "assets"), {
          maxAge: "1y",
          immutable: true,
        })
      );
      app.use(
        express.static(distPath, {
          index: false,
          maxAge: "1h",
        })
      );
      app.get("*", (req, res) => {
        if (req.path.startsWith("/api/")) {
          return res.status(404).json({ error: "API route not found." });
        }
        res.setHeader("Cache-Control", "no-cache, must-revalidate");
        res.sendFile(path.join(distPath, "index.html"));
      });
    }
  }

  const httpServer = http.createServer(app);
  attachGeminiLiveServer(httpServer);
  httpServer.listen(port, "0.0.0.0", () => {
    console.log(`Iqraful server running on http://localhost:${port}`);
  });
}

startServer().catch((err) => {
  console.error("Failed to start server:", err);
  process.exit(1);
});
