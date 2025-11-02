import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import * as fs from "fs/promises";
import * as readline from "readline";
import * as path from "path";
import { createReadStream } from "fs";

// === TYPES ===
interface SearchResult {
  line_number: number;
  content: string;
}

// Create MCP server instance
const server = new Server(
  {
    name: "file-search-server",
    version: "1.0.0",
  },
  {
    capabilities: {
      tools: {},
    },
  }
);

// === TOOL: List available tools ===
server.setRequestHandler(ListToolsRequestSchema, async () => {
  return {
    tools: [
      {
        name: "search_in_file",
        description: "Search for a keyword in a file and return matching lines with line numbers. Handles large files safely via streaming.",
        inputSchema: {
          type: "object",
          properties: {
            filepath: {
              type: "string",
              description: "Path to the file (must be in current working directory or subfolders)",
            },
            keyword: {
              type: "string",
              description: "Keyword to search for",
            },
            case_sensitive: {
              type: "boolean",
              description: "Case-sensitive search (default: false)",
              default: false,
            },
          },
          required: ["filepath", "keyword"],
        },
      },
    ],
  };
});

// === TOOL: Execute search_in_file ===
server.setRequestHandler(CallToolRequestSchema, async (request) => {
  if (request.params.name !== "search_in_file") {
    throw new Error(`Unknown tool: ${request.params.name}`);
  }

  const args = request.params.arguments as {
    filepath: string;
    keyword: string;
    case_sensitive?: boolean;
  };

  const { filepath, keyword, case_sensitive = false } = args;

  try {
    // === SECURITY: Resolve and restrict path ===
    const fullPath = path.resolve(filepath);
    const allowedBase = process.cwd();
    if (!fullPath.startsWith(allowedBase)) {
      return {
        content: [{ type: "text", text: "Access denied: file must be in current working directory" }],
        isError: true,
      };
    }

    // === VALIDATION: File exists and stats ===
    let stats;
    try {
      stats = await fs.stat(fullPath);
    } catch {
      return { content: [{ type: "text", text: "File not found or not accessible" }], isError: true };
    }

    if (!stats.isFile()) {
      return { content: [{ type: "text", text: "Path is not a file" }], isError: true };
    }

    const MAX_SIZE = 100 * 1024 * 1024; // 100 MB
    if (stats.size > MAX_SIZE) {
      return {
        content: [{ type: "text", text: "File too large (>100MB). Max allowed: 100MB" }],
        isError: true,
      };
    }

    // === STREAMING SEARCH ===
    const results: SearchResult[] = [];
    const fileStream = createReadStream(fullPath, { encoding: "utf-8" });
    const rl = readline.createInterface({
      input: fileStream,
      crlfDelay: Infinity,
    });

    let lineNumber = 0;
    const searchKeyword = case_sensitive ? keyword : keyword.toLowerCase();

    for await (const line of rl) {
      lineNumber++;
      const searchLine = case_sensitive ? line : line.toLowerCase();
      if (searchLine.includes(searchKeyword)) {
        results.push({
          line_number: lineNumber,
          content: line.trim(),
        });
      }
    }

    // === FORMAT RESULT ===
    if (results.length === 0) {
      return {
        content: [
          { type: "text", text: `No matches found for "${keyword}" in:\n${filepath}` },
        ],
      };
    }

    const resultText = [
      `Found ${results.length} match(es) for "${keyword}" in:\n${filepath}\n`,
      ...results.map((r) => `Line ${r.line_number}: ${r.content}`),
    ].join("\n");

    return {
      content: [{ type: "text", text: resultText }],
    };

  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      content: [{ type: "text", text: `Error: ${message}` }],
      isError: true,
    };
  }
});

// === START SERVER ===
async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error("MCP File Search Server v1.0.0 running (secure + streaming + TypeScript)");
}

main().catch((err) => {
  console.error("Server crashed:", err);
  process.exit(1);
});