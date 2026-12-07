/**
 * Builds the MCP server: every ToolDef becomes an MCP tool bound to one store.
 * Runtime-neutral (Deno and Node), so tests connect it in memory.
 */
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { ToolError, type Store } from './store.ts';
import { tools } from './tools/index.ts';
import type { ToolDef } from './tools/types.ts';

export const SERVER_INFO = { name: 'aline', version: '1.0.0' } as const;

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** JSON text for the model, plus structuredContent (an object, so arrays and scalars are wrapped as `{ result }`). */
export function toResult(value: unknown): CallToolResult {
  const json = value === undefined ? null : value;
  return {
    content: [{ type: 'text', text: JSON.stringify(json) }],
    structuredContent: isRecord(json) ? json : { result: json },
  };
}

function errorResult(text: string): CallToolResult {
  return { content: [{ type: 'text', text }], isError: true };
}

async function runTool(tool: ToolDef, args: unknown, store: Store): Promise<CallToolResult> {
  try {
    return toResult(await tool.run(args as never, store));
  } catch (e) {
    if (e instanceof ToolError) return errorResult(e.message);
    // Only the tool name and error class: messages may contain user content.
    console.error(`tool ${tool.name} failed`, e instanceof Error ? e.name : typeof e);
    return errorResult('internal error');
  }
}

export function buildServer(store: Store, defs: ToolDef[] = tools): McpServer {
  const server = new McpServer(SERVER_INFO);
  for (const tool of defs) {
    server.registerTool(
      tool.name,
      {
        title: tool.title,
        description: tool.description,
        // The SDK parses with this schema, so zod defaults apply before `run`.
        inputSchema: z.object(tool.input),
        annotations: { title: tool.title, ...tool.annotations },
      },
      (args: unknown) => runTool(tool, args, store),
    );
  }
  return server;
}
