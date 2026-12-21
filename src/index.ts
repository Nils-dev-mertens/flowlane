#!/usr/bin/env node
import 'reflect-metadata';
/**
 * flowlane — Agile board to pull request workflow automation.
 *
 * Ticket → Branch → PR
 */

import { Command } from 'commander';
import chalk from 'chalk';
import { errMsg } from './utils/errors';
import { execSync } from 'child_process';

import { setupContainer, container } from './container';
import { TOKENS }                    from './tokens';
import type { IConfigService }       from './services/interfaces/IConfigService';
import { ticketIdFromBranch }        from './utils/branch';

// Bootstrap the DI container once, before any command runs.
setupContainer();

const program = new Command();

program
  .name('flowlane')
  .description('Agile board to PR workflow automation — Ticket → Branch → PR')
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  .version((require('../package.json') as { version: string }).version);

// ── init ──────────────────────────────────────────────────────────────────────

program
  .command('init')
  .description('Interactive setup wizard — configure flowlane for your project')
  .action(async () => {
    const { initCommand } = await import('./commands/init');
    await initCommand();
  });

// ── tickets ───────────────────────────────────────────────────────────────────

program
  .command('tickets')
  .description('Browse tickets assigned to you and take action (interactive TUI)')
  .option('--user <user>', 'Override the configured user identity')
  .option('--filter <text>', 'Pre-filter by ID, title, or status (skips the TUI prompt)')
  .option('--status <status>', 'Only show tickets whose status or column matches this value')
  .option('--json', 'Output tickets as JSON')
  .action(async (opts: { user?: string; filter?: string; status?: string; json?: boolean }) => {
    await ensureConfig();
    const { ticketsCommand } = await import('./commands/tickets');
    await ticketsCommand(opts);
  });

// ── ticket ────────────────────────────────────────────────────────────────────

const ticketCmd = program
  .command('ticket')
  .description('Ticket operations');

ticketCmd
  .command('create')
  .description('Create a ticket/issue in the configured ticket provider')
  .requiredOption('--title <title>', 'Ticket title')
  .option('--description <text>', 'Ticket description/body')
  .option('--kind <kind>', 'Ticket type: issue, task, bug, or story')
  .option('--assignee <assignee>', 'Assignee login/email')
  .option('--labels <labels>', 'Comma-separated labels/tags')
  .option('--parent <parentId>', 'Parent work item ID (subtask/child link where supported)')
  .option('--json', 'Output the created ticket as JSON')
  .action(async (opts: { title: string; description?: string; kind?: string; assignee?: string; labels?: string; parent?: string; json?: boolean }) => {
    await ensureConfig();
    const { ticketCreateCommand } = await import('./commands/ticketCreate');
    await ticketCreateCommand(opts);
  });

ticketCmd
  .command('comment <text> [ticketId]')
  .description('Add a comment to a ticket (defaults to current branch ticket)')
  .option('--json', 'Output the created comment as JSON')
  .action(async (text: string, ticketId: string | undefined, opts: { json?: boolean }) => {
    await ensureConfig();
    const id = resolveTicketId(ticketId);
    if (!id) {
      console.error(chalk.red('No ticket ID provided and could not detect one from the current branch.'));
      process.exit(1);
    }
    const { ticketCommentCommand } = await import('./commands/ticketComment');
    await ticketCommentCommand(id, text, opts);
  });

ticketCmd
  .command('comments [ticketId]')
  .description('List comments on a ticket (defaults to current branch ticket)')
  .option('--json', 'Output comments as JSON')
  .action(async (ticketId: string | undefined, opts: { json?: boolean }) => {
    await ensureConfig();
    const id = resolveTicketId(ticketId);
    if (!id) {
      console.error(chalk.red('No ticket ID provided and could not detect one from the current branch.'));
      process.exit(1);
    }
    const { ticketCommentsCommand } = await import('./commands/ticketComment');
    await ticketCommentsCommand(id, opts);
  });

ticketCmd
  .command('close [ticketId]')
  .description('Close/complete a ticket (defaults to current branch ticket)')
  .option('--json', 'Output the result as JSON')
  .action(async (ticketId: string | undefined, opts: { json?: boolean }) => {
    await ensureConfig();
    const id = resolveTicketId(ticketId);
    if (!id) {
      console.error(chalk.red('No ticket ID provided and could not detect one from the current branch.'));
      process.exit(1);
    }
    const { ticketCloseCommand } = await import('./commands/ticketOps');
    await ticketCloseCommand(id, opts);
  });

ticketCmd
  .command('reopen [ticketId]')
  .description('Reopen a closed ticket (defaults to current branch ticket)')
  .option('--json', 'Output the result as JSON')
  .action(async (ticketId: string | undefined, opts: { json?: boolean }) => {
    await ensureConfig();
    const id = resolveTicketId(ticketId);
    if (!id) {
      console.error(chalk.red('No ticket ID provided and could not detect one from the current branch.'));
      process.exit(1);
    }
    const { ticketReopenCommand } = await import('./commands/ticketOps');
    await ticketReopenCommand(id, opts);
  });

ticketCmd
  .command('label <labels> [ticketId]')
  .description('Add labels/tags to a ticket (defaults to current branch ticket)')
  .option('--json', 'Output the result as JSON')
  .action(async (labels: string, ticketId: string | undefined, opts: { json?: boolean }) => {
    await ensureConfig();
    const id = resolveTicketId(ticketId);
    if (!id) {
      console.error(chalk.red('No ticket ID provided and could not detect one from the current branch.'));
      process.exit(1);
    }
    const list = labels.split(',').map((label) => label.trim()).filter(Boolean);
    if (list.length === 0) {
      console.error(chalk.red('No labels provided.'));
      process.exit(1);
    }
    const { ticketLabelCommand } = await import('./commands/ticketOps');
    await ticketLabelCommand(id, list, opts);
  });

ticketCmd
  .command('assign <assignee> [ticketId]')
  .description('Assign/reassign a ticket (defaults to current branch ticket)')
  .option('--json', 'Output the result as JSON')
  .action(async (assignee: string, ticketId: string | undefined, opts: { json?: boolean }) => {
    await ensureConfig();
    const id = resolveTicketId(ticketId);
    if (!id) {
      console.error(chalk.red('No ticket ID provided and could not detect one from the current branch.'));
      process.exit(1);
    }
    const { ticketAssignCommand } = await import('./commands/ticketOps');
    await ticketAssignCommand(id, assignee, opts);
  });

// ── branch ────────────────────────────────────────────────────────────────────

program
  .command('branch <ticketId>')
  .description('Fetch a ticket, create a branch from its title, and push it')
  .action(async (ticketId: string) => {
    await ensureConfig();
    const { branchCommand } = await import('./commands/branch');
    try {
      await branchCommand(ticketId);
    } catch (err: unknown) {
      console.error(chalk.red(`Error: ${errMsg(err)}`));
      process.exit(1);
    }
  });

// ── pr ────────────────────────────────────────────────────────────────────────

const prCmd = program
  .command('pr')
  .description('Create a pull request and link the work item (defaults to current branch ticket)');

prCmd
  .argument('[ticketId]', 'Ticket ID to link (defaults to current branch ticket)')
  .option('--draft', 'Create the pull request as a draft (non-interactive mode)')
  .action(async (ticketId?: string, opts: { draft?: boolean } = {}) => {
    await ensureConfig();
    const id = resolveTicketId(ticketId);
    if (!id) {
      const { ticketsCommand } = await import('./commands/tickets');
      await ticketsCommand({});
      return;
    }
    const { prCommand } = await import('./commands/pr');
    try {
      await prCommand(id, { draft: opts.draft });
    } catch (err: unknown) {
      console.error(chalk.red(`Error: ${errMsg(err)}`));
      process.exit(1);
    }
  });

prCmd
  .command('comment <text> [prId]')
  .description('Add a comment to a pull request (defaults to the open PR for the current branch)')
  .option('--file <path>', 'File path for an inline comment (e.g. src/foo.ts)')
  .option('--line <n>', 'Start line for an inline comment (1-based)', (v) => parseInt(v, 10))
  .option('--end-line <n>', 'End line for a multi-line inline comment (1-based)', (v) => parseInt(v, 10))
  .action(async (text: string, prId: string | undefined, opts: { file?: string; line?: number; endLine?: number }) => {
    await ensureConfig();
    const { prCommentCommand } = await import('./commands/prComment');
    try {
      await prCommentCommand(text, prId, { file: opts.file, line: opts.line, endLine: opts.endLine });
    } catch (err: unknown) {
      console.error(chalk.red(`Error: ${errMsg(err)}`));
      process.exit(1);
    }
  });

prCmd
  .command('review [prId]')
  .description('Interactive review session for a pull request (summary, threads, files, review, merge)')
  .option('--json', 'Output the PR summary, threads, and files as JSON')
  .action(async (prId?: string, opts: { json?: boolean } = {}) => {
    await ensureConfig();
    const { prReviewCommand } = await import('./commands/prReview');
    try {
      await prReviewCommand(prId, opts);
    } catch (err: unknown) {
      console.error(chalk.red(`Error: ${errMsg(err)}`));
      process.exit(1);
    }
  });

prCmd
  .command('list')
  .description('List active pull requests grouped by yours and waiting for review')
  .option('--json', 'Output PRs as JSON')
  .option('--mine', 'Only show PRs authored by you')
  .option('--draft', 'Only show draft PRs')
  .action(async (opts: { json?: boolean; mine?: boolean; draft?: boolean }) => {
    await ensureConfig();
    const { prListCommand } = await import('./commands/prList');
    try {
      await prListCommand(opts);
    } catch (err: unknown) {
      console.error(chalk.red(`Error: ${errMsg(err)}`));
      process.exit(1);
    }
  });

prCmd
  .command('open [prId]')
  .description('Open a pull request in the browser (defaults to current branch PR)')
  .action(async (prId?: string) => {
    await ensureConfig();
    const { prOpenCommand } = await import('./commands/prOpen');
    try {
      await prOpenCommand(prId);
    } catch (err: unknown) {
      console.error(chalk.red(`Error: ${errMsg(err)}`));
      process.exit(1);
    }
  });

prCmd
  .command('approve [prId]')
  .description('Approve a pull request (defaults to current branch PR)')
  .action(async (prId?: string) => {
    await ensureConfig();
    const { prApproveCommand } = await import('./commands/prVote');
    try {
      await prApproveCommand(prId);
    } catch (err: unknown) {
      console.error(chalk.red(`Error: ${errMsg(err)}`));
      process.exit(1);
    }
  });

prCmd
  .command('vote [prId]')
  .description('Interactively vote on a pull request (approve / reject / etc.)')
  .action(async (prId?: string) => {
    await ensureConfig();
    const { prVoteCommand } = await import('./commands/prVote');
    try {
      await prVoteCommand(prId);
    } catch (err: unknown) {
      console.error(chalk.red(`Error: ${errMsg(err)}`));
      process.exit(1);
    }
  });

prCmd
  .command('complete [prId]')
  .description('Complete (merge) a pull request with a chosen merge strategy')
  .action(async (prId?: string) => {
    await ensureConfig();
    const { prCompleteCommand } = await import('./commands/prComplete');
    try {
      await prCompleteCommand(prId);
    } catch (err: unknown) {
      console.error(chalk.red(`Error: ${errMsg(err)}`));
      process.exit(1);
    }
  });

prCmd
  .command('abandon [prId]')
  .description('Abandon a pull request (defaults to current branch PR)')
  .action(async (prId?: string) => {
    await ensureConfig();
    const { prAbandonCommand } = await import('./commands/prAbandon');
    try {
      await prAbandonCommand(prId);
    } catch (err: unknown) {
      console.error(chalk.red(`Error: ${errMsg(err)}`));
      process.exit(1);
    }
  });

prCmd
  .command('publish [prId]')
  .description('Publish a draft PR as ready for review (defaults to current branch PR)')
  .action(async (prId?: string) => {
    await ensureConfig();
    const { prPublishCommand } = await import('./commands/prPublish');
    try {
      await prPublishCommand(prId);
    } catch (err: unknown) {
      console.error(chalk.red(`Error: ${errMsg(err)}`));
      process.exit(1);
    }
  });

const threadsCmd = prCmd
  .command('threads [prId]')
  .description('Show active comment threads on a pull request')
  .option('--all', 'Include resolved and closed threads')
  .option('--json', 'Output threads as JSON')
  .action(async (prId?: string, opts: { all?: boolean; json?: boolean } = {}) => {
    await ensureConfig();
    const { prThreadsCommand } = await import('./commands/prThreads');
    try {
      await prThreadsCommand(prId, { all: opts.all, json: opts.json });
    } catch (err: unknown) {
      console.error(chalk.red(`Error: ${errMsg(err)}`));
      process.exit(1);
    }
  });

threadsCmd
  .command('resolve <threadId> [prId]')
  .description('Resolve a comment thread by its ID')
  .action(async (threadId: string, prId?: string) => {
    await ensureConfig();
    const { prResolveThreadCommand } = await import('./commands/prResolveThread');
    try {
      await prResolveThreadCommand(threadId, prId);
    } catch (err: unknown) {
      console.error(chalk.red(`Error: ${errMsg(err)}`));
      process.exit(1);
    }
  });

threadsCmd
  .command('reply <threadId> <text> [prId]')
  .description('Reply to a comment thread by its ID')
  .action(async (threadId: string, text: string, prId?: string) => {
    await ensureConfig();
    const { prReplyThreadCommand } = await import('./commands/prReplyThread');
    try {
      await prReplyThreadCommand(threadId, text, prId);
    } catch (err: unknown) {
      console.error(chalk.red(`Error: ${errMsg(err)}`));
      process.exit(1);
    }
  });

prCmd
  .command('files [prId]')
  .description('Review changed files in a PR — view diffs and post inline comments')
  .option('--json', 'Output changed files as JSON')
  .action(async (prId?: string, opts: { json?: boolean } = {}) => {
    await ensureConfig();
    const { prFilesCommand } = await import('./commands/prFiles');
    try {
      await prFilesCommand(prId, opts);
    } catch (err: unknown) {
      console.error(chalk.red(`Error: ${errMsg(err)}`));
      process.exit(1);
    }
  });

// ── review ────────────────────────────────────────────────────────────────────

program
  .command('review [ticketId]')
  .description('Set a ticket status to "Ready for Review" (defaults to current branch ticket)')
  .option('--status <status>', 'Custom status string to set')
  .action(async (ticketId: string | undefined, opts: { status?: string }) => {
    await ensureConfig();
    const id = resolveTicketId(ticketId);
    if (!id) {
      const { ticketsCommand } = await import('./commands/tickets');
      await ticketsCommand({});
      return;
    }
    const { reviewCommand } = await import('./commands/review');
    try {
      await reviewCommand(id, { status: opts.status });
    } catch (err: unknown) {
      console.error(chalk.red(`Error: ${errMsg(err)}`));
      process.exit(1);
    }
  });

// ── describe ──────────────────────────────────────────────────────────────────

program
  .command('describe [ticketId]')
  .description('Show the full description of a ticket (defaults to current branch ticket)')
  .option('--json', 'Output ticket as JSON')
  .action(async (ticketId?: string, opts: { json?: boolean } = {}) => {
    await ensureConfig();
    const id = resolveTicketId(ticketId);
    if (!id) {
      console.error(chalk.red('No ticket ID provided and could not detect one from the current branch.'));
      process.exit(1);
    }
    const { describeCommand } = await import('./commands/describe');
    try {
      await describeCommand(id, opts);
    } catch (err: unknown) {
      console.error(chalk.red(`Error: ${errMsg(err)}`));
      process.exit(1);
    }
  });

// ── start ─────────────────────────────────────────────────────────────────────

program
  .command('start <ticketId>')
  .description('Full workflow: set ticket active → create branch → push')
  .action(async (ticketId: string) => {
    await ensureConfig();
    const { startCommand } = await import('./commands/start');
    await startCommand(ticketId);
  });

// ── mcp ───────────────────────────────────────────────────────────────────────

program
  .command('mcp')
  .description('Run a local Model Context Protocol server on stdio so AI agents can drive flowlane')
  .action(async () => {
    const { mcpCommand } = await import('./commands/mcp');
    await mcpCommand();
  });

// ── profile ───────────────────────────────────────────────────────────────────

const profileCmd = program
  .command('profile')
  .description('Manage named profiles (credentials + project settings)');

profileCmd
  .command('list')
  .description('List all profiles')
  .action(() => {
    const { profileListCommand } = require('./commands/profile') as typeof import('./commands/profile');
    profileListCommand();
  });

profileCmd
  .command('use <name>')
  .description('Set the globally active profile')
  .action((name: string) => {
    const { profileUseCommand } = require('./commands/profile') as typeof import('./commands/profile');
    profileUseCommand(name);
  });

profileCmd
  .command('add [name]')
  .description('Add a new profile (interactive wizard)')
  .action(async (name?: string) => {
    const { profileAddCommand } = await import('./commands/profile');
    await profileAddCommand(name);
  });

profileCmd
  .command('remove <name>')
  .description('Delete a profile')
  .action((name: string) => {
    const { profileRemoveCommand } = require('./commands/profile') as typeof import('./commands/profile');
    profileRemoveCommand(name);
  });

profileCmd
  .command('local')
  .description('Create / update a .flowlane file in the current repo')
  .action(async () => {
    const { profileInitLocalCommand } = await import('./commands/profile');
    await profileInitLocalCommand();
  });

// ── config ────────────────────────────────────────────────────────────────────

const configCmd = program
  .command('config')
  .description('Manage flowlane configuration');

configCmd
  .command('set <key> <value>')
  .description('Persist a config value (e.g. flowlane config set baseBranch develop)')
  .action(async (key: string, value: string) => {
    const { configSetCommand } = require('./commands/config') as typeof import('./commands/config');
    await configSetCommand(key, value);
  });

configCmd
  .command('get <key>')
  .description('Print a single config value')
  .action((key: string) => {
    const { configGetCommand } = require('./commands/config') as typeof import('./commands/config');
    configGetCommand(key);
  });

configCmd
  .command('list')
  .description('List all config values')
  .option('--json', 'Output config as JSON')
  .action((opts: { json?: boolean }) => {
    const { configListCommand } = require('./commands/config') as typeof import('./commands/config');
    configListCommand(opts);
  });

// ── Default: no args → launch interactive ticket picker ───────────────────────

if (process.argv.length === 2) {
  // Rewrite argv so commander sees the 'tickets' command.
  process.argv.push('tickets');
}

program.parse(process.argv);

// ── helpers ───────────────────────────────────────────────────────────────────

async function ensureConfig(): Promise<void> {
  const cfg = container.resolve<IConfigService>(TOKENS.ConfigService);

  if (!cfg.exists()) {
    console.log(chalk.yellow('\nNo flowlane configuration found. Starting setup wizard…\n'));
    const { initCommand } = await import('./commands/init');
    await initCommand();
    console.log('');
  }

  const { valid, missing } = cfg.validate();
  if (!valid) {
    console.error(
      chalk.red(`\nInvalid config — missing: ${missing.join(', ')}\n`) +
      `Run ${chalk.cyan('flowlane init')} to fix your configuration.`,
    );
    process.exit(1);
  }
}



/**
 * Resolves a ticket ID — uses the provided value if given, otherwise
 * attempts to parse it from the current git branch name.
 * Returns null if the branch doesn't contain a ticket ID (caller falls back to interactive flow).
 */
function resolveTicketId(ticketId?: string): string | null {
  if (ticketId) return ticketId;

  let branch: string;
  try {
    branch = execSync('git rev-parse --abbrev-ref HEAD', { encoding: 'utf8', stdio: 'pipe' }).trim();
  } catch {
    return null;
  }

  const id = ticketIdFromBranch(branch);
  if (id) {
    console.log(chalk.dim(`Using ticket ${chalk.cyan(id)} from branch "${branch}"`));
  }
  return id;
}
