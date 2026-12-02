/**
 * MCP server definition (protocol via the official SDK). Shared by the HTTP and stdio transports.
 *
 * Capabilities: only `tools` (listChanged: false), backed by the registry, which is empty today.
 * No resources, no prompts are announced because none exist.
 */
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { CallToolRequestSchema, ErrorCode, ListToolsRequestSchema, McpError } from '@modelcontextprotocol/sdk/types.js';
import type { ToolContext, ToolRegistry } from './tool-registry.ts';

export const MCP_SERVER_INFO = { name: 'aline', title: 'Aline', version: '0.1.0' };

export const MCP_INSTRUCTIONS =
  'Aline MCP-Server. Die Verbindung ist eingerichtet, aber derzeit sind keine Tools freigegeben und es besteht kein Zugriff auf persönliche App-Daten.';

export function createMcpServer(registry: ToolRegistry, ctx: ToolContext): Server {
  const server = new Server(MCP_SERVER_INFO, { capabilities: { tools: { listChanged: false } }, instructions: MCP_INSTRUCTIONS });

  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: registry.list(ctx) }));

  server.setRequestHandler(CallToolRequestSchema, async (req) => {
    const tool = registry.get(req.params.name, ctx);
    if (!tool) throw new McpError(ErrorCode.InvalidParams, `Unknown tool: ${req.params.name.slice(0, 64)}`);
    return tool.handler(req.params.arguments ?? {}, ctx);
  });

  return server;
}
