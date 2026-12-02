/**
 * Central MCP tool registry — EXTENSION POINT for the tools that will be added later.
 *
 * Today it is intentionally EMPTY: no tool reads or changes personal app data.
 * `tools/list` returns [] and every `tools/call` is rejected as unknown.
 *
 * How a future tool is added (see docs/MCP.md, "Tools ergänzen"):
 *   1. Create a file in server/src/mcp/tools/ that exports a ToolDefinition.
 *   2. Validate `args` in `handler` (e.g. with zod, already a dependency of the SDK).
 *   3. Declare the OAuth scopes it needs in `requiredScopes`; the registry checks them.
 *   4. Use domain services (never raw SQL / arbitrary queries).
 *   5. Register it in server/src/mcp/tools/index.ts and decide its permission model explicitly:
 *      the consent given today covers only "connect", not data access.
 */
import type { Tool, CallToolResult } from '@modelcontextprotocol/sdk/types.js';

export interface ToolContext {
  /** OAuth client id (unverified client name is not an identity). 'stdio' for the local adapter. */
  clientId: string;
  scopes: string[];
}

export interface ToolDefinition {
  name: string;
  title?: string;
  description: string;
  inputSchema: Tool['inputSchema'];
  /** Scopes the caller's token must carry. */
  requiredScopes: string[];
  handler(args: Record<string, unknown>, ctx: ToolContext): Promise<CallToolResult>;
}

export class ToolRegistry {
  private readonly tools = new Map<string, ToolDefinition>();

  register(def: ToolDefinition): void {
    if (!/^[a-zA-Z0-9_.-]{1,64}$/.test(def.name)) throw new Error(`Ungültiger Tool-Name: ${def.name}`);
    if (this.tools.has(def.name)) throw new Error(`Tool doppelt registriert: ${def.name}`);
    this.tools.set(def.name, def);
  }

  /** Tools visible to a caller (only those whose scopes it holds). */
  list(ctx: ToolContext): Tool[] {
    return [...this.tools.values()]
      .filter((t) => t.requiredScopes.every((s) => ctx.scopes.includes(s)))
      .map((t) => ({ name: t.name, ...(t.title ? { title: t.title } : {}), description: t.description, inputSchema: t.inputSchema }));
  }

  get(name: string, ctx: ToolContext): ToolDefinition | undefined {
    const t = this.tools.get(name);
    return t && t.requiredScopes.every((s) => ctx.scopes.includes(s)) ? t : undefined;
  }

  get size(): number {
    return this.tools.size;
  }
}
