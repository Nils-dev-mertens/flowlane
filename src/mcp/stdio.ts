import { errMsg } from '../utils/errors';
import { RPC_ERROR, errorResponse } from './protocol';
import type { JsonRpcResponse } from './protocol';
import type { McpServer } from './server';

export interface StdioOptions {
  write(frame: string): void;
  input?: NodeJS.ReadableStream;
}

export async function handleFrame(server: McpServer, line: string): Promise<JsonRpcResponse | null> {
  const frame = line.trim();
  if (frame === '') return null;

  let message: unknown;
  try {
    message = JSON.parse(frame);
  } catch (err: unknown) {
    return errorResponse(null, RPC_ERROR.parse, `Parse error: ${errMsg(err)}`);
  }

  return await server.handleMessage(message);
}

export function serveStdio(server: McpServer, options: StdioOptions): Promise<void> {
  const input = options.input ?? process.stdin;

  return new Promise<void>((resolve) => {
    let buffer = '';
    let pending: Promise<void> = Promise.resolve();

    const dispatch = (line: string): void => {
      pending = pending.then(async () => {
        const response = await handleFrame(server, line);
        if (response) options.write(JSON.stringify(response));
      }).catch((err: unknown) => {
        process.stderr.write(`flowlane mcp: ${errMsg(err)}\n`);
      });
    };

    input.setEncoding?.('utf8');
    input.on('data', (chunk: string) => {
      buffer += chunk;
      let newline = buffer.indexOf('\n');
      while (newline !== -1) {
        const line = buffer.slice(0, newline);
        buffer = buffer.slice(newline + 1);
        dispatch(line);
        newline = buffer.indexOf('\n');
      }
    });
    input.on('end', () => {
      if (buffer.trim() !== '') dispatch(buffer);
      buffer = '';
      void pending.then(() => resolve());
    });
  });
}

export function reserveStdout(): (frame: string) => void {
  const stdout = process.stdout;
  const writeToProtocolStream = stdout.write.bind(stdout);

  stdout.write = ((chunk: unknown, ...rest: unknown[]): boolean =>
    (process.stderr.write as unknown as (c: unknown, ...r: unknown[]) => boolean)(chunk, ...rest)
  ) as typeof stdout.write;

  return (frame: string) => {
    writeToProtocolStream(frame + '\n');
  };
}
