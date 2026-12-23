import serverless from "serverless-http";
import app from "../../dist-server/app.js";

const wrapped = serverless(app);

// Normalize Netlify function rewrite paths so Express always receives /api/...
export const handler = async (event, context) => {
  const normalizedEvent = { ...event };
  if (typeof normalizedEvent.path === "string" && normalizedEvent.path.startsWith("/.netlify/functions/api")) {
    normalizedEvent.path = normalizedEvent.path.replace(/^\/\.netlify\/functions\/api/, "/api") || "/api";
  }
  if (typeof normalizedEvent.rawUrl === "string") {
    normalizedEvent.rawUrl = normalizedEvent.rawUrl.replace("/.netlify/functions/api", "/api");
  }
  return wrapped(normalizedEvent, context);
};
