#!/usr/bin/env node
/**
 * SpecLoop Lightweight Read-Only MCP Server (JSON-RPC 2.0 over stdio, Zero Dependencies)
 * Connects terminal/IDE AI Coding Agents (Claude Code, Cursor, Codex, Antigravity) directly
 * to SpecLoop tasks, specs/{prd,design,api}, project Dev guidelines, and QA failure reports.
 *
 * Configure in your MCP client:
 *   command: "node"
 *   args: ["/path/to/spec-loop/scripts/specloop-mcp.mjs"]
 *   env: { "SPECLOOP_URL": "https://specloop.example.com", "SPECLOOP_TOKEN": "slp_xxx" }
 */

import readline from 'node:readline';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { fetchSpecLoopJson, writeSpecsPayloadsToDisk } from './specloop-pull.mjs';

const SERVER_INFO = {
  name: 'specloop-mcp',
  version: '1.3.0',
};

const TOOLS = [
  {
    name: 'specloop_list_tasks',
    description:
      'List tasks visible to the authenticated SpecLoop PAT token. Useful for discovering task IDs and current stages.',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: 'Optional project ID filter' },
        activeOnly: { type: 'boolean', description: 'Return only active non-released tasks (default true)' },
      },
    },
  },
  {
    name: 'specloop_get_task_specs',
    description:
      'Fetch the structured PRD, Design artboard specs (including UI edge-state checklist & vision audit), API spec, and Project Dev Guidelines for a SpecLoop task.',
    inputSchema: {
      type: 'object',
      properties: {
        taskId: { type: 'string', description: 'SpecLoop task ID, e.g. TASK-2026-1001' },
      },
      required: ['taskId'],
    },
  },
  {
    name: 'specloop_get_qa_failures',
    description:
      'Fetch failed QA test cases, tester notes, page URLs, and captured console errors for a SpecLoop task to guide bug fixing.',
    inputSchema: {
      type: 'object',
      properties: {
        taskId: { type: 'string', description: 'SpecLoop task ID' },
      },
      required: ['taskId'],
    },
  },
  {
    name: 'specloop_pull_task_to_disk',
    description:
      'Download a task specs bundle (PRD, Design + image assets, API, Dev Guidelines, and optional QA failures) into a local specs/ directory.',
    inputSchema: {
      type: 'object',
      properties: {
        taskId: { type: 'string', description: 'SpecLoop task ID' },
        outDir: { type: 'string', description: 'Local output directory (default ./specs)' },
        includeQaFailures: { type: 'boolean', description: 'Also pull failed QA test cases and screenshots' },
      },
      required: ['taskId'],
    },
  },
];

export async function handleMcpRequest(msg, env = process.env) {
  const { id, method, params } = msg || {};
  const baseUrl = env.SPECLOOP_URL || '';
  const token = env.SPECLOOP_TOKEN || '';

  if (method === 'initialize') {
    return {
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: '2024-11-05',
        capabilities: { tools: {} },
        serverInfo: SERVER_INFO,
      },
    };
  }

  if (method === 'notifications/initialized') {
    return null;
  }

  if (method === 'tools/list') {
    return {
      jsonrpc: '2.0',
      id,
      result: { tools: TOOLS },
    };
  }

  if (method === 'tools/call') {
    const toolName = params?.name;
    const args = params?.arguments || {};

    try {
      if (toolName === 'specloop_list_tasks') {
        const qs = new URLSearchParams();
        if (args.projectId) qs.set('projectId', String(args.projectId));
        if (args.activeOnly !== false) qs.set('activeOnly', 'true');
        const data = await fetchSpecLoopJson(
          baseUrl,
          token,
          `/api/v1/tasks${qs.toString() ? `?${qs.toString()}` : ''}`
        );
        return {
          jsonrpc: '2.0',
          id,
          result: {
            content: [{ type: 'text', text: JSON.stringify(data.tasks || [], null, 2) }],
          },
        };
      }

      if (toolName === 'specloop_get_task_specs') {
        const taskId = String(args.taskId || '').trim();
        if (!taskId) throw new Error('taskId is required');
        const payload = await fetchSpecLoopJson(
          baseUrl,
          token,
          `/api/v1/tasks/${encodeURIComponent(taskId)}/specs-payload`
        );
        const sections = [
          `# SpecLoop Task ${payload.taskId}: ${payload.title}`,
          payload.devGuidelines ? `## Project Dev Guidelines\n\n${payload.devGuidelines}` : '',
          payload.prd?.markdown ? `## PRD\n\n${payload.prd.markdown}` : '',
          payload.design?.markdown
            ? `## Design Specs (${payload.design.assets?.length || 0} artboards)\n\n${payload.design.markdown}`
            : '',
          payload.api?.markdown ? `## API Spec\n\n${payload.api.markdown}` : '',
        ].filter(Boolean);
        return {
          jsonrpc: '2.0',
          id,
          result: {
            content: [{ type: 'text', text: sections.join('\n\n---\n\n') }],
          },
        };
      }

      if (toolName === 'specloop_get_qa_failures') {
        const taskId = String(args.taskId || '').trim();
        if (!taskId) throw new Error('taskId is required');
        const payload = await fetchSpecLoopJson(
          baseUrl,
          token,
          `/api/v1/tasks/${encodeURIComponent(taskId)}/qa-failures-payload`
        );
        return {
          jsonrpc: '2.0',
          id,
          result: {
            content: [
              {
                type: 'text',
                text:
                  payload.failedCount > 0
                    ? payload.markdown
                    : `Task ${taskId} currently has 0 failed QA items.`,
              },
            ],
          },
        };
      }

      if (toolName === 'specloop_pull_task_to_disk') {
        const taskId = String(args.taskId || '').trim();
        if (!taskId) throw new Error('taskId is required');
        const specsPayload = await fetchSpecLoopJson(
          baseUrl,
          token,
          `/api/v1/tasks/${encodeURIComponent(taskId)}/specs-payload`
        );
        const qaFailuresPayload = args.includeQaFailures
          ? await fetchSpecLoopJson(
              baseUrl,
              token,
              `/api/v1/tasks/${encodeURIComponent(taskId)}/qa-failures-payload`
            )
          : null;
        const written = writeSpecsPayloadsToDisk({
          specsPayload,
          qaFailuresPayload,
          outDir: args.outDir || './specs',
        });
        return {
          jsonrpc: '2.0',
          id,
          result: {
            content: [{ type: 'text', text: JSON.stringify({ ok: true, ...written }, null, 2) }],
          },
        };
      }

      throw new Error(`Unknown tool: ${toolName}`);
    } catch (err) {
      return {
        jsonrpc: '2.0',
        id,
        result: {
          isError: true,
          content: [{ type: 'text', text: err instanceof Error ? err.message : String(err) }],
        },
      };
    }
  }

  return {
    jsonrpc: '2.0',
    id,
    error: { code: -32601, message: `Method not found: ${method}` },
  };
}

function startStdioServer() {
  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  rl.on('line', async (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let parsed;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      return;
    }
    const resp = await handleMcpRequest(parsed);
    if (resp) {
      process.stdout.write(`${JSON.stringify(resp)}\n`);
    }
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  startStdioServer();
}
