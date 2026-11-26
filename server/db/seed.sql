-- SpecLoop Multi-Persona Demo Sandbox Seed (Idempotent for SQLite & Cloudflare D1)
-- 2 Teams (Team A Compliance + Team B Agile) across 8 Virtual Accounts:
-- Dedicated per team: Alice/Nick/Mia (Team A) & Ethan/Owen/Zoe (Team B)
-- Shared across BOTH teams: Bella (UI) & Leo (FE DEV)

INSERT OR IGNORE INTO users (id, email, display_name, is_system_admin, is_allowlisted, created_at) VALUES
('usr_sb_alpha_pm', 'alice.pm@specloop.demo', 'Alice (PM)', 0, 1, '2026-11-23T08:00:00.000Z'),
('usr_sb_shared_ui', 'bella.ui@specloop.demo', 'Bella (UI)', 0, 1, '2026-11-23T08:00:00.000Z'),
('usr_sb_shared_fe', 'leo.fe@specloop.demo', 'Leo (FE)', 0, 1, '2026-11-23T08:00:00.000Z'),
('usr_sb_alpha_be', 'nick.be@specloop.demo', 'Nick (BE)', 0, 1, '2026-11-23T08:00:00.000Z'),
('usr_sb_alpha_qa', 'mia.qa@specloop.demo', 'Mia (QA)', 0, 1, '2026-11-23T08:00:00.000Z'),
('usr_sb_beta_pm', 'ethan.pm@specloop.demo', 'Ethan (PM)', 0, 1, '2026-11-23T08:00:00.000Z'),
('usr_sb_beta_be', 'owen.be@specloop.demo', 'Owen (BE)', 0, 1, '2026-11-23T08:00:00.000Z'),
('usr_sb_beta_qa', 'zoe.qa@specloop.demo', 'Zoe (QA)', 0, 1, '2026-11-23T08:00:00.000Z');

INSERT OR IGNORE INTO projects (
  id, slug, name, description, workflow_mode, is_sandbox,
  default_repo_url, default_release_branch, production_url,
  release_webhook_secret, ui_component_context, stage_prompts_json, created_by, created_at, updated_at
) VALUES
(
  'PROJ-SANDBOX',
  'sandbox-alpha',
  'SpecLoop Demo · Team A (Compliance)',
  'Strict role-based workflow with Separation of Duties (DEV cannot self-approve QA). Shares Bella (UI) and Leo (FE) with Team B.',
  'compliance',
  1,
  'https://github.com/balmjs/specloop-web-portal',
  'release',
  'https://app.example.com',
  'whsec_sandbox_alpha_demo_token',
  'Frontend standards: zero <style> blocks in .vue files, manage BEM tokens in src/styles/, reuse standard .sl-card / .sl-empty-state components.',
  '{"pm":"Always include explicit error codes (401/403/409), rate-limit thresholds, and empty-state UX rules in every PRD.","design":"Frontend standards: zero <style> blocks in .vue files, manage BEM tokens in src/styles/, reuse standard .sl-card / .sl-empty-state and native <dialog> patterns.","qa":"Prioritize concurrency/idempotency checks, Compliance role-gate 403 assertions, and zero-console-error verification on empty states."}',
  'alice.pm@specloop.demo',
  '2026-11-23T08:00:00.000Z',
  '2026-11-23T08:00:00.000Z'
),
(
  'PROJ-SANDBOX-B',
  'sandbox-beta',
  'SpecLoop Demo · Team B (Agile)',
  'Fast agile workflow with dedicated PM/BE/QA and shared Bella (UI) + Leo (FE) from Team A.',
  'agile',
  1,
  'https://github.com/balmjs/specloop-mobile-web',
  'release',
  'https://agile.example.com',
  'whsec_sandbox_beta_demo_token',
  'Agile UI kit: mobile-first responsive cards, native <dialog> modals, accessible status badges.',
  '{"pm":"Keep Agile PRDs concise with clear user stories, mobile-first interaction notes, and timezone edge cases.","design":"Agile UI kit: mobile-first responsive cards, native <dialog> modals, accessible status badges.","qa":"Verify mobile viewport layouts, timezone boundary transitions, and preference persistence across reloads."}',
  'ethan.pm@specloop.demo',
  '2026-11-23T08:00:00.000Z',
  '2026-11-23T08:00:00.000Z'
);

INSERT OR IGNORE INTO project_members (project_id, email, user_id, roles_json, created_at) VALUES
('PROJ-SANDBOX', 'alice.pm@specloop.demo', 'usr_sb_alpha_pm', '["owner","pm"]', '2026-11-23T08:00:00.000Z'),
('PROJ-SANDBOX', 'bella.ui@specloop.demo', 'usr_sb_shared_ui', '["designer"]', '2026-11-23T08:00:00.000Z'),
('PROJ-SANDBOX', 'leo.fe@specloop.demo', 'usr_sb_shared_fe', '["dev"]', '2026-11-23T08:00:00.000Z'),
('PROJ-SANDBOX', 'nick.be@specloop.demo', 'usr_sb_alpha_be', '["dev"]', '2026-11-23T08:00:00.000Z'),
('PROJ-SANDBOX', 'mia.qa@specloop.demo', 'usr_sb_alpha_qa', '["qa"]', '2026-11-23T08:00:00.000Z'),
('PROJ-SANDBOX-B', 'ethan.pm@specloop.demo', 'usr_sb_beta_pm', '["owner","pm"]', '2026-11-23T08:00:00.000Z'),
('PROJ-SANDBOX-B', 'bella.ui@specloop.demo', 'usr_sb_shared_ui', '["designer"]', '2026-11-23T08:00:00.000Z'),
('PROJ-SANDBOX-B', 'leo.fe@specloop.demo', 'usr_sb_shared_fe', '["dev"]', '2026-11-23T08:00:00.000Z'),
('PROJ-SANDBOX-B', 'owen.be@specloop.demo', 'usr_sb_beta_be', '["dev"]', '2026-11-23T08:00:00.000Z'),
('PROJ-SANDBOX-B', 'zoe.qa@specloop.demo', 'usr_sb_beta_qa', '["qa"]', '2026-11-23T08:00:00.000Z');

INSERT OR IGNORE INTO tasks (
  id, project_id, title, sanitized_title, current_stage, skip_design,
  raw_requirement_input, prd_markdown, prd_version, ai_audit_questions,
  lanhu_url, api_spec_markdown, api_version, ui_state_checklist, vision_audit_report,
  created_by, created_at, updated_at
) VALUES (
  'TASK-DEMO-001',
  'PROJ-SANDBOX',
  'Event Registration & QR Check-in Revamp',
  'Event-Registration-QR-Check-in-Revamp',
  'qa_testing',
  0,
  'Revamp the event registration page: list upcoming events, allow one-click registration, disable button when capacity is full, and let onsite staff scan QR tickets with duplicate check-in protection.',
  '# Event Registration & QR Check-in Revamp

## 1. Background & Objectives
Increase online event conversion and eliminate duplicate manual check-ins onsite.

## 2. Core Workflow
```mermaid
flowchart LR
  A[Browse Upcoming Events] --> B{Seats Available?}
  B -- Yes --> C[Register & Issue QR Ticket]
  B -- No --> D[Disable Button · Full]
  C --> E[Staff Scans QR Onsite]
  E --> F{Already Checked In?}
  F -- No --> G[Check-in Success & Increment Count]
  F -- Yes --> H[Block & Return 409 Conflict]
```

## 3. UI & Field Rules
| Field | Type | Required | Validation |
| :--- | :--- | :---: | :--- |
| Event Name | String | Yes | 2–40 chars |
| Capacity Limit | Number | Yes | Integer 1–10000 |
| Ticket QR Token | Token | Auto | Bound to UID + Event ID, single-use |

## 4. Edge Cases & Error Handling
- Concurrent registration: backend enforces atomic conditional decrement (`remaining > 0`).
- Network timeout: disable submit button with loading spinner to prevent duplicate clicks.
- Empty state: render standard empty illustration when no active events exist.',
  2,
  '[{"id":"q1","question":"How should the CTA behave when an event reaches capacity?","options":["Disable button with Full label","Allow joining a waitlist"],"selected":"Disable button with Full label","resolved":true},{"id":"q2","question":"How should duplicate QR check-in scans be handled?","options":["Return 409 with first check-in timestamp","Silently return 200 OK"],"selected":"Return 409 with first check-in timestamp","resolved":true}]',
  'https://lanhuapp.com/web/#/item/project/stage?pid=demo-activity-2026',
  '# Event Registration Core APIs

## POST /api/v1/events/:id/enroll
- Response: `{ "enrolled": true, "ticketCode": "EVT-8821" }`

## POST /api/v1/events/:id/checkin
- Body: `{ "ticketCode": "EVT-8821" }`
- Duplicate scan returns `409 Conflict`',
  1,
  '[{"id":"ui1","state":"Empty event list state","priority":"P0","note":"Show empty illustration when category has 0 events","reuseTip":"Reuse .sl-empty-state token","done":true},{"id":"ui2","state":"Capacity full disabled CTA","priority":"P0","note":"Clearly distinguish Registered, Full, and Ended states","reuseTip":"Use disabled button state","done":true}]',
  '### Multimodal Vision Audit (Pass Rate 96%)
- ✅ **Event Cards**: Cover, schedule, and remaining seat badges match PRD Section 3.
- ✅ **Full Capacity State**: Disabled CTA and helper text verified.',
  'alice.pm@specloop.demo',
  '2026-11-23T08:10:00.000Z',
  '2026-11-23T09:30:00.000Z'
);

INSERT OR IGNORE INTO task_repos (
  id, task_id, repo_name, repo_url, source_branch, target_branch,
  staging_preview_url, developer_email, deploy_notes, release_state, created_at, updated_at
) VALUES
(
  'repo_demo_001_fe',
  'TASK-DEMO-001',
  'specloop-web-portal',
  'https://github.com/balmjs/specloop-web-portal',
  'feat/event-checkin-ui',
  'release',
  'https://staging.example.com/events',
  'leo.fe@specloop.demo',
  'Frontend built cleanly with BalmJS 6. Merging into release triggers CI/CD deploy.',
  'testing',
  '2026-11-23T08:30:00.000Z',
  '2026-11-23T09:00:00.000Z'
),
(
  'repo_demo_001_be',
  'TASK-DEMO-001',
  'specloop-event-api',
  'https://github.com/balmjs/specloop-event-api',
  'feat/event-checkin-api',
  'release',
  'https://api-staging.example.com/v1/events',
  'nick.be@specloop.demo',
  '1. Run migration before deploy: CREATE UNIQUE INDEX idx_event_ticket ON checkins(event_id, ticket_code);',
  'testing',
  '2026-11-23T08:35:00.000Z',
  '2026-11-23T09:00:00.000Z'
);

INSERT OR IGNORE INTO task_test_items (id, task_id, category, bound_section, title, steps, expected_result, priority, status, checked_by, checked_at, created_at) VALUES
('ti_demo_01', 'TASK-DEMO-001', 'Core Flow', '2. Core Workflow', 'User registers for an available event and receives a QR ticket', '1. Open upcoming events list\n2. Click Register', 'Remaining seats decrease by 1 and QR ticket modal appears', 'P0', 'passed', 'mia.qa@specloop.demo', '2026-11-23T09:10:00.000Z', '2026-11-23T09:05:00.000Z'),
('ti_demo_02', 'TASK-DEMO-001', 'UI Alignment', '3. UI & Field Rules', 'Empty state illustration renders cleanly when no events exist', 'Switch to an empty category filter', 'Centered empty state illustration matches mockup with zero console errors', 'P1', 'passed', 'mia.qa@specloop.demo', '2026-11-23T09:12:00.000Z', '2026-11-23T09:05:00.000Z'),
('ti_demo_03', 'TASK-DEMO-001', 'Edge Cases', '4. Edge Cases & Error Handling', 'Registration CTA is disabled when remaining seats reach 0', 'Open an event with 0 remaining seats', 'CTA reads Full and blocks duplicate submission', 'P0', 'passed', 'mia.qa@specloop.demo', '2026-11-23T09:15:00.000Z', '2026-11-23T09:05:00.000Z'),
('ti_demo_04', 'TASK-DEMO-001', 'API & Security', '4. Edge Cases & Error Handling', 'Duplicate QR check-in scan is blocked with HTTP 409', 'Scan an already checked-in QR ticket a second time', 'Red alert shows prior check-in timestamp and headcount does not increment', 'P0', 'pending', '', NULL, '2026-11-23T09:05:00.000Z');

INSERT OR IGNORE INTO tasks (
  id, project_id, title, sanitized_title, current_stage, skip_design,
  raw_requirement_input, prd_markdown, prd_version, ai_audit_questions,
  created_by, created_at, updated_at
) VALUES
(
  'TASK-DEMO-002',
  'PROJ-SANDBOX',
  'Account Security Center & Active Device Sessions',
  'Account-Security-Center-Active-Device-Sessions',
  'pm_draft',
  0,
  'Build an Account Security Center where users can inspect all active desktop/mobile sessions, revoke suspicious devices in one click, and enforce a 5-attempt lockout on passwordless email OTP codes.',
  '',
  1,
  '[]',
  'alice.pm@specloop.demo',
  '2026-11-23T09:40:00.000Z',
  '2026-11-23T09:40:00.000Z'
),
(
  'TASK-DEMO-003',
  'PROJ-SANDBOX-B',
  'Mobile Push Preferences & Quiet Hours',
  'Mobile-Push-Preferences-Quiet-Hours',
  'design_review',
  0,
  'Let mobile users toggle notifications per channel and configure quiet hours in local timezone.',
  '# Mobile Push Preferences & Quiet Hours

## 1. Objective
Reduce notification fatigue by offering per-channel toggles and configurable quiet hours.',
  1,
  '[]',
  'ethan.pm@specloop.demo',
  '2026-11-23T09:45:00.000Z',
  '2026-11-23T09:45:00.000Z'
);

INSERT OR IGNORE INTO notifications (
  id, project_id, task_id, recipient_email, event_type, title, content, target_stage, is_read, created_at
) VALUES
(
  'notif_demo_001',
  'PROJ-SANDBOX',
  'TASK-DEMO-001',
  'mia.qa@specloop.demo',
  'submitted_to_qa',
  '🧪 Ready for QA: Event Registration & QR Check-in Revamp',
  'Leo (FE) and Nick (BE) submitted branches for QA. 1 remaining test item awaits your sign-off to unlock Stage 5 release!',
  'qa_testing',
  0,
  '2026-11-23T09:16:00.000Z'
),
(
  'notif_demo_002',
  'PROJ-SANDBOX-B',
  'TASK-DEMO-003',
  'bella.ui@specloop.demo',
  'prd_finalized',
  '🎨 PRD Finalized: Mobile Push Preferences & Quiet Hours',
  'Ethan (PM) finalized PRD v1 in Team B (Agile). Ready for UI state checklist and mockup review.',
  'design_review',
  0,
  '2026-11-23T09:46:00.000Z'
);
