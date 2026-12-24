// Does every tool to be compared start and offer something? One that is not installed would otherwise be scored as a
// tool that never helped its agent.

import { execFileSync } from 'node:child_process';
import { McpClient, type McpServerSpec } from '../baselines/mcp-client.ts';
import { BIN, BROWSER_USE, MCP_VARIANTS } from '../baselines/tools.ts';

const CLI: Record<string, string[]> = {
  'agent-browser': [BIN.agentBrowser, '--version'],
  'playwright-cli': [process.execPath, BIN.playwrightCli, '--version'],
};

/** Why `tool` cannot be used here, or undefined. */
export async function toolProblem(tool: string, spec?: McpServerSpec): Promise<string | undefined> {
  spec ??= tool === 'browser-use' ? { command: BROWSER_USE.command, args: BROWSER_USE.args, env: { ANONYMIZED_TELEMETRY: 'false', BH_TELEMETRY: '0', BROWSER_HARNESS_TELEMETRY: '0' } } : MCP_VARIANTS.find((v) => v.id === tool)?.spec;
  const cli = CLI[tool];
  if (!spec && !cli) return 'unknown tool';
  if (!spec) {
    try {
      execFileSync(cli![0]!, cli!.slice(1), { stdio: 'ignore', timeout: 30_000 });
      return undefined;
    } catch (e) {
      return (e as Error).message.split('\n')[0];
    }
  }
  const client = new McpClient(spec, { requestTimeoutMs: 120_000 });
  try {
    await client.start();
    return (await client.listTools()).length ? undefined : 'it offers no tools';
  } catch (e) {
    return (e as Error).message.split('\n')[0];
  } finally {
    await client.close();
  }
}

export async function checkTools(tools: string[]): Promise<void> {
  const bad = (await Promise.all(tools.map(async (t) => [t, await toolProblem(t)] as const))).filter(([, why]) => why);
  if (bad.length) throw new Error(`not every tool works on this machine, so nothing was run: ${bad.map(([t, why]) => `${t} (${why})`).join('; ')}`);
}
