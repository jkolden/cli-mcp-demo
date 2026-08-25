import express from "express";
import { fileURLToPath } from "url";
import { dirname, join } from "path";
import { initMcpClient, closeMcpClient } from "./mcp-client.js";
import { handleChat } from "./chat.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const app = express();

// CORS — needed when APEX calls from a different origin
app.use((req, res, next) => {
  res.header("Access-Control-Allow-Origin", "*");
  res.header("Access-Control-Allow-Headers", "Content-Type");
  res.header("Access-Control-Allow-Methods", "POST, GET, OPTIONS");
  if (req.method === "OPTIONS") return res.sendStatus(204);
  next();
});

// Serve chat UI
app.use(express.static(join(__dirname, "public")));

// Parse JSON bodies (after static so it doesn't interfere)
app.use(express.json());

// Health check
app.get("/health", (req, res) => {
  res.json({ status: "ok", server: "apex-mcp-demo", version: "1.0.0" });
});

// Chat endpoint
app.post("/chat", async (req, res) => {
  try {
    const { message, history } = req.body;
    const result = await handleChat(message, history || []);
    res.json(result);
  } catch (error) {
    console.error("Chat error:", error);
    res.status(500).json({ error: "Failed to process chat request", detail: error.message });
  }
});

// Start
const PORT = process.env.PORT || 3000;

initMcpClient()
  .then(() => {
    app.listen(PORT, () => {
      console.log(`Server listening on http://localhost:${PORT}`);
      console.log(`Chat UI: http://localhost:${PORT}`);
      console.log(`Health: http://localhost:${PORT}/health`);
    });
  })
  .catch((err) => {
    console.error("Failed to initialize MCP client:", err);
    process.exit(1);
  });

// Graceful shutdown
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, async () => {
    console.log("Shutting down...");
    await closeMcpClient();
    process.exit(0);
  });
}
