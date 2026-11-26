/**
 * Multi-Persona Demo Sandbox Catalog & Reset Engine
 * Provides 2 sandbox teams (Team A Compliance + Team B Agile) across 8 virtual accounts:
 * - Dedicated per team: PM·Owner, BE DEV, QA (3 × 2 = 6 accounts, strictly isolated per team)
 * - Shared across BOTH teams: Bella (UI) & Leo (FE DEV) — mirroring real multi-project collaboration!
 */

import type { DbAdapter } from '../adapters/db-adapter.js';
import type { StorageAdapter } from '../adapters/storage-adapter.js';
import type { AuthUser, ProjectRole, WorkflowMode } from '../types.js';
import { SANDBOX_LAST_RESET_SETTING_KEY } from './sandbox-guard.js';

export type SandboxTeamKey = 'alpha' | 'beta';

export interface SandboxPersona {
  key: string;
  id: string;
  teamKey: SandboxTeamKey;
  teamKeys: SandboxTeamKey[];
  projectId: string;
  projectIds: string[];
  shared: boolean;
  email: string;
  name: string;
  displayName: string;
  roleTag: string;
  roles: ProjectRole[];
  accent: 'owner' | 'designer' | 'fe' | 'be' | 'qa';
}

export interface SandboxTeam {
  key: SandboxTeamKey;
  projectId: string;
  workflowMode: WorkflowMode;
  slug: string;
  name: string;
  description: string;
  productionUrl: string;
}

export const SANDBOX_EMAIL_DOMAIN = '@specloop.demo';
export const DEFAULT_SANDBOX_PERSONA_KEY = 'alpha-pm';

export const SANDBOX_TEAMS: SandboxTeam[] = [
  {
    key: 'alpha',
    projectId: 'PROJ-SANDBOX',
    workflowMode: 'compliance',
    slug: 'sandbox-alpha',
    name: 'SpecLoop Demo · Team A (Compliance)',
    description:
      'Strict role-based workflow with Separation of Duties (DEV cannot self-approve QA). Shares Bella (UI) and Leo (FE) with Team B.',
    productionUrl: 'https://app.example.com',
  },
  {
    key: 'beta',
    projectId: 'PROJ-SANDBOX-B',
    workflowMode: 'agile',
    slug: 'sandbox-beta',
    name: 'SpecLoop Demo · Team B (Agile)',
    description:
      'Fast agile workflow with dedicated PM/BE/QA and shared Bella (UI) + Leo (FE) from Team A.',
    productionUrl: 'https://agile.example.com',
  },
];

export const SANDBOX_PERSONAS: SandboxPersona[] = [
  // Team A (Compliance) dedicated + shared UI & FE
  {
    key: 'alpha-pm',
    id: 'usr_sb_alpha_pm',
    teamKey: 'alpha',
    teamKeys: ['alpha'],
    projectId: 'PROJ-SANDBOX',
    projectIds: ['PROJ-SANDBOX'],
    shared: false,
    email: 'alice.pm@specloop.demo',
    name: 'Alice',
    displayName: 'Alice (PM)',
    roleTag: 'PM · Owner',
    roles: ['owner', 'pm'],
    accent: 'owner',
  },
  {
    key: 'shared-ui',
    id: 'usr_sb_shared_ui',
    teamKey: 'alpha',
    teamKeys: ['alpha', 'beta'],
    projectId: 'PROJ-SANDBOX',
    projectIds: ['PROJ-SANDBOX', 'PROJ-SANDBOX-B'],
    shared: true,
    email: 'bella.ui@specloop.demo',
    name: 'Bella',
    displayName: 'Bella (UI)',
    roleTag: 'UI',
    roles: ['designer'],
    accent: 'designer',
  },
  {
    key: 'shared-fe',
    id: 'usr_sb_shared_fe',
    teamKey: 'alpha',
    teamKeys: ['alpha', 'beta'],
    projectId: 'PROJ-SANDBOX',
    projectIds: ['PROJ-SANDBOX', 'PROJ-SANDBOX-B'],
    shared: true,
    email: 'leo.fe@specloop.demo',
    name: 'Leo',
    displayName: 'Leo (FE)',
    roleTag: 'FE DEV',
    roles: ['dev'],
    accent: 'fe',
  },
  {
    key: 'alpha-be',
    id: 'usr_sb_alpha_be',
    teamKey: 'alpha',
    teamKeys: ['alpha'],
    projectId: 'PROJ-SANDBOX',
    projectIds: ['PROJ-SANDBOX'],
    shared: false,
    email: 'nick.be@specloop.demo',
    name: 'Nick',
    displayName: 'Nick (BE)',
    roleTag: 'BE DEV',
    roles: ['dev'],
    accent: 'be',
  },
  {
    key: 'alpha-qa',
    id: 'usr_sb_alpha_qa',
    teamKey: 'alpha',
    teamKeys: ['alpha'],
    projectId: 'PROJ-SANDBOX',
    projectIds: ['PROJ-SANDBOX'],
    shared: false,
    email: 'mia.qa@specloop.demo',
    name: 'Mia',
    displayName: 'Mia (QA)',
    roleTag: 'QA',
    roles: ['qa'],
    accent: 'qa',
  },

  // Team B (Agile) dedicated PM, BE, QA (UI = Bella, FE = Leo shared above)
  {
    key: 'beta-pm',
    id: 'usr_sb_beta_pm',
    teamKey: 'beta',
    teamKeys: ['beta'],
    projectId: 'PROJ-SANDBOX-B',
    projectIds: ['PROJ-SANDBOX-B'],
    shared: false,
    email: 'ethan.pm@specloop.demo',
    name: 'Ethan',
    displayName: 'Ethan (PM)',
    roleTag: 'PM · Owner',
    roles: ['owner', 'pm'],
    accent: 'owner',
  },
  {
    key: 'beta-be',
    id: 'usr_sb_beta_be',
    teamKey: 'beta',
    teamKeys: ['beta'],
    projectId: 'PROJ-SANDBOX-B',
    projectIds: ['PROJ-SANDBOX-B'],
    shared: false,
    email: 'owen.be@specloop.demo',
    name: 'Owen',
    displayName: 'Owen (BE)',
    roleTag: 'BE DEV',
    roles: ['dev'],
    accent: 'be',
  },
  {
    key: 'beta-qa',
    id: 'usr_sb_beta_qa',
    teamKey: 'beta',
    teamKeys: ['beta'],
    projectId: 'PROJ-SANDBOX-B',
    projectIds: ['PROJ-SANDBOX-B'],
    shared: false,
    email: 'zoe.qa@specloop.demo',
    name: 'Zoe',
    displayName: 'Zoe (QA)',
    roleTag: 'QA',
    roles: ['qa'],
    accent: 'qa',
  },
];

const PERSONA_BY_KEY = new Map(SANDBOX_PERSONAS.map((p) => [p.key, p]));

const PERSONA_ALIASES: Record<string, string> = {
  '1': DEFAULT_SANDBOX_PERSONA_KEY,
  true: DEFAULT_SANDBOX_PERSONA_KEY,
  'alpha-ui': 'shared-ui',
  'beta-ui': 'shared-ui',
  'alpha-fe': 'shared-fe',
  'beta-fe': 'shared-fe',
};

export function isSandboxEmail(email: string): boolean {
  return email.trim().toLowerCase().endsWith(SANDBOX_EMAIL_DOMAIN);
}

export function resolveSandboxPersona(raw?: string | null): SandboxPersona | null {
  if (!raw) return null;
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed) return null;
  const canonicalKey = PERSONA_ALIASES[trimmed] || trimmed;
  return PERSONA_BY_KEY.get(canonicalKey) || null;
}

export function personaToAuthUser(persona: SandboxPersona): AuthUser {
  return {
    id: persona.id,
    email: persona.email,
    displayName: persona.displayName,
    isSystemAdmin: false,
    isSandboxGuest: true,
    authMethod: 'sandbox',
    sandboxPersonaKey: persona.key,
    sandboxTeamKey: persona.teamKey,
    sandboxTeamKeys: [...persona.teamKeys],
    sandboxRoleTag: persona.roleTag,
    canCreateProject: persona.roles.includes('owner'),
    canSearchUsers: true,
  };
}

export const DEFAULT_SANDBOX_USER: AuthUser = personaToAuthUser(
  PERSONA_BY_KEY.get(DEFAULT_SANDBOX_PERSONA_KEY)!
);

/**
 * Seeds or cleanly resets both sandbox teams, all 8 virtual accounts (with Bella UI & Leo FE shared across both teams),
 * their memberships, demo tasks, dual FE+BE repos, QA checklist, and notifications.
 * Never touches any real (is_sandbox = 0) projects or real user accounts.
 */
export async function resetSandboxDemoData(
  db: DbAdapter,
  storage?: StorageAdapter
): Promise<{ deletedStorageKeys: number }> {
  const now = new Date().toISOString();
  let deletedStorageKeys = 0;

  // 0. Purge all R2 / local disk objects owned by sandbox projects BEFORE deleting D1 rows (zero orphan leaks!)
  if (storage) {
    const [designKeys, attKeys, qaKeys] = await Promise.all([
      db.all<{ storage_key: string }>(
        `SELECT a.storage_key FROM task_design_assets a
         JOIN tasks t ON t.id = a.task_id
         JOIN projects p ON p.id = t.project_id
         WHERE p.is_sandbox = 1 AND trim(COALESCE(a.storage_key, '')) != ''`
      ),
      db.all<{ storage_key: string }>(
        `SELECT att.storage_key FROM task_release_attachments att
         JOIN tasks t ON t.id = att.task_id
         JOIN projects p ON p.id = t.project_id
         WHERE p.is_sandbox = 1 AND trim(COALESCE(att.storage_key, '')) != ''`
      ),
      db.all<{ screenshot_key: string }>(
        `SELECT ti.screenshot_key FROM task_test_items ti
         JOIN tasks t ON t.id = ti.task_id
         JOIN projects p ON p.id = t.project_id
         WHERE p.is_sandbox = 1 AND trim(COALESCE(ti.screenshot_key, '')) != ''`
      ),
    ]);

    const allKeys = Array.from(
      new Set([
        ...designKeys.map((r) => r.storage_key),
        ...attKeys.map((r) => r.storage_key),
        ...qaKeys.map((r) => r.screenshot_key),
      ])
    );

    if (allKeys.length > 0) {
      await Promise.allSettled(allKeys.map((k) => storage.delete(k)));
      deletedStorageKeys = allKeys.length;
    }
  }

  // 1. Replace all sandbox demo accounts cleanly (removing legacy separate Team B UI/FE accounts)
  await db.run("DELETE FROM users WHERE lower(email) LIKE '%@specloop.demo'");
  for (const p of SANDBOX_PERSONAS) {
    await db.run(
      `INSERT OR REPLACE INTO users (id, email, display_name, is_system_admin, is_allowlisted, created_at)
       VALUES (?, ?, ?, 0, 1, ?)`,
      [p.id, p.email, p.displayName, now]
    );
  }

  // 1b. Clean up any extra temporary sandbox projects created during multi-project testing
  const extraSandboxProjects = await db.all<{ id: string }>(
    "SELECT id FROM projects WHERE is_sandbox = 1 AND id NOT IN ('PROJ-SANDBOX', 'PROJ-SANDBOX-B')"
  );
  for (const extra of extraSandboxProjects) {
    await db.run('DELETE FROM notifications WHERE project_id = ?', [extra.id]);
    await db.run('DELETE FROM task_audit_logs WHERE project_id = ?', [extra.id]);
    await db.run('DELETE FROM tasks WHERE project_id = ?', [extra.id]);
    await db.run('DELETE FROM project_members WHERE project_id = ?', [extra.id]);
    await db.run('DELETE FROM projects WHERE id = ?', [extra.id]);
  }

  // 2. Upsert Team A (Compliance) & Team B (Agile) sandbox projects
  const teamAStagePrompts = JSON.stringify({
    pm: 'Always include explicit error codes (401/403/409), rate-limit thresholds, and empty-state UX rules in every PRD.',
    design:
      'Frontend standards: zero <style> blocks in .vue files, manage BEM tokens in src/styles/, reuse standard .sl-card / .sl-empty-state and native <dialog> patterns.',
    qa: 'Prioritize concurrency/idempotency checks, Compliance role-gate 403 assertions, and zero-console-error verification on empty states.',
  });
  const teamBStagePrompts = JSON.stringify({
    pm: 'Keep Agile PRDs concise with clear user stories, mobile-first interaction notes, and timezone edge cases.',
    design: 'Agile UI kit: mobile-first responsive cards, native <dialog> modals, accessible status badges.',
    qa: 'Verify mobile viewport layouts, timezone boundary transitions, and preference persistence across reloads.',
  });

  await db.run(
    `INSERT OR REPLACE INTO projects (
      id, slug, name, description, workflow_mode, is_sandbox,
      default_repo_url, default_release_branch, production_url,
      release_webhook_secret, ui_component_context, stage_prompts_json, im_webhook_url,
      created_by, created_at, updated_at
    ) VALUES (
      'PROJ-SANDBOX', 'sandbox-alpha', 'SpecLoop Demo · Team A (Compliance)',
      'Strict role-based workflow with Separation of Duties (DEV cannot self-approve QA). Shares Bella (UI) and Leo (FE) with Team B.',
      'compliance', 1,
      'https://github.com/balmjs/specloop-web-portal', 'release', 'https://app.example.com',
      'whsec_sandbox_alpha_demo_token',
      'Frontend standards: zero <style> blocks in .vue files, manage BEM tokens in src/styles/, reuse standard .sl-card / .sl-empty-state components.',
      ?,
      '', 'alice.pm@specloop.demo', ?, ?
    )`,
    [teamAStagePrompts, now, now]
  );

  await db.run(
    `INSERT OR REPLACE INTO projects (
      id, slug, name, description, workflow_mode, is_sandbox,
      default_repo_url, default_release_branch, production_url,
      release_webhook_secret, ui_component_context, stage_prompts_json, im_webhook_url,
      created_by, created_at, updated_at
    ) VALUES (
      'PROJ-SANDBOX-B', 'sandbox-beta', 'SpecLoop Demo · Team B (Agile)',
      'Fast agile workflow with dedicated PM/BE/QA and shared Bella (UI) + Leo (FE) from Team A.',
      'agile', 1,
      'https://github.com/balmjs/specloop-mobile-web', 'release', 'https://agile.example.com',
      'whsec_sandbox_beta_demo_token',
      'Agile UI kit: mobile-first responsive cards, native <dialog> modals, accessible status badges.',
      ?,
      '', 'ethan.pm@specloop.demo', ?, ?
    )`,
    [teamBStagePrompts, now, now]
  );

  // 3. Reset memberships for both sandbox projects (Bella UI & Leo FE are enrolled in BOTH!)
  await db.run("DELETE FROM project_members WHERE project_id IN ('PROJ-SANDBOX', 'PROJ-SANDBOX-B')");
  for (const p of SANDBOX_PERSONAS) {
    for (const pid of p.projectIds) {
      await db.run(
        `INSERT INTO project_members (project_id, email, user_id, roles_json, created_at)
         VALUES (?, ?, ?, ?, ?)`,
        [pid, p.email, p.id, JSON.stringify(p.roles), now]
      );
    }
  }

  // 4. Clean tasks & notifications inside both sandbox projects
  await db.run("DELETE FROM tasks WHERE project_id IN ('PROJ-SANDBOX', 'PROJ-SANDBOX-B')");
  await db.run("DELETE FROM notifications WHERE project_id IN ('PROJ-SANDBOX', 'PROJ-SANDBOX-B')");
  await db.run("DELETE FROM notifications WHERE lower(recipient_email) LIKE '%@specloop.demo'");

  // 5. Team A Task 1: Stage 4 (QA Testing) — dual FE (Leo) + BE (Nick) repos, 3/4 tests passed by Mia
  await db.run(
    `INSERT INTO tasks (
      id, project_id, title, sanitized_title, current_stage, skip_design,
      raw_requirement_input, prd_markdown, prd_version, ai_audit_questions,
      lanhu_url, api_spec_markdown, api_version, ui_state_checklist, vision_audit_report,
      created_by, created_at, updated_at
    ) VALUES (
      'TASK-DEMO-001', 'PROJ-SANDBOX',
      'Event Registration & QR Check-in Revamp',
      'Event-Registration-QR-Check-in-Revamp',
      'qa_testing', 0,
      'Revamp the event registration page: list upcoming events, allow one-click registration, disable button when capacity is full, and let onsite staff scan QR tickets with duplicate check-in protection.',
      '# Event Registration & QR Check-in Revamp

## 1. Background & Objectives
Increase online event conversion and eliminate duplicate manual check-ins onsite.

## 2. Core Workflow
\`\`\`mermaid
flowchart LR
  A[Browse Upcoming Events] --> B{Seats Available?}
  B -- Yes --> C[Register & Issue QR Ticket]
  B -- No --> D[Disable Button · Full]
  C --> E[Staff Scans QR Onsite]
  E --> F{Already Checked In?}
  F -- No --> G[Check-in Success & Increment Count]
  F -- Yes --> H[Block & Return 409 Conflict]
\`\`\`

## 3. UI & Field Rules
| Field | Type | Required | Validation |
| :--- | :--- | :---: | :--- |
| Event Name | String | Yes | 2–40 chars |
| Capacity Limit | Number | Yes | Integer 1–10000 |
| Ticket QR Token | Token | Auto | Bound to UID + Event ID, single-use |

## 4. Edge Cases & Error Handling
- Concurrent registration: backend enforces atomic conditional decrement (\`remaining > 0\`).
- Network timeout: disable submit button with loading spinner to prevent duplicate clicks.
- Empty state: render standard empty illustration when no active events exist.',
      2,
      '[{"id":"q1","question":"How should the CTA behave when an event reaches capacity?","options":["Disable button with Full label","Allow joining a waitlist"],"selected":"Disable button with Full label","resolved":true},{"id":"q2","question":"How should duplicate QR check-in scans be handled?","options":["Return 409 with first check-in timestamp","Silently return 200 OK"],"selected":"Return 409 with first check-in timestamp","resolved":true}]',
      'https://lanhuapp.com/web/#/item/project/stage?pid=demo-activity-2026',
      '# Event Registration Core APIs

## POST /api/v1/events/:id/enroll
- Response: \`{ "enrolled": true, "ticketCode": "EVT-8821" }\`
- Capacity exhausted returns \`409 Conflict\`

## POST /api/v1/events/:id/checkin
- Body: \`{ "ticketCode": "EVT-8821" }\`
- Duplicate scan returns \`409 Conflict\` with original check-in timestamp',
      1,
      '[{"id":"ui1","state":"Empty event list state","priority":"P0","note":"Show empty illustration when category has 0 events","reuseTip":"Reuse .sl-empty-state token","done":true},{"id":"ui2","state":"Capacity full disabled CTA","priority":"P0","note":"Clearly distinguish Registered, Full, and Ended states","reuseTip":"Use disabled button state","done":true},{"id":"ui3","state":"Duplicate check-in error dialog","priority":"P1","note":"Display first scan time and operator","reuseTip":"Use native <dialog> pattern","done":true}]',
      '### Multimodal Vision Audit (Pass Rate 96%)
- ✅ **Event Cards**: Cover, schedule, and remaining seat badges match PRD Section 3.
- ✅ **Full Capacity State**: Disabled CTA and helper text verified.
- ⚠️ **Minor Suggestion**: Consider adding a quick link to the attendee roster in the check-in confirmation banner.',
      'alice.pm@specloop.demo', ?, ?
    )`,
    [now, now]
  );

  await db.run(
    `INSERT INTO task_repos (
      id, task_id, repo_name, repo_url, source_branch, target_branch,
      staging_preview_url, developer_email, deploy_notes, release_state, created_at, updated_at
    ) VALUES (
      'repo_demo_001_fe', 'TASK-DEMO-001', 'specloop-web-portal',
      'https://github.com/balmjs/specloop-web-portal', 'feat/event-checkin-ui', 'release',
      'https://staging.example.com/events',
      'leo.fe@specloop.demo',
      'Frontend built cleanly with BalmJS 6.\nNo breaking CSS token changes; merging into release triggers CI/CD deploy.',
      'testing', ?, ?
    )`,
    [now, now]
  );

  await db.run(
    `INSERT INTO task_repos (
      id, task_id, repo_name, repo_url, source_branch, target_branch,
      staging_preview_url, developer_email, deploy_notes, release_state, created_at, updated_at
    ) VALUES (
      'repo_demo_001_be', 'TASK-DEMO-001', 'specloop-event-api',
      'https://github.com/balmjs/specloop-event-api', 'feat/event-checkin-api', 'release',
      'https://api-staging.example.com/v1/events',
      'nick.be@specloop.demo',
      '1. Run migration before deploy: CREATE UNIQUE INDEX idx_event_ticket ON checkins(event_id, ticket_code);\n2. Env var: CHECKIN_RATE_LIMIT=60',
      'testing', ?, ?
    )`,
    [now, now]
  );

  const demoTests: Array<[string, string, string, string, string, string, string, string]> = [
    [
      'ti_demo_01',
      'Core Flow',
      '2. Core Workflow',
      'User registers for an available event and receives a QR ticket',
      '1. Open upcoming events list\n2. Click Register on an open event',
      'Remaining seats decrease by 1 and QR ticket modal appears',
      'P0',
      'passed',
    ],
    [
      'ti_demo_02',
      'UI Alignment',
      '3. UI & Field Rules',
      'Empty state illustration renders cleanly when no events exist',
      'Switch to an empty category filter',
      'Centered empty state illustration matches design mockup with zero console errors',
      'P1',
      'passed',
    ],
    [
      'ti_demo_03',
      'Edge Cases',
      '4. Edge Cases & Error Handling',
      'Registration CTA is disabled when remaining seats reach 0',
      'Open an event with 0 remaining seats',
      'CTA reads Full and blocks duplicate submission',
      'P0',
      'passed',
    ],
    [
      'ti_demo_04',
      'API & Security',
      '4. Edge Cases & Error Handling',
      'Duplicate QR check-in scan is blocked with HTTP 409',
      'Scan an already checked-in QR ticket a second time',
      'Red alert shows prior check-in timestamp and headcount does not increment',
      'P0',
      'pending',
    ],
  ];

  for (const [id, cat, sec, title, steps, exp, prio, st] of demoTests) {
    await db.run(
      `INSERT INTO task_test_items (
        id, task_id, category, bound_section, title, steps, expected_result,
        priority, status, checked_by, checked_at, created_at
      ) VALUES (?, 'TASK-DEMO-001', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        cat,
        sec,
        title,
        steps,
        exp,
        prio,
        st,
        st === 'passed' ? 'mia.qa@specloop.demo' : '',
        st === 'passed' ? now : null,
        now,
      ]
    );
  }

  // 6. Team A Task 2: Fresh PM Draft waiting for Alice (PM)
  await db.run(
    `INSERT INTO tasks (
      id, project_id, title, sanitized_title, current_stage, skip_design,
      raw_requirement_input, prd_markdown, prd_version, ai_audit_questions,
      created_by, created_at, updated_at
    ) VALUES (
      'TASK-DEMO-002', 'PROJ-SANDBOX',
      'Account Security Center & Active Device Sessions',
      'Account-Security-Center-Active-Device-Sessions',
      'pm_draft', 0,
      'Build an Account Security Center where users can inspect all active desktop/mobile sessions, revoke suspicious devices in one click, and enforce a 5-attempt lockout on passwordless email OTP codes.',
      '', 1, '[]', 'alice.pm@specloop.demo', ?, ?
    )`,
    [now, now]
  );

  // 7. Team B Task 3: Agile Mode Stage 2 (Design Review) — Bella (shared UI) & Leo (shared FE) collaborate with Ethan/Owen/Zoe
  await db.run(
    `INSERT INTO tasks (
      id, project_id, title, sanitized_title, current_stage, skip_design,
      raw_requirement_input, prd_markdown, prd_version, ai_audit_questions,
      lanhu_url, created_by, created_at, updated_at
    ) VALUES (
      'TASK-DEMO-003', 'PROJ-SANDBOX-B',
      'Mobile Push Preferences & Quiet Hours',
      'Mobile-Push-Preferences-Quiet-Hours',
      'design_review', 0,
      'Let mobile users toggle notifications per channel and configure quiet hours (e.g. 22:00 - 08:00) in local timezone.',
      '# Mobile Push Preferences & Quiet Hours

## 1. Objective
Reduce notification fatigue by offering per-channel toggles and configurable quiet hours.

## 2. Functional Rules
- Channel toggles: Order Updates, Mentions, Weekly Digest.
- Quiet Hours: start/end time pickers honoring user device timezone.',
      1, '[]',
      'https://lanhuapp.com/web/#/item/project/stage?pid=demo-agile-push',
      'ethan.pm@specloop.demo', ?, ?
    )`,
    [now, now]
  );

  // 8. Role-scoped initial unread notifications
  await db.run(
    `INSERT INTO notifications (
      id, project_id, task_id, recipient_email, event_type, title, content, target_stage, is_read, created_at
    ) VALUES (
      'notif_demo_001', 'PROJ-SANDBOX', 'TASK-DEMO-001', 'mia.qa@specloop.demo',
      'submitted_to_qa',
      '🧪 Ready for QA: Event Registration & QR Check-in Revamp',
      'Leo (FE) and Nick (BE) submitted branches for QA. 1 remaining test item awaits your sign-off to unlock Stage 5 release!',
      'qa_testing', 0, ?
    )`,
    [now]
  );

  await db.run(
    `INSERT INTO notifications (
      id, project_id, task_id, recipient_email, event_type, title, content, target_stage, is_read, created_at
    ) VALUES (
      'notif_demo_002', 'PROJ-SANDBOX-B', 'TASK-DEMO-003', 'bella.ui@specloop.demo',
      'prd_finalized',
      '🎨 PRD Finalized: Mobile Push Preferences & Quiet Hours',
      'Ethan (PM) finalized PRD v1 in Team B (Agile). Ready for UI state checklist and mockup review.',
      'design_review', 0, ?
    )`,
    [now]
  );

  // 9. Record reset timestamp for cooldown enforcement & lazy auto-reset schedule
  await db.run(
    `INSERT OR REPLACE INTO system_settings (key, value, updated_by, updated_at)
     VALUES (?, ?, 'system:sandbox-reset', ?)`,
    [SANDBOX_LAST_RESET_SETTING_KEY, now, now]
  );

  return { deletedStorageKeys };
}
