import { Logger } from '@claw/shared';

const log = new Logger('output-filter');

// Match common Node.js stack trace lines:
//   at Function.foo (/abs/path:10:5)
//   at /abs/path:10:5
//   at Object.<anonymous> (/abs/path:10:5)
const STACK_TRACE_RE = /^\s+at\s+.+\(?\/.+:\d+:\d+\)?$/gm;

// Match <secret>...</secret> tags (non-greedy, supports multiline)
const SECRET_TAG_RE = /<secret>[\s\S]*?<\/secret>/gi;

/**
 * Filter sensitive data from output text before sending to the user.
 * - Replaces absolute paths containing agentWorkDir with relative paths
 * - Strips Node.js stack traces
 * - Strips content between <secret>...</secret> tags
 */
export function filterOutput(text: string, agentWorkDir: string): string {
  let filtered = text;

  // Replace absolute paths that contain the agent work directory with relative paths
  if (agentWorkDir) {
    // Normalize: ensure no trailing slash for consistent replacement
    const normalizedDir = agentWorkDir.replace(/\/+$/, '');
    // Use a regex that matches the workDir path followed by an optional subpath
    const workDirRe = new RegExp(escapeRegExp(normalizedDir) + '(/[^\\s)"\':,]*)?', 'g');
    filtered = filtered.replace(workDirRe, (_match, subpath) => {
      return subpath ? '.' + subpath : '.';
    });
  }

  // Strip stack traces
  filtered = filtered.replace(STACK_TRACE_RE, '    at [stack trace removed]');
  // Collapse consecutive "[stack trace removed]" lines
  filtered = filtered.replace(/(    at \[stack trace removed\]\n){2,}/g, '    at [stack trace removed]\n');

  // Strip <secret>...</secret> content
  filtered = filtered.replace(SECRET_TAG_RE, '[redacted]');

  return filtered;
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
