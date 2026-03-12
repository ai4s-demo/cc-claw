import { Logger } from '@claw/shared';
import {
  ToolTemplate,
  RestApiToolConfig,
  DatabaseToolConfig,
  ShellScriptToolConfig,
} from './types';

const log = new Logger('tool-generator');

/**
 * Generate a self-contained Python MCP server script from a tool template.
 * Uses FastMCP for the server framework and only stdlib for HTTP (urllib).
 */
export function generateMcpServer(template: ToolTemplate): string {
  log.info('Generating MCP server', { name: template.name, type: template.type });

  switch (template.type) {
    case 'rest-api':
      return generateRestApiServer(template.name, template.config as RestApiToolConfig);
    case 'database':
      return generateDatabaseServer(template.name, template.config as DatabaseToolConfig);
    case 'shell-script':
      return generateShellScriptServer(template.name, template.config as ShellScriptToolConfig);
    default:
      throw new Error(`Unknown tool template type: ${template.type}`);
  }
}

function generateRestApiServer(name: string, config: RestApiToolConfig): string {
  const safeName = name.replace(/[^a-zA-Z0-9_]/g, '_');
  const authHeaders = generateAuthHeaders(config.auth);

  const tools = config.endpoints.map((ep) => {
    const paramArgs = (ep.params || []).map((p) => `${p}: str = ""`).join(', ');
    const paramDict = (ep.params || []).map((p) => `"${p}": ${p}`).join(', ');
    const safeEpName = ep.name.replace(/[^a-zA-Z0-9_]/g, '_');
    const safeDescription = escapePythonDocstring(ep.description);
    const safePath = escapePythonString(ep.path);

    return `
@mcp.tool()
def ${safeEpName}(${paramArgs}) -> str:
    """${safeDescription}"""
    params = {${paramDict}}
    params = {k: v for k, v in params.items() if v}
    query = urllib.parse.urlencode(params)
    path = "${safePath}"
    url = BASE_URL + path
    if query:
        url += "?" + query
    headers = dict(AUTH_HEADERS)
    req = urllib.request.Request(url, method="${ep.method}", headers=headers)
    try:
        with urllib.request.urlopen(req, timeout=30) as resp:
            return resp.read().decode("utf-8")
    except urllib.error.HTTPError as e:
        return f"HTTP Error {e.code}: {e.read().decode('utf-8', errors='replace')}"
    except Exception as e:
        return f"Error: {str(e)}"
`;
  }).join('\n');

  return `#!/usr/bin/env python3
"""Auto-generated MCP server for ${name}. Do not edit manually."""

import urllib.request
import urllib.parse
import urllib.error
from fastmcp import FastMCP

mcp = FastMCP("${safeName}")

BASE_URL = "${escapePythonString(config.baseUrl)}"
AUTH_HEADERS = ${authHeaders}

${tools}

if __name__ == "__main__":
    mcp.run(transport="stdio")
`;
}

function generateDatabaseServer(name: string, config: DatabaseToolConfig): string {
  const safeName = name.replace(/[^a-zA-Z0-9_]/g, '_');

  const safeConnStr = escapePythonString(config.connectionString);

  let importLine: string;
  let connectCode: string;
  switch (config.engine) {
    case 'postgres':
      importLine = 'import psycopg2';
      connectCode = `psycopg2.connect("${safeConnStr}")`;
      break;
    case 'mysql':
      importLine = 'import mysql.connector';
      connectCode = `mysql.connector.connect(connection_string="${safeConnStr}")`;
      break;
    case 'dynamodb':
      importLine = 'import boto3\nimport json';
      connectCode = `boto3.resource("dynamodb")`;
      break;
    default:
      throw new Error(`Unsupported database engine: ${config.engine}`);
  }

  const tools = config.queries.map((q) => {
    const paramArgs = (q.params || []).map((p) => `${p}: str = ""`).join(', ');
    const paramList = (q.params || []).map((p) => p).join(', ');
    const safeQName = q.name.replace(/[^a-zA-Z0-9_]/g, '_');

    const safeQDescription = escapePythonDocstring(q.description);
    const safeSql = escapePythonString(q.sql);

    if (config.engine === 'dynamodb') {
      return `
@mcp.tool()
def ${safeQName}(${paramArgs}) -> str:
    """${safeQDescription}"""
    try:
        table = db.Table("${safeSql}")
        response = table.scan()
        return json.dumps(response.get("Items", []), default=str)
    except Exception as e:
        return f"Error: {str(e)}"
`;
    }

    return `
@mcp.tool()
def ${safeQName}(${paramArgs}) -> str:
    """${safeQDescription}"""
    try:
        conn = ${connectCode}
        cur = conn.cursor()
        cur.execute("""${escapePythonDocstring(q.sql)}""", (${paramList},) if ${paramList ? 'True' : 'False'} else None)
        rows = cur.fetchall()
        columns = [desc[0] for desc in cur.description] if cur.description else []
        result = [dict(zip(columns, row)) for row in rows]
        cur.close()
        conn.close()
        return str(result)
    except Exception as e:
        return f"Error: {str(e)}"
`;
  }).join('\n');

  return `#!/usr/bin/env python3
"""Auto-generated MCP server for ${name}. Do not edit manually."""

${importLine}
from fastmcp import FastMCP

mcp = FastMCP("${safeName}")

db = ${connectCode}

${tools}

if __name__ == "__main__":
    mcp.run(transport="stdio")
`;
}

function generateShellScriptServer(name: string, config: ShellScriptToolConfig): string {
  const safeName = name.replace(/[^a-zA-Z0-9_]/g, '_');

  const tools = config.scripts.map((s) => {
    const paramArgs = (s.args || []).map((a) => `${a}: str = ""`).join(', ');
    const argsList = (s.args || []).map((a) => `str(${a})`).join(', ');
    const safeScriptName = s.name.replace(/[^a-zA-Z0-9_]/g, '_');
    const timeout = s.timeout || 30;
    const safeDescription = escapePythonDocstring(s.description);
    const safeCommand = escapePythonString(s.command);

    return `
@mcp.tool()
def ${safeScriptName}(${paramArgs}) -> str:
    """${safeDescription}"""
    cmd = "${safeCommand}"
    args = [shlex.quote(str(a)) for a in [${argsList}] if a]
    full_cmd = [cmd] + args
    try:
        result = subprocess.run(
            full_cmd,
            capture_output=True,
            text=True,
            timeout=${timeout},
        )
        output = result.stdout
        if result.returncode != 0:
            output += "\\nSTDERR: " + result.stderr
        return output or "(no output)"
    except subprocess.TimeoutExpired:
        return f"Error: Command timed out after ${timeout}s"
    except Exception as e:
        return f"Error: {str(e)}"
`;
  }).join('\n');

  return `#!/usr/bin/env python3
"""Auto-generated MCP server for ${name}. Do not edit manually."""

import shlex
import subprocess
from fastmcp import FastMCP

mcp = FastMCP("${safeName}")

${tools}

if __name__ == "__main__":
    mcp.run(transport="stdio")
`;
}

/**
 * Escape a string for safe embedding in a Python double-quoted string literal.
 */
function escapePythonString(s: string): string {
  return s.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n');
}

/**
 * Escape a string for safe embedding in a Python triple-quoted docstring.
 */
function escapePythonDocstring(s: string): string {
  return s.replace(/\\/g, '\\\\').replace(/"""/g, '\\"\\"\\"');
}

function generateAuthHeaders(auth: RestApiToolConfig['auth']): string {
  switch (auth.type) {
    case 'bearer':
      return `{"Authorization": "Bearer ${escapePythonString(auth.token || '')}"}`;
    case 'api-key':
      return `{"${escapePythonString(auth.headerName || 'X-API-Key')}": "${escapePythonString(auth.token || '')}"}`;
    case 'none':
    default:
      return '{}';
  }
}
