import Anthropic from "@anthropic-ai/sdk";
import { callTool } from "./mcp-client.js";

const anthropic = new Anthropic(); // reads ANTHROPIC_API_KEY from env

const SYSTEM_PROMPT = `You are an Oracle Database assistant. You have six purpose-built tools to query employee and department data from a live Oracle Autonomous Database.

Pick the right tool for each question. Do not write SQL yourself — just call the appropriate tool.

When presenting results, use plain text (no markdown). Be concise but thorough.`;

const MODEL = process.env.CLAUDE_MODEL || "claude-haiku-4-5-20251001";
const MAX_TOOL_ROUNDS = 5;

// ── Custom Tool Definitions (Anthropic format) ──────────────────────

const TOOLS = [
  {
    name: "get_employees",
    description:
      "List employees, optionally filtered by department name or job title. Returns employee name, job, salary, commission, hire date, and department.",
    input_schema: {
      type: "object",
      properties: {
        department: {
          type: "string",
          description: "Filter by department name (e.g., SALES, RESEARCH, ACCOUNTING, OPERATIONS). Case-insensitive.",
        },
        job: {
          type: "string",
          description: "Filter by job title (e.g., MANAGER, ANALYST, CLERK, SALESMAN). Case-insensitive.",
        },
      },
      required: [],
    },
  },
  {
    name: "get_departments",
    description:
      "List all departments with their location, employee headcount, and total salary spend. Use for questions about departments, locations, or headcount.",
    input_schema: {
      type: "object",
      properties: {},
      required: [],
    },
  },
  {
    name: "find_employee",
    description:
      "Look up a specific employee by name. Returns full details including their manager's name and department. Use when the user asks about a specific person.",
    input_schema: {
      type: "object",
      properties: {
        name: {
          type: "string",
          description: "The employee name to search for (partial match, case-insensitive)",
        },
      },
      required: ["name"],
    },
  },
  {
    name: "get_salary_stats",
    description:
      "Get salary statistics broken down by department: minimum, maximum, average, and total salary plus headcount. Use for compensation analysis questions.",
    input_schema: {
      type: "object",
      properties: {},
      required: [],
    },
  },
  {
    name: "get_org_chart",
    description:
      "Show the management hierarchy (org chart). Optionally start from a specific manager to see their reporting tree. Uses Oracle CONNECT BY for hierarchical queries.",
    input_schema: {
      type: "object",
      properties: {
        manager_name: {
          type: "string",
          description: "Start the tree from this manager (case-insensitive). If omitted, shows the full hierarchy from the top.",
        },
      },
      required: [],
    },
  },
  {
    name: "get_top_earners",
    description:
      "Get the top N employees by total compensation (salary + commission). Use for questions about highest paid employees or compensation rankings.",
    input_schema: {
      type: "object",
      properties: {
        limit: {
          type: "integer",
          description: "Number of top earners to return (default 5)",
        },
      },
      required: [],
    },
  },
];

// ── Tool Execution — each builds SQL and calls SQLcl MCP ────────────

async function runSQL(sql) {
  const result = await callTool("run-sql", { sql });
  return result.content.map((c) => c.text || JSON.stringify(c)).join("\n");
}

async function executeTool(name, input) {
  if (name === "get_employees") {
    const conditions = [];
    if (input.department) {
      conditions.push(`UPPER(d.DNAME) = UPPER('${input.department.replace(/'/g, "''")}')`);
    }
    if (input.job) {
      conditions.push(`UPPER(e.JOB) = UPPER('${input.job.replace(/'/g, "''")}')`);
    }
    const where = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";

    return await runSQL(
      `SELECT e.ENAME, e.JOB, e.SAL, e.COMM, e.HIREDATE, d.DNAME, d.LOC
         FROM WKSP_LEPPARD.EMP e
         JOIN WKSP_LEPPARD.DEPT d ON e.DEPTNO = d.DEPTNO
        ${where}
        ORDER BY d.DNAME, e.ENAME`
    );
  }

  if (name === "get_departments") {
    return await runSQL(
      `SELECT d.DEPTNO, d.DNAME, d.LOC,
              COUNT(e.EMPNO) AS HEADCOUNT,
              NVL(SUM(e.SAL), 0) AS TOTAL_SALARY,
              ROUND(NVL(AVG(e.SAL), 0)) AS AVG_SALARY
         FROM WKSP_LEPPARD.DEPT d
         LEFT JOIN WKSP_LEPPARD.EMP e ON e.DEPTNO = d.DEPTNO
        GROUP BY d.DEPTNO, d.DNAME, d.LOC
        ORDER BY d.DNAME`
    );
  }

  if (name === "find_employee") {
    const safeName = input.name.replace(/'/g, "''");
    return await runSQL(
      `SELECT e.EMPNO, e.ENAME, e.JOB, e.SAL, e.COMM, e.HIREDATE,
              d.DNAME, d.LOC,
              m.ENAME AS MANAGER_NAME
         FROM WKSP_LEPPARD.EMP e
         JOIN WKSP_LEPPARD.DEPT d ON e.DEPTNO = d.DEPTNO
         LEFT JOIN WKSP_LEPPARD.EMP m ON e.MGR = m.EMPNO
        WHERE UPPER(e.ENAME) LIKE '%' || UPPER('${safeName}') || '%'`
    );
  }

  if (name === "get_salary_stats") {
    return await runSQL(
      `SELECT d.DNAME,
              COUNT(e.EMPNO) AS HEADCOUNT,
              MIN(e.SAL) AS MIN_SALARY,
              MAX(e.SAL) AS MAX_SALARY,
              ROUND(AVG(e.SAL)) AS AVG_SALARY,
              SUM(e.SAL) AS TOTAL_SALARY
         FROM WKSP_LEPPARD.DEPT d
         LEFT JOIN WKSP_LEPPARD.EMP e ON e.DEPTNO = d.DEPTNO
        GROUP BY d.DNAME
        ORDER BY TOTAL_SALARY DESC NULLS LAST`
    );
  }

  if (name === "get_org_chart") {
    let startCondition = "e.MGR IS NULL"; // start from president
    if (input.manager_name) {
      const safeName = input.manager_name.replace(/'/g, "''");
      startCondition = `UPPER(e.ENAME) = UPPER('${safeName}')`;
    }

    return await runSQL(
      `SELECT LEVEL AS LVL,
              LPAD(' ', (LEVEL - 1) * 4) || e.ENAME AS EMPLOYEE,
              e.JOB, e.SAL, d.DNAME
         FROM WKSP_LEPPARD.EMP e
         JOIN WKSP_LEPPARD.DEPT d ON e.DEPTNO = d.DEPTNO
        START WITH ${startCondition}
      CONNECT BY PRIOR e.EMPNO = e.MGR
        ORDER SIBLINGS BY e.ENAME`
    );
  }

  if (name === "get_top_earners") {
    const limit = input.limit || 5;
    return await runSQL(
      `SELECT e.ENAME, e.JOB, e.SAL, NVL(e.COMM, 0) AS COMM,
              e.SAL + NVL(e.COMM, 0) AS TOTAL_COMP, d.DNAME
         FROM WKSP_LEPPARD.EMP e
         JOIN WKSP_LEPPARD.DEPT d ON e.DEPTNO = d.DEPTNO
        ORDER BY TOTAL_COMP DESC
        FETCH FIRST ${Number(limit)} ROWS ONLY`
    );
  }

  return `Unknown tool: ${name}`;
}

// ── Chat Handler ────────────────────────────────────────────────────

export async function handleChat(message, history = []) {
  const messages = [...history, { role: "user", content: message }];

  // Token tracking
  let totalInputTokens = 0;
  let totalOutputTokens = 0;
  let apiCalls = 0;

  for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
    const response = await anthropic.messages.create({
      model: MODEL,
      max_tokens: 4096,
      system: SYSTEM_PROMPT,
      tools: TOOLS,
      messages,
    });

    totalInputTokens += response.usage.input_tokens;
    totalOutputTokens += response.usage.output_tokens;
    apiCalls++;

    // If Claude is done (no tool use), return text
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

    // Claude wants to use tools
    messages.push({ role: "assistant", content: response.content });

    const toolResults = [];
    for (const block of response.content) {
      if (block.type !== "tool_use") continue;

      console.log(`Tool call: ${block.name}(${JSON.stringify(block.input)})`);

      try {
        const result = await executeTool(block.name, block.input);
        toolResults.push({
          type: "tool_result",
          tool_use_id: block.id,
          content: result,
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
