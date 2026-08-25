import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const SQLCL_PATH =
  process.env.SQLCL_PATH ||
  "C:/Users/johnk/AppData/Local/Microsoft/WinGet/Packages/Oracle.SQLcl_Microsoft.Winget.Source_8wekyb3d8bbwe/sqlcl/bin/sql.exe";

const JAVA_HOME = process.env.JAVA_HOME || "C:/Program Files/Java/jdk-21.0.11";

let client;
let transport;

/** Start SQLcl MCP server and connect as MCP client */
export async function initMcpClient() {
  transport = new StdioClientTransport({
    command: SQLCL_PATH,
    args: ["-thin", "-mcp"],
    env: { ...process.env, JAVA_HOME },
  });

  client = new Client({
    name: "apex-mcp-demo",
    version: "1.0.0",
  });

  await client.connect(transport);
  console.log("MCP client connected to SQLcl");

  // Auto-connect to the saved Oracle ADB connection
  const connName = process.env.DB_CONNECTION_NAME || "demo_adb";
  console.log(`Connecting to saved database: ${connName}`);

  // ADB may need to wake up from auto-stop — allow up to 3 minutes
  const connectResult = await client.callTool(
    {
      name: "connect",
      arguments: {
        connection_name: connName,
        mcp_client: "apex-mcp-demo",
        model: "claude-sonnet-4-6",
      },
    },
    undefined,
    { timeout: 180_000 },
  );
  console.log("DB connection result:", JSON.stringify(connectResult.content, null, 2));

  // Switch to WKSP_LEPPARD schema (demo_adb connects as ADMIN)
  const schema = process.env.DB_SCHEMA || "WKSP_LEPPARD";
  console.log(`Switching to schema: ${schema}`);
  const schemaResult = await client.callTool({
    name: "run-sql",
    arguments: {
      sql: `ALTER SESSION SET CURRENT_SCHEMA = ${schema}`,
      mcp_client: "apex-mcp-demo",
      model: "claude-sonnet-4-6",
    },
  });
  console.log("Schema switch result:", JSON.stringify(schemaResult.content, null, 2));
}

/** List available MCP tools from SQLcl */
export async function listTools() {
  const result = await client.listTools();
  return result.tools;
}

/** Call an MCP tool on the SQLcl server */
export async function callTool(name, args) {
  // Inject audit params into every tool call
  const enrichedArgs = {
    ...args,
    mcp_client: "apex-mcp-demo",
    model: "claude-sonnet-4-6",
  };

  const result = await client.callTool({
    name,
    arguments: enrichedArgs,
  });

  return result;
}

/** Convert SQLcl MCP tools to Anthropic tool format */
export function toAnthropicTools(mcpTools) {
  return mcpTools.map((tool) => ({
    name: tool.name,
    description: tool.description,
    input_schema: tool.inputSchema,
  }));
}

/** Shut down MCP client and SQLcl process */
export async function closeMcpClient() {
  if (client) {
    await client.close();
  }
  if (transport) {
    await transport.close();
  }
}
