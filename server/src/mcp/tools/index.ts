/**
 * Registration of MCP tools. Intentionally empty in this version.
 * Add future tools here: `registry.register(myTool)` — see ../tool-registry.ts.
 */
import { ToolRegistry } from '../tool-registry.ts';

export function createToolRegistry(): ToolRegistry {
  const registry = new ToolRegistry();
  // No tools yet. Personal data (notes, tasks, habits, finances) is NOT exposed via MCP.
  return registry;
}
