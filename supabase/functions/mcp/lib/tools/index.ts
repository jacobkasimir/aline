import { financeTools } from './finance.ts';
import { habitTools } from './habits.ts';
import { linkTools } from './links.ts';
import { noteTools } from './notes.ts';
import { overviewTools } from './overview.ts';
import { taskTools } from './tasks.ts';
import type { ToolDef } from './types.ts';

/** Every tool the MCP server offers. Finance is create-only: there is deliberately no tool that reads transactions, budgets or recurring bookings. */
export const tools: ToolDef[] = [...overviewTools, ...noteTools, ...taskTools, ...linkTools, ...habitTools, ...financeTools];
