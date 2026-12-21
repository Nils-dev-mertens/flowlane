import { container } from '../container';
import { TOKENS } from '../tokens';
import { buildPRDescription } from '../utils/prDescription';
import { errMsg } from '../utils/errors';
import { generateBranchName, ticketIdFromBranch } from '../utils/branch';
import { runHook } from '../utils/hooks';
import { workflowTarget } from '../utils/workflowTarget';
import { optionalBoolean, optionalNumber, optionalString, optionalStringArray, requireNumber, requireString } from './args';
import type { McpTool, ToolArguments } from './protocol';
import type { IConfigService } from '../services/interfaces/IConfigService';
import type { IGitService } from '../services/interfaces/IGitService';
import type { IPRService } from '../services/interfaces/IPRService';
import type { ITicketService } from '../services/interfaces/ITicketService';
import type { PRSummary, TicketKind } from '../types';

const TICKET_KINDS: readonly TicketKind[] = ['issue', 'task', 'bug', 'story'];

const TICKET_ID_PROPERTY = {
  type: 'string' as const,
  description: 'Ticket/work item ID. Defaults to the ID parsed from the current branch.',
};

const PR_ID_PROPERTY = {
  type: 'number' as const,
  description: 'Pull request number. Defaults to the open PR for the current branch.',
};

function configService(): IConfigService {
  return container.resolve<IConfigService>(TOKENS.ConfigService);
}

function ticketService(): ITicketService {
  return container.resolve<ITicketService>(TOKENS.TicketService);
}

function prService(): IPRService {
  return container.resolve<IPRService>(TOKENS.PRService);
}

function gitService(): IGitService {
  return container.resolve<IGitService>(TOKENS.GitService);
}

function requireConfig(): IConfigService {
  const cfg = configService();
  if (!cfg.exists()) {
    throw new Error('flowlane is not configured on this machine. Run `flowlane init`, then restart the MCP server.');
  }
  const { valid, missing } = cfg.validate();
  if (!valid) {
    throw new Error(`flowlane configuration is incomplete (missing: ${missing.join(', ')}). Run \`flowlane init\` to fix it.`);
  }
  return cfg;
}

function currentBranch(): string | undefined {
  try {
    return gitService().getCurrentBranch();
  } catch {
    return undefined;
  }
}

function resolveTicketId(args: ToolArguments, key = 'ticketId'): string {
  const explicit = optionalString(args, key);
  if (explicit) return explicit;

  const branch = currentBranch();
  const fromBranch = branch ? ticketIdFromBranch(branch) : null;
  if (!fromBranch) {
    throw new Error(`"${key}" is required when the current branch does not contain a ticket ID.`);
  }
  return fromBranch;
}

async function resolvePrId(args: ToolArguments, key = 'prId'): Promise<number> {
  const explicit = optionalNumber(args, key);
  if (explicit !== undefined) return explicit;

  const branch = currentBranch();
  if (!branch) {
    throw new Error('Not inside a git repository: pass "prId" explicitly.');
  }
  const pr = await prService().findPRForBranch(branch);
  if (!pr) {
    throw new Error(`No open pull request for branch "${branch}". Pass "prId" explicitly.`);
  }
  return Number(pr.id);
}

function summarizePRs(
  prs: PRSummary[],
  user: string,
): { mine: PRSummary[]; toReview: PRSummary[]; other: PRSummary[] } {
  const mine = prs.filter((pr) => pr.authorEmail.toLowerCase() === user);
  const toReview = prs.filter(
    (pr) =>
      pr.authorEmail.toLowerCase() !== user &&
      pr.reviewers.some((reviewer) => reviewer.email.toLowerCase() === user && reviewer.vote === 0),
  );
  const other = prs.filter((pr) => !mine.includes(pr) && !toReview.includes(pr));
  return { mine, toReview, other };
}

export function createFlowlaneTools(): McpTool[] {
  return [
    {
      name: 'ticket_list',
      description:
        'List open tickets assigned to the configured flowlane user, with optional text and status filters.',
      inputSchema: {
        type: 'object',
        properties: {
          user: { type: 'string', description: 'Override the configured user identity.' },
          filter: { type: 'string', description: 'Case-insensitive match on ticket ID, title, or status.' },
          status: { type: 'string', description: 'Only tickets whose status or board column contains this value.' },
        },
        additionalProperties: false,
      },
      async handler(args) {
        const cfg = requireConfig();
        const block = cfg.getProviderConfig(cfg.getTicketProvider());
        const user = (optionalString(args, 'user') ?? block.user ?? '').trim();
        const filter = (optionalString(args, 'filter') ?? '').toLowerCase();
        const status = (optionalString(args, 'status') ?? '').toLowerCase();

        const tickets = (await ticketService().getTicketsForUser(user))
          .filter((ticket) => !ticket.isContext)
          .filter(
            (ticket) =>
              !filter ||
              ticket.id.toLowerCase().includes(filter) ||
              ticket.title.toLowerCase().includes(filter) ||
              ticket.status.toLowerCase().includes(filter),
          )
          .filter(
            (ticket) =>
              !status ||
              ticket.status.toLowerCase().includes(status) ||
              (ticket.boardColumn ?? '').toLowerCase().includes(status),
          );

        return { user, count: tickets.length, tickets };
      },
    },
    {
      name: 'ticket_describe',
      description: 'Show one ticket: title, type, status, board column, assignee, URL, and description.',
      inputSchema: {
        type: 'object',
        properties: { ticketId: TICKET_ID_PROPERTY },
        additionalProperties: false,
      },
      async handler(args) {
        requireConfig();
        return await ticketService().getTicket(resolveTicketId(args));
      },
    },
    {
      name: 'ticket_create',
      description: 'Create a ticket/issue in the configured ticket provider.',
      inputSchema: {
        type: 'object',
        properties: {
          title: { type: 'string', description: 'Ticket title.' },
          description: { type: 'string', description: 'Ticket description/body.' },
          kind: { type: 'string', description: 'Ticket type: issue, task, bug, or story.' },
          assignee: { type: 'string', description: 'Assignee login/email.' },
          labels: { type: 'array', items: { type: 'string' }, description: 'Labels/tags to add.' },
          parentId: { type: 'string', description: 'Parent work item ID (where the provider supports hierarchy).' },
        },
        required: ['title'],
        additionalProperties: false,
      },
      async handler(args) {
        requireConfig();
        const kind = optionalString(args, 'kind');
        if (kind && !TICKET_KINDS.includes(kind as TicketKind)) {
          throw new Error(`"kind" must be one of: ${TICKET_KINDS.join(', ')}.`);
        }
        return await ticketService().createTicket({
          title: requireString(args, 'title'),
          description: optionalString(args, 'description'),
          kind: kind as TicketKind | undefined,
          assignee: optionalString(args, 'assignee'),
          labels: optionalStringArray(args, 'labels'),
          parentId: optionalString(args, 'parentId'),
        });
      },
    },
    {
      name: 'ticket_comment',
      description: 'Post a comment on a ticket.',
      inputSchema: {
        type: 'object',
        properties: {
          ticketId: TICKET_ID_PROPERTY,
          text: { type: 'string', description: 'Comment body.' },
        },
        required: ['text'],
        additionalProperties: false,
      },
      async handler(args) {
        requireConfig();
        const ticketId = resolveTicketId(args);
        const comment = await ticketService().addComment(ticketId, requireString(args, 'text'));
        return { ticketId, comment };
      },
    },
    {
      name: 'ticket_comments',
      description: 'List the comments on a ticket, oldest first.',
      inputSchema: {
        type: 'object',
        properties: { ticketId: TICKET_ID_PROPERTY },
        additionalProperties: false,
      },
      async handler(args) {
        requireConfig();
        const ticketId = resolveTicketId(args);
        return { ticketId, comments: await ticketService().getComments(ticketId) };
      },
    },
    {
      name: 'ticket_update_status',
      description: 'Move a ticket to a new workflow state and/or board column.',
      inputSchema: {
        type: 'object',
        properties: {
          ticketId: TICKET_ID_PROPERTY,
          status: { type: 'string', description: 'Target workflow state (e.g. "Active", "In Progress").' },
          boardColumn: { type: 'string', description: 'Board column to set as well (Azure DevOps only).' },
        },
        required: ['status'],
        additionalProperties: false,
      },
      async handler(args) {
        requireConfig();
        const ticketId = resolveTicketId(args);
        const status = requireString(args, 'status');
        const boardColumn = optionalString(args, 'boardColumn');
        await ticketService().updateStatus(ticketId, status, boardColumn);
        return { ticketId, status, boardColumn: boardColumn ?? null, updated: true };
      },
    },
    {
      name: 'start_work',
      description:
        'Start work on a ticket: move it to the configured active state/column, then create and push the branch named after it.',
      inputSchema: {
        type: 'object',
        properties: { ticketId: TICKET_ID_PROPERTY },
        required: ['ticketId'],
        additionalProperties: false,
      },
      async handler(args) {
        const cfg = requireConfig();
        const ticketId = requireString(args, 'ticketId');
        const ticket = await ticketService().getTicket(ticketId);
        const warnings: string[] = [];

        const target = workflowTarget(cfg.getTicketProvider(), cfg.getAll(), 'start');
        if (!target) {
          warnings.push(`${cfg.getTicketProvider()} tickets have no "start" state; the status was left unchanged.`);
        } else {
          try {
            await ticketService().updateStatus(ticketId, target.state ?? '', target.column);
          } catch (err: unknown) {
            warnings.push(`Could not update the ticket status: ${errMsg(err)}`);
          }
        }

        const branch = generateBranchName(ticket.id, ticket.title);
        const git = gitService();
        git.createBranch(branch);
        git.publishBranch(branch);

        runHook(cfg.get<string>('hookAfterBranch'), { branch, ticketId }, { output: 'stderr' });
        runHook(cfg.get<string>('hookAfterStart'), { branch, ticketId }, { output: 'stderr' });

        return { ticketId, branch, pushed: true, target: target ?? null, warnings };
      },
    },
    {
      name: 'pr_create',
      description:
        'Open a pull request for a ticket from the current branch and link the work item (the PR body closes the ticket).',
      inputSchema: {
        type: 'object',
        properties: {
          ticketId: TICKET_ID_PROPERTY,
          sourceBranch: { type: 'string', description: 'Branch to open the PR from. Defaults to the current branch.' },
          title: { type: 'string', description: 'PR title. Defaults to the ticket title.' },
          description: { type: 'string', description: 'PR body. Defaults to a flowlane body that closes the ticket.' },
          draft: { type: 'boolean', description: 'Open the PR as a draft.' },
        },
        additionalProperties: false,
      },
      async handler(args) {
        const cfg = requireConfig();
        const ticketId = resolveTicketId(args);
        const ticket = await ticketService().getTicket(ticketId);

        const sourceBranch = optionalString(args, 'sourceBranch') ?? currentBranch();
        if (!sourceBranch) {
          throw new Error('Could not determine the source branch: pass "sourceBranch" explicitly.');
        }

        const vcsProvider = cfg.getVcsProvider();
        const targetBranch = cfg.getProviderConfig(vcsProvider).baseBranch || 'main';

        const pr = await prService().createPR({
          ticketId,
          title: optionalString(args, 'title') ?? ticket.title,
          description:
            optionalString(args, 'description') ??
            buildPRDescription(ticket.id, ticket.title, ticket.url, vcsProvider),
          sourceBranch,
          targetBranch,
          isDraft: optionalBoolean(args, 'draft') ?? false,
        });

        runHook(
          cfg.get<string>('hookAfterPR'),
          { prUrl: pr.url, prId: String(pr.id), ticketId, branch: sourceBranch },
          { output: 'stderr' },
        );

        return pr;
      },
    },
    {
      name: 'pr_list',
      description: 'List active pull requests, grouped into yours, waiting for your review, and other.',
      inputSchema: {
        type: 'object',
        properties: {
          mine: { type: 'boolean', description: 'Only PRs you authored.' },
          draft: { type: 'boolean', description: 'Only draft PRs.' },
        },
        additionalProperties: false,
      },
      async handler(args) {
        const cfg = requireConfig();
        const user = (cfg.getProviderConfig(cfg.getVcsProvider()).user ?? '').toLowerCase();

        let prs = await prService().listPRs();
        if (optionalBoolean(args, 'mine')) {
          prs = prs.filter((pr) => pr.authorEmail.toLowerCase() === user);
        }
        if (optionalBoolean(args, 'draft')) {
          prs = prs.filter((pr) => pr.isDraft);
        }

        return summarizePRs(prs, user);
      },
    },
    {
      name: 'pr_threads',
      description: 'Show review comment threads on a pull request.',
      inputSchema: {
        type: 'object',
        properties: {
          prId: PR_ID_PROPERTY,
          all: { type: 'boolean', description: 'Include resolved threads.' },
        },
        additionalProperties: false,
      },
      async handler(args) {
        requireConfig();
        const prId = await resolvePrId(args);
        const threads = await prService().getThreads(prId, !(optionalBoolean(args, 'all') ?? false));
        return { prId, threads };
      },
    },
    {
      name: 'pr_files',
      description: 'List the files changed in a pull request.',
      inputSchema: {
        type: 'object',
        properties: { prId: PR_ID_PROPERTY },
        additionalProperties: false,
      },
      async handler(args) {
        requireConfig();
        const prId = await resolvePrId(args);
        return { prId, files: await prService().getChangedFiles(prId) };
      },
    },
    {
      name: 'pr_comment',
      description: 'Post a comment on a pull request, optionally inline on a file and line range.',
      inputSchema: {
        type: 'object',
        properties: {
          text: { type: 'string', description: 'Comment body.' },
          prId: PR_ID_PROPERTY,
          file: { type: 'string', description: 'File path for an inline comment.' },
          line: { type: 'number', description: '1-based start line for an inline comment.' },
          endLine: { type: 'number', description: '1-based end line for a multi-line inline comment.' },
        },
        required: ['text'],
        additionalProperties: false,
      },
      async handler(args) {
        const cfg = requireConfig();
        const prId = await resolvePrId(args);
        const text = requireString(args, 'text');
        const file = optionalString(args, 'file');
        const line = optionalNumber(args, 'line');
        const endLine = optionalNumber(args, 'endLine');

        await prService().addComment(prId, text, file ? { filePath: file, startLine: line, endLine } : undefined);
        runHook(
          cfg.get<string>('hookAfterComment'),
          { prId: String(prId), branch: currentBranch() ?? '' },
          { output: 'stderr' },
        );

        return { prId, file: file ?? null, line: line ?? null, posted: true };
      },
    },
    {
      name: 'pr_thread_reply',
      description: 'Reply to a pull request review comment thread.',
      inputSchema: {
        type: 'object',
        properties: {
          threadId: { type: 'number', description: 'Thread ID as returned by pr_threads.' },
          text: { type: 'string', description: 'Reply body.' },
          prId: PR_ID_PROPERTY,
        },
        required: ['threadId', 'text'],
        additionalProperties: false,
      },
      async handler(args) {
        requireConfig();
        const prId = await resolvePrId(args);
        const threadId = requireNumber(args, 'threadId');
        await prService().replyToThread(prId, threadId, requireString(args, 'text'));
        return { prId, threadId, replied: true };
      },
    },
    {
      name: 'pr_thread_resolve',
      description: 'Resolve a pull request review comment thread.',
      inputSchema: {
        type: 'object',
        properties: {
          threadId: { type: 'number', description: 'Thread ID as returned by pr_threads.' },
          prId: PR_ID_PROPERTY,
        },
        required: ['threadId'],
        additionalProperties: false,
      },
      async handler(args) {
        requireConfig();
        const prId = await resolvePrId(args);
        const threadId = requireNumber(args, 'threadId');
        await prService().resolveThread(prId, threadId);
        return { prId, threadId, resolved: true };
      },
    },
    {
      name: 'config_show',
      description:
        'Show the active flowlane profile, providers, and repository, so you know which project the tools act on. Secrets are never returned.',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      handler() {
        const cfg = configService();
        if (!cfg.exists()) {
          return {
            configured: false,
            message: 'flowlane is not configured on this machine. Run `flowlane init`, then restart the MCP server.',
          };
        }

        const { valid, missing } = cfg.validate();
        const ticketProvider = safeProvider(() => cfg.getTicketProvider());
        const vcsProvider = safeProvider(() => cfg.getVcsProvider());
        const ticketBlock = ticketProvider ? cfg.getProviderConfig(ticketProvider) : undefined;
        const vcsBlock = vcsProvider ? cfg.getProviderConfig(vcsProvider) : undefined;

        return {
          configured: valid,
          missing,
          profile: cfg.getActiveProfileName() ?? null,
          ticketProvider: ticketProvider ?? null,
          vcsProvider: vcsProvider ?? null,
          user: ticketBlock?.user ?? null,
          baseBranch: vcsBlock?.baseBranch ?? null,
          workingDirectory: process.cwd(),
        };
      },
    },
  ];
}

function safeProvider<T>(read: () => T): T | undefined {
  try {
    return read();
  } catch {
    return undefined;
  }
}
