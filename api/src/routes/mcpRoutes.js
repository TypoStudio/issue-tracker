// MCP HTTP transport route — POST /api/mcp (JSON-RPC 2.0).
//
// Exposes MCP server within the site API. Auth is Authorization: Bearer <itk_...|JWT> —
// apiClient reuses the same token when making self-loop calls back to the API
// (bearer validation is handled by authMiddleware on the other routes the self-loop passes through).

const express = require("express");
const { handleMcpRequest } = require("../mcp/rpcHandler");

const router = express.Router();

// MCP Streamable HTTP: this endpoint does not offer a server→client SSE stream.
// Per the spec, GET must then answer 405 Method Not Allowed — strict clients such as Claude try
// to open a notification stream with GET right after initialize, and receiving 200 JSON instead
// breaks the connection.
router.get("/", (req, res) => {
  res.status(405).set("Allow", "POST").json({
    jsonrpc: "2.0", id: null,
    error: { code: -32000, message: "Method Not Allowed: this MCP endpoint does not offer an SSE stream" },
  });
});

router.post("/", handleMcpRequest);

module.exports = router;
