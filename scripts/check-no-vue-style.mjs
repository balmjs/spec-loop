#!/usr/bin/env node
/**
 * Architecture Red Line Guard:
 * Ensures zero <style> blocks exist inside any .vue component under src/.
 * All styles MUST live under src/styles/ and be compiled by BalmJS 6 StyleTask.
 */
import fs from 'node:fs';
import path from 'node:path';

const appRoot = path.resolve(process.cwd(), 'src');
const violations = [];

function walk(dir) {
  if (!fs.existsSync(dir)) return;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walk(full);
    } else if (entry.isFile() && entry.name.endsWith('.vue')) {
      const content = fs.readFileSync(full, 'utf-8');
      if (/<style\b/i.test(content)) {
        violations.push(path.relative(process.cwd(), full));
      }
    }
  }
}

walk(appRoot);

if (violations.length > 0) {
  console.error('❌ [lint:style] Architecture violation: <style> blocks are forbidden in .vue files:');
  for (const file of violations) {
    console.error(`   - ${file}`);
  }
  console.error('Move all styles into src/styles/ SCSS modules.');
  process.exit(1);
}

console.log('✅ [lint:style] 0 violations — all .vue components are cleanly style-free.');
