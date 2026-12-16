import { Agent } from '@agent-bundle/runtime';
import { defineTool } from 'agent-bundle/routes';
import { z } from 'zod';

import {
  collectDoctorReport,
  doctorResultSchema as resultSchema,
  formatDoctorReport,
} from '../../../core/doctor-routes.js';
import { withRedactedErrors } from '../../../gbot.js';

export const inputSchema = z
  .object({
    accountScope: z.string().trim().min(1).max(256).optional(),
    probe: z.boolean().default(false),
  })
  .strict();

export default defineTool(
  {
    excludeClients: ['grok bot', 'grokbot', 'grok-bot'],
    annotations: { readOnlyHint: true },
    title: 'Diagnose Grok Bot auth and gateway',
    description:
      'Inspect Grok Bot auth sources, descriptor state, and optional read-only live gateway health/roster probe (never sends messages).',
    inputSchema,
    resultSchema,
    inputJsonSchema: {
      additionalProperties: false,
      properties: {
        accountScope: {
          description: 'Explicit account scope entry in gateway-descriptor.json (overrides GROK_BOT_ACCOUNT_SCOPE; strict fail-closed).',
          type: 'string',
        },
        probe: {
          default: false,
          description: 'Run a read-only live gateway /health and listAgents probe.',
          type: 'boolean',
        },
      },
      type: 'object',
    },
  },
  async ({ accountScope, probe }) => {
    const value = await withRedactedErrors(() => collectDoctorReport({ accountScope, probe }));
    return (
      <Agent.Result value={value}>
        <Agent.Text>{formatDoctorReport(value)}</Agent.Text>
      </Agent.Result>
    );
  },
);
