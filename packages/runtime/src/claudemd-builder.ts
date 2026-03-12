import * as fs from 'fs';
import * as path from 'path';
import { Logger } from '@claw/shared';

const log = new Logger('claudemd');

/**
 * Assemble the final CLAUDE.md for an agent by combining:
 * 1. The agent's CLAUDE.md template
 * 2. Knowledge directory summaries
 * 3. Skills directory index
 *
 * Writes the result to the agent's workDir.
 */
export function buildClaudeMd(agentDir: string, workDir: string): void {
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

  // 2. Knowledge directory
  const knowledgeDir = path.join(agentDir, 'knowledge');
  if (fs.existsSync(knowledgeDir) && fs.statSync(knowledgeDir).isDirectory()) {
    const knowledgeSection = buildKnowledgeSection(knowledgeDir);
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

function buildKnowledgeSection(knowledgeDir: string): string | null {
  const files = fs.readdirSync(knowledgeDir).filter(f => f.endsWith('.md'));
  if (files.length === 0) return null;

  const lines: string[] = [];
  lines.push(`The knowledge/ directory contains ${files.length} reference file(s):`);
  for (const file of files) {
    const filePath = path.join(knowledgeDir, file);
    const stat = fs.statSync(filePath);
    lines.push(`- \`knowledge/${file}\` (${stat.size} bytes)`);
  }
  lines.push('');
  lines.push('Use Grep and Read tools to search and read these files when needed.');

  log.debug('Knowledge section built', { fileCount: files.length });
  return lines.join('\n');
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
