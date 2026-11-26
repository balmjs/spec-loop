/**
 * Node-only lightweight .env loader (shared across node-entry, db:migrate, db:seed)
 * Never overwrites variables already injected by the OS, Docker Compose, or PM2.
 */

import fs from 'node:fs';
import path from 'node:path';

export function loadDotEnvFile(cwd = process.cwd()): void {
  const envPath = path.resolve(cwd, '.env');
  if (!fs.existsSync(envPath)) return;
  const lines = fs.readFileSync(envPath, 'utf-8').split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    let val = trimmed.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (process.env[key] === undefined) {
      process.env[key] = val;
    }
  }
}
