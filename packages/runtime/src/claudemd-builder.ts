import * as fs from 'fs';
import * as path from 'path';
import { Logger, KnowledgeFileMeta, AgentMemory } from '@claw/shared';

const log = new Logger('claudemd');

const CONTEXT_BUDGET_CHARS = 8000;
const TIER1_BUDGET_RATIO = 0.7;

const MAX_INJECTED_LESSONS = 10;

export interface BuildClaudeMdOptions {
  knowledgeFiles?: KnowledgeFileMeta[];
  agentNotesMaxChars?: number;
}

/**
 * Parse YAML front-matter from a markdown file's content.
 * Returns null if no front-matter is found or parsing fails.
 * Note: only supports single-line YAML values. Multi-line arrays are not supported.
 */
export function parseFrontMatter(content: string): { tier: 1 | 2 | 3; summary: string; keywords: string[] } | null {
  const match = content.match(/^---\n([\s\S]*?)\n---/);
  if (!match) return null;

  const yaml = match[1];
  const values: Record<string, string> = {};
  for (const line of yaml.split('\n')) {
    const colonIdx = line.indexOf(':');
    if (colonIdx === -1) continue;
    const key = line.slice(0, colonIdx).trim();
    let val = line.slice(colonIdx + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    values[key] = val;
  }

  const tier = parseInt(values.tier || '2', 10);
  if (tier < 1 || tier > 3) return null;

  let keywords: string[] = [];
  if (values.keywords) {
    const kw = values.keywords.replace(/[\[\]"']/g, '');
    keywords = kw.split(',').map(k => k.trim()).filter(Boolean);
  }

  return {
    tier: tier as 1 | 2 | 3,
    summary: values.summary || '',
    keywords,
  };
}

/**
 * Assemble the final CLAUDE.md for an agent by combining:
 * 1. The agent's CLAUDE.md template
 * 2. Tiered knowledge directory content (budget-aware)
 * 3. Skills directory index
 *
 * Writes the result to the agent's workDir.
 */
export function buildClaudeMd(agentDir: string, workDir: string, options?: BuildClaudeMdOptions): void {
  const startMs = Date.now();
  const parts: string[] = [];
  let sectionsCount = 0;

  // 1. Base CLAUDE.md template
  const templatePath = path.join(agentDir, 'CLAUDE.md');
  if (fs.existsSync(templatePath)) {
    parts.push(fs.readFileSync(templatePath, 'utf-8'));
    sectionsCount++;
    log.debug('Loaded base CLAUDE.md template', { templatePath });
  } else {
    log.warn('No CLAUDE.md template found', { agentDir });
  }

  // 2. Knowledge directory (tiered)
  const knowledgeDir = path.join(agentDir, 'knowledge');
  if (fs.existsSync(knowledgeDir) && fs.statSync(knowledgeDir).isDirectory()) {
    const knowledgeSection = buildKnowledgeSection(knowledgeDir, options?.knowledgeFiles);
    if (knowledgeSection) {
      parts.push('');
      parts.push('## Knowledge Base');
      parts.push(knowledgeSection);
      sectionsCount++;
    }
  }

  // 3. Skills directory
  const skillsDir = path.join(agentDir, 'skills');
  if (fs.existsSync(skillsDir) && fs.statSync(skillsDir).isDirectory()) {
    const skillsSection = buildSkillsSection(skillsDir, workDir);
    if (skillsSection) {
      parts.push('');
      parts.push('## Available Skills');
      parts.push(skillsSection);
      sectionsCount++;
    }
  }

  // 4. Agent operational notes (from memory)
  const agentMemoryPath = path.join(agentDir, '.memory', 'agent-memory.json');
  if (fs.existsSync(agentMemoryPath)) {
    const notesSection = buildOperationalNotes(agentMemoryPath, options?.agentNotesMaxChars);
    if (notesSection) {
      parts.push('');
      parts.push(notesSection);
      sectionsCount++;
    }
  }

  // Write final CLAUDE.md
  const content = parts.join('\n');
  const claudeMdPath = path.join(workDir, 'CLAUDE.md');
  fs.mkdirSync(path.dirname(claudeMdPath), { recursive: true });
  fs.writeFileSync(claudeMdPath, content, 'utf-8');

  const durationMs = Date.now() - startMs;
  log.info('CLAUDE.md assembled', {
    claudeMdPath,
    sizeBytes: content.length,
    sectionsCount,
    durationMs,
  });
}

function buildKnowledgeSection(
  knowledgeDir: string,
  knowledgeFiles?: KnowledgeFileMeta[],
): string | null {
  const files = knowledgeFiles ?? scanKnowledgeDefaults(knowledgeDir);
  if (files.length === 0) return null;

  const tier1 = files.filter(f => f.tier === 1);
  const tier2 = files.filter(f => f.tier === 2);

  const lines: string[] = [];
  let usedChars = 0;
  const tier1Budget = Math.floor(CONTEXT_BUDGET_CHARS * TIER1_BUDGET_RATIO);

  // Tier 1: inject summaries
  if (tier1.length > 0) {
    lines.push('The following knowledge is available for reference:');
    for (const f of tier1.sort((a, b) => a.fileName.localeCompare(b.fileName))) {
      const entry = `- **${f.fileName}**: ${f.summary}`;
      if (usedChars + entry.length > tier1Budget) {
        tier2.push(f);
        continue;
      }
      lines.push(entry);
      usedChars += entry.length;
    }
    lines.push('');
  }

  // Tier 2: list names only
  if (tier2.length > 0) {
    lines.push('Additional reference files (use Read tool to access):');
    for (const f of tier2.sort((a, b) => a.fileName.localeCompare(b.fileName))) {
      const desc = f.summary || 'Use Read to view';
      const entry = `- \`knowledge/${f.fileName}\` (${f.sizeBytes} bytes) - ${desc}`;
      if (usedChars + entry.length > CONTEXT_BUDGET_CHARS) {
        log.debug('Budget exceeded, remaining files downgraded to tier 3', { fileName: f.fileName });
        break;
      }
      lines.push(entry);
      usedChars += entry.length;
    }
  }

  log.info('Knowledge section built (tiered)', {
    tier1Count: tier1.length,
    tier2Count: tier2.length,
    tier3Count: files.filter(f => f.tier === 3).length,
    totalChars: usedChars,
    budgetChars: CONTEXT_BUDGET_CHARS,
  });

  return lines.join('\n');
}

/**
 * Scan knowledge directory and return default tier-2 metadata for all files.
 * Used when no KnowledgeFileMeta is provided (backward compatibility).
 */
function scanKnowledgeDefaults(knowledgeDir: string): KnowledgeFileMeta[] {
  const mdFiles = fs.readdirSync(knowledgeDir).filter(f => f.endsWith('.md'));
  return mdFiles.map(fileName => {
    const filePath = path.join(knowledgeDir, fileName);
    const stat = fs.statSync(filePath);
    return {
      fileName,
      tier: 2 as const,
      summary: '',
      keywords: [],
      sizeBytes: stat.size,
    };
  });
}

function buildSkillsSection(skillsDir: string, workDir: string): string | null {
  const files = fs.readdirSync(skillsDir).filter(f => f.endsWith('.md'));
  if (files.length === 0) return null;

  // Copy skills to workDir so Claude Code can read them
  const outSkillsDir = path.join(workDir, 'skills');
  fs.mkdirSync(outSkillsDir, { recursive: true });

  const lines: string[] = [];
  for (const file of files) {
    const srcPath = path.join(skillsDir, file);
    const destPath = path.join(outSkillsDir, file);
    fs.copyFileSync(srcPath, destPath);

    const name = file.replace('.md', '');
    lines.push(`- **${name}**: See \`skills/${file}\` for detailed instructions.`);
  }

  log.debug('Skills section built', { skillCount: files.length });
  return lines.join('\n');
}

function buildOperationalNotes(
  agentMemoryPath: string,
  maxChars: number = 1500,
): string | null {
  try {
    const raw = fs.readFileSync(agentMemoryPath, 'utf-8');
    const memory: AgentMemory = JSON.parse(raw);

    if (memory.failures.length === 0) return null;

    const lines: string[] = ['## Known Issues (auto-generated from operational data)'];
    let usedChars = lines[0].length;

    const sorted = [...memory.failures]
      .sort((a, b) => b.occurrences - a.occurrences ||
        new Date(b.lastOccurredAt).getTime() - new Date(a.lastOccurredAt).getTime())
      .slice(0, MAX_INJECTED_LESSONS);

    for (const f of sorted) {
      const entry = `- ${f.lesson}`;
      if (usedChars + entry.length + 1 > maxChars) break;
      lines.push(entry);
      usedChars += entry.length + 1;
    }

    return lines.length > 1 ? lines.join('\n') : null;
  } catch {
    return null;
  }
}
