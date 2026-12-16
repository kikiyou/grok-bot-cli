import { z } from 'zod';
import { connectGateway, listGrokApprovals, respondGrokApproval } from './gateway.js';
import { grokApprovalResponseSchema } from './grok-approvals.js';
import { withRedactedErrors } from '../gbot.js';

const accountScopeField = z.string().trim().min(1).max(256).optional();
export const listSchema = z.strictObject({
  accountScope: accountScopeField,
  target: z.string().min(1).max(1024),
});
export const respondSchema = grokApprovalResponseSchema.extend({
  accountScope: accountScopeField,
}).strict();
export const resultSchema = z.record(z.string(), z.json());
export const listOperation = (input: z.infer<typeof listSchema>) => withRedactedErrors(async () => {
  const { accountScope, target } = listSchema.parse(input);
  return listGrokApprovals(await connectGateway(accountScope ? { accountScope } : undefined), target);
});
export const respondOperation = (input: z.infer<typeof respondSchema>) => withRedactedErrors(async () => {
  const { accountScope, target, ...response } = respondSchema.parse(input);
  return respondGrokApproval(await connectGateway(accountScope ? { accountScope } : undefined), target, response);
});
