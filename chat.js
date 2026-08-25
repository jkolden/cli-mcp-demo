import Anthropic from "@anthropic-ai/sdk";
import { listTools, callTool, toAnthropicTools } from "./mcp-client.js";

const anthropic = new Anthropic(); // reads ANTHROPIC_API_KEY from env

const SYSTEM_PROMPT = `You are an Oracle Database assistant in an Oracle APEX application. You query live data from an Oracle Autonomous Database.

IMPORTANT: Do NOT call schema-information or list-connections or explore the schema yourself. The schema is provided below. Do NOT use user_tables or any discovery queries. Just use run-sql with the schema information given here.

The database is already connected. Use ONLY the run-sql tool to answer questions.

=== SCHEMA (this is authoritative — trust it, do not verify) ===

TABLE: WKSP_LEPPARD.EMP (Employees — 14 rows)
  EMPNO    NUMBER       NOT NULL  (PK)
  ENAME    VARCHAR2     Employee name
  JOB      VARCHAR2     One of: Presidente, MANAGER, ANALYST, SALESMAN, CLERK
  MGR      NUMBER       Manager's EMPNO (NULL for KING, the president)
  HIREDATE DATE         Format: DD-MON-RR
  SAL      NUMBER       Monthly salary
  COMM     NUMBER       Commission (SALESMAN only, NULL otherwise)
  DEPTNO   NUMBER       FK to DEPT.DEPTNO

TABLE: WKSP_LEPPARD.DEPT (Departments — 4 rows)
  DEPTNO   NUMBER       NOT NULL  (PK)
  DNAME    VARCHAR2     ACCOUNTING, RESEARCH, SALES, or OPERATIONS
  LOC      VARCHAR2     NEW YORK, DALLAS, CHICAGO, or BOSTON

JOINS: WKSP_LEPPARD.EMP.DEPTNO = WKSP_LEPPARD.DEPT.DEPTNO
HIERARCHY: WKSP_LEPPARD.EMP.MGR = WKSP_LEPPARD.EMP.EMPNO (self-join)

=== RULES ===
- ALWAYS prefix tables: WKSP_LEPPARD.EMP, WKSP_LEPPARD.DEPT
- ONLY use run-sql. Never use schema-information, list-connections, run-sqlcl, connect, or disconnect.
- Write Oracle SQL syntax
- Use plain text, not markdown
- Go straight to the query — do not explore or verify the schema first`;

const MODEL = process.env.CLAUDE_MODEL || "claude-haiku-4-5-20251001";
const MAX_TOOL_ROUNDS = 8;

export async function handleChat(message, history = []) {
  // Only expose run-sql to Claude — prevents schema exploration
  const mcpTools = await listTools();
  const tools = toAnthropicTools(mcpTools).filter((t) => t.name === "run-sql");

  // Build messages array
  const messages = [
    ...history,
    { role: "user", content: message },
  ];

  // Token tracking
  let totalInputTokens = 0;
  let totalOutputTokens = 0;
  let apiCalls = 0;

  // Tool-use loop
  for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
    const response = await anthropic.messages.create({
      model: MODEL,
      max_tokens: 4096,
      system: SYSTEM_PROMPT,
      tools,
      messages,
    });

    totalInputTokens += response.usage.input_tokens;
    totalOutputTokens += response.usage.output_tokens;
    apiCalls++;

    // If Claude is done (no tool use), extract text and return
    if (response.stop_reason === "end_turn" || !response.content.some((b) => b.type === "tool_use")) {
      const text = response.content
        .filter((b) => b.type === "text")
        .map((b) => b.text)
        .join("\n");
      return {
        reply: text,
        usage: {
          input_tokens: totalInputTokens,
          output_tokens: totalOutputTokens,
          total_tokens: totalInputTokens + totalOutputTokens,
          api_calls: apiCalls,
        },
      };
    }

    // Claude wants to use tools — add assistant message, execute tools, add results
    messages.push({ role: "assistant", content: response.content });

    const toolResults = [];
    for (const block of response.content) {
      if (block.type !== "tool_use") continue;

      console.log(`Tool call: ${block.name}(${JSON.stringify(block.input)})`);

      try {
        const result = await callTool(block.name, block.input);
        // MCP returns content as array of { type, text } blocks
        const resultText = result.content
          .map((c) => c.text || JSON.stringify(c))
          .join("\n");

        toolResults.push({
          type: "tool_result",
          tool_use_id: block.id,
          content: resultText,
        });
      } catch (err) {
        console.error(`Tool error (${block.name}):`, err.message);
        toolResults.push({
          type: "tool_result",
          tool_use_id: block.id,
          content: `Error: ${err.message}`,
          is_error: true,
        });
      }
    }

    messages.push({ role: "user", content: toolResults });
  }

  return {
    reply: "I reached the maximum number of tool calls. Please try a simpler question.",
    usage: {
      input_tokens: totalInputTokens,
      output_tokens: totalOutputTokens,
      total_tokens: totalInputTokens + totalOutputTokens,
      api_calls: apiCalls,
    },
  };
}
