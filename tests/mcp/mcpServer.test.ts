import assert from 'node:assert/strict';
import test from 'node:test';
import { PassThrough } from 'node:stream';
import { createMcpServer } from '../../src/mcp/server';
import { createFlowlaneTools } from '../../src/mcp/tools';
import { handleFrame, reserveStdout, serveStdio } from '../../src/mcp/stdio';
import { LATEST_PROTOCOL_VERSION, RPC_ERROR } from '../../src/mcp/protocol';
import type { JsonRpcResponse, McpTool } from '../../src/mcp/protocol';

function tools(): McpTool[] {
  return [
    {
      name: 'echo',
      description: 'Echo the input back.',
      inputSchema: { type: 'object', properties: { text: { type: 'string', description: 'Text.' } } },
      handler: (args) => ({ echoed: args['text'] }),
    },
    {
      name: 'plain',
      description: 'Return a plain string.',
      inputSchema: { type: 'object', properties: {} },
      handler: () => 'done',
    },
    {
      name: 'boom',
      description: 'Throw an error.',
      inputSchema: { type: 'object', properties: {} },
      handler: () => {
        throw new Error('something broke');
      },
    },
  ];
}

function server() {
  return createMcpServer({ name: 'flowlane', version: '9.9.9', instructions: 'hi', tools: tools() });
}

function resultOf(response: JsonRpcResponse | null): Record<string, unknown> {
  assert.ok(response, 'expected a response');
  assert.ok('result' in response, `expected a result, got ${JSON.stringify(response)}`);
  return response.result as Record<string, unknown>;
}

function errorOf(response: JsonRpcResponse | null): { code: number; message: string } {
  assert.ok(response, 'expected a response');
  assert.ok('error' in response, `expected an error, got ${JSON.stringify(response)}`);
  return response.error;
}

test('initialize echoes a protocol version the server supports', async () => {
  const response = await server().handleMessage({
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'test', version: '0' } },
  });

  const result = resultOf(response);
  assert.equal(result['protocolVersion'], '2024-11-05');
  assert.deepEqual(result['capabilities'], { tools: { listChanged: false } });
  assert.deepEqual(result['serverInfo'], { name: 'flowlane', version: '9.9.9' });
  assert.equal(result['instructions'], 'hi');
});

test('initialize falls back to the latest protocol version for unknown requests', async () => {
  const response = await server().handleMessage({
    jsonrpc: '2.0',
    id: 'abc',
    method: 'initialize',
    params: { protocolVersion: '1999-01-01' },
  });

  const result = resultOf(response);
  assert.equal(result['protocolVersion'], LATEST_PROTOCOL_VERSION);
  assert.equal(response?.id, 'abc');
});

test('notifications never receive a response', async () => {
  const mcp = server();
  assert.equal(await mcp.handleMessage({ jsonrpc: '2.0', method: 'notifications/initialized' }), null);
  assert.equal(await mcp.handleMessage({ jsonrpc: '2.0', method: 'notifications/cancelled', params: {} }), null);
});

test('tools/list returns every tool definition without handlers', async () => {
  const result = resultOf(await server().handleMessage({ jsonrpc: '2.0', id: 2, method: 'tools/list' }));
  const listed = result['tools'] as Array<Record<string, unknown>>;

  assert.deepEqual(listed.map((tool) => tool['name']), ['echo', 'plain', 'boom']);
  assert.equal(listed[0]?.['description'], 'Echo the input back.');
  assert.equal((listed[0]?.['inputSchema'] as Record<string, unknown>)['type'], 'object');
  assert.equal('handler' in (listed[0] ?? {}), false);
});

test('tools/call serializes structured results as JSON text', async () => {
  const response = await server().handleMessage({
    jsonrpc: '2.0',
    id: 3,
    method: 'tools/call',
    params: { name: 'echo', arguments: { text: 'hello' } },
  });

  const result = resultOf(response) as { content: Array<{ type: string; text: string }>; isError: boolean };
  assert.equal(result.isError, false);
  assert.equal(result.content.length, 1);
  assert.equal(result.content[0]?.type, 'text');
  assert.deepEqual(JSON.parse(result.content[0]!.text), { echoed: 'hello' });
});

test('tools/call returns string results verbatim', async () => {
  const result = resultOf(
    await server().handleMessage({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'plain' } }),
  ) as { content: Array<{ text: string }> };

  assert.equal(result.content[0]?.text, 'done');
});

test('tools/call reports handler failures as tool errors instead of protocol errors', async () => {
  const response = await server().handleMessage({
    jsonrpc: '2.0',
    id: 5,
    method: 'tools/call',
    params: { name: 'boom' },
  });

  const result = resultOf(response) as { content: Array<{ text: string }>; isError: boolean };
  assert.equal(result.isError, true);
  assert.match(result.content[0]?.text ?? '', /something broke/);
});

test('tools/call rejects unknown tools and malformed arguments', async () => {
  const unknown = await server().handleMessage({
    jsonrpc: '2.0',
    id: 6,
    method: 'tools/call',
    params: { name: 'nope' },
  });
  assert.equal(errorOf(unknown).code, RPC_ERROR.invalidParams);

  const badArgs = await server().handleMessage({
    jsonrpc: '2.0',
    id: 7,
    method: 'tools/call',
    params: { name: 'echo', arguments: [1, 2] },
  });
  assert.equal(errorOf(badArgs).code, RPC_ERROR.invalidParams);
});

test('unknown methods produce a method-not-found error', async () => {
  const response = await server().handleMessage({ jsonrpc: '2.0', id: 8, method: 'resources/list' });
  const error = errorOf(response);
  assert.equal(error.code, RPC_ERROR.methodNotFound);
  assert.match(error.message, /resources\/list/);
});

test('malformed messages are rejected as invalid requests', async () => {
  const mcp = server();
  assert.equal(errorOf(await mcp.handleMessage({ jsonrpc: '2.0', id: 9 })).code, RPC_ERROR.invalidRequest);
  assert.equal(errorOf(await mcp.handleMessage('nope')).code, RPC_ERROR.invalidRequest);
  assert.equal(errorOf(await mcp.handleMessage({ id: 10, method: 'ping' })).code, RPC_ERROR.invalidRequest);
});

test('the flowlane tool registry is well formed and unique', () => {
  const flowlaneTools = createFlowlaneTools();
  const names = flowlaneTools.map((tool) => tool.name);

  assert.ok(flowlaneTools.length >= 10);
  assert.equal(new Set(names).size, names.length);

  for (const tool of flowlaneTools) {
    assert.match(tool.name, /^[a-z][a-z0-9_]*$/, `unexpected tool name: ${tool.name}`);
    assert.ok(tool.description.length > 10, `tool ${tool.name} needs a description`);
    assert.equal(tool.inputSchema.type, 'object');
    assert.equal(tool.inputSchema.additionalProperties, false);
    for (const required of tool.inputSchema.required ?? []) {
      assert.ok(
        Object.prototype.hasOwnProperty.call(tool.inputSchema.properties, required),
        `tool ${tool.name} requires "${required}" but does not declare it`,
      );
    }
  }
});

test('handleFrame turns a line into a JSON-RPC response and reports parse errors', async () => {
  const ok = await handleFrame(server(), '{"jsonrpc":"2.0","id":1,"method":"ping"}');
  assert.deepEqual(resultOf(ok), {});

  assert.equal(await handleFrame(server(), '   '), null);

  const bad = await handleFrame(server(), 'not json');
  assert.equal(errorOf(bad).code, RPC_ERROR.parse);
  assert.equal(bad?.id, null);
});

test('serveStdio reads newline-delimited frames and writes one line per response', async () => {
  const input = new PassThrough();
  const frames: string[] = [];

  const done = serveStdio(server(), { input, write: (frame) => frames.push(frame) });

  input.write('{"jsonrpc":"2.0","id":1,"method":"tools/list"}');
  input.write('\n{"jsonrpc":"2.0","id":2,"method":"pi');
  input.write('ng"}\n\n');
  input.end();

  await done;

  assert.equal(frames.length, 2);
  for (const frame of frames) assert.equal(frame.includes('\n'), false, 'frames must be single lines');

  const first = JSON.parse(frames[0]!) as JsonRpcResponse;
  const second = JSON.parse(frames[1]!) as JsonRpcResponse;
  assert.equal(first.id, 1);
  assert.equal(second.id, 2);
  assert.deepEqual(resultOf(second), {});
});

test('reserveStdout keeps non-protocol output off the protocol stream', () => {
  const stdout = process.stdout;
  const originalWrite = stdout.write;
  const stderrWrites: string[] = [];
  const originalStderrWrite = process.stderr.write;

  try {
    const writeFrame = reserveStdout();
    process.stderr.write = ((chunk: unknown) => {
      stderrWrites.push(String(chunk));
      return true;
    }) as typeof process.stderr.write;

    process.stdout.write('noise from a library\n');

    assert.equal(stderrWrites.join(''), 'noise from a library\n');
    assert.equal(typeof writeFrame, 'function');
  } finally {
    process.stdout.write = originalWrite;
    process.stderr.write = originalStderrWrite;
  }
});
