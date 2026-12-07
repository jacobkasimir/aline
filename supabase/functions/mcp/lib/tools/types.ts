/** Shape of an MCP tool. `run` returns a plain JSON-serialisable value; the server wraps it into MCP content. */
import type { z } from 'zod';
import type { Store } from '../store.ts';

export interface ToolDef<S extends z.ZodRawShape = z.ZodRawShape> {
  name: string;
  title: string;
  description: string;
  input: S;
  annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean; idempotentHint?: boolean };
  run(args: z.infer<z.ZodObject<S>>, store: Store): Promise<unknown>;
}

/** Declares a tool with its input type inferred, and widens it so tools of different shapes fit in one array. */
export function defineTool<S extends z.ZodRawShape>(def: ToolDef<S>): ToolDef {
  return def as unknown as ToolDef;
}

/** Every description ends with this, so Claude updates instead of duplicating. */
export const SEARCH_FIRST = 'Search first (search_notes) and update an existing note instead of creating a duplicate.';
