import { createMcpServer } from '../mcp/server';
import { createFlowlaneTools } from '../mcp/tools';
import { reserveStdout, serveStdio } from '../mcp/stdio';

const INSTRUCTIONS = [
  'flowlane drives one ticket → branch → pull request workflow from the terminal.',
  '',
  'Tools act on the flowlane configuration of the machine running this server (see config_show)',
  'and on the git repository of its working directory. Ticket and PR IDs default to the ID',
  'parsed from the current branch when you omit them.',
  '',
  'Typical loop: ticket_list → ticket_describe → start_work → edit, commit and push with your',
  'own tools → pr_create → pr_list → pr_threads → pr_comment / pr_thread_reply / pr_thread_resolve.',
  '',
  'Only the stdio protocol is written to stdout; logs go to stderr.',
].join('\n');

export async function mcpCommand(): Promise<void> {
  const writeFrame = reserveStdout();

  const server = createMcpServer({
    name: 'flowlane',
    version: (require('../../package.json') as { version: string }).version,
    instructions: INSTRUCTIONS,
    tools: createFlowlaneTools(),
  });

  process.stderr.write(`flowlane mcp: serving ${server.tools.length} tools on stdio\n`);

  await serveStdio(server, { write: writeFrame });
}
