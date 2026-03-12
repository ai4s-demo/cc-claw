import * as fs from 'fs';
import * as path from 'path';
import { Logger } from '@claw/shared';

const log = new Logger('mcp-loader');

/**
 * Load an agent's mcp.json, resolve environment variable placeholders,
 * and write the resolved config to the agent's workDir for Claude Code to pick up.
 */
export function loadMcpConfig(agentDir: string, workDir: string): string | null {
  const mcpPath = path.join(agentDir, 'mcp.json');

  if (!fs.existsSync(mcpPath)) {
    log.debug('No mcp.json found, skipping', { agentDir });
    return null;
  }

  log.info('Loading MCP config', { mcpPath });

  const raw = fs.readFileSync(mcpPath, 'utf-8');
  const resolved = resolveEnvPlaceholders(raw);

  const outDir = path.join(workDir, 'config');
  fs.mkdirSync(outDir, { recursive: true });
  const outPath = path.join(outDir, 'mcp.json');
  fs.writeFileSync(outPath, resolved, 'utf-8');

  log.info('MCP config written', { outPath, sizeBytes: resolved.length });
  return outPath;
}

/**
 * Replace ${ENV_VAR} placeholders with actual environment variable values.
 */
function resolveEnvPlaceholders(content: string): string {
  return content.replace(/\$\{([^}]+)\}/g, (_match, varName: string) => {
    const value = process.env[varName];
    if (value === undefined) {
      log.warn('Unresolved env var in MCP config', { varName });
      return '';
    }
    return value;
  });
}
