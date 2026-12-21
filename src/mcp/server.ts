import { errMsg } from '../utils/errors';
import {
  JSONRPC_VERSION,
  LATEST_PROTOCOL_VERSION,
  RPC_ERROR,
  SUPPORTED_PROTOCOL_VERSIONS,
  errorResponse,
  successResponse,
} from './protocol';
import type {
  JsonRpcId,
  JsonRpcResponse,
  McpTool,
  McpToolDefinition,
  ToolArguments,
} from './protocol';

export interface McpServerOptions {
  name: string;
  version: string;
  instructions?: string;
  tools: McpTool[];
}

export interface McpServer {
  readonly tools: readonly McpTool[];
  handleMessage(message: unknown): Promise<JsonRpcResponse | null>;
}

export function createMcpServer(options: McpServerOptions): McpServer {
  const tools: McpTool[] = [...options.tools];
  const toolsByName = new Map(tools.map((tool) => [tool.name, tool]));

  function negotiateProtocolVersion(params: unknown): string {
    const requested = isObject(params) ? params['protocolVersion'] : undefined;
    if (typeof requested !== 'string') return LATEST_PROTOCOL_VERSION;
    if ((SUPPORTED_PROTOCOL_VERSIONS as readonly string[]).includes(requested)) return requested;
    return LATEST_PROTOCOL_VERSION;
  }

  function initializeResult(params: unknown): Record<string, unknown> {
    const result: Record<string, unknown> = {
      protocolVersion: negotiateProtocolVersion(params),
      capabilities: { tools: { listChanged: false } },
      serverInfo: { name: options.name, version: options.version },
    };
    if (options.instructions) result['instructions'] = options.instructions;
    return result;
  }

  function listResult(): { tools: McpToolDefinition[] } {
    return {
      tools: tools.map((tool) => ({
        name: tool.name,
        description: tool.description,
        inputSchema: tool.inputSchema,
      })),
    };
  }

  async function callTool(id: JsonRpcId, params: unknown): Promise<JsonRpcResponse> {
    const name = isObject(params) ? params['name'] : undefined;
    if (typeof name !== 'string' || name.trim() === '') {
      return errorResponse(id, RPC_ERROR.invalidParams, 'tools/call requires a non-empty "name" string.');
    }

    const tool = toolsByName.get(name);
    if (!tool) {
      return errorResponse(id, RPC_ERROR.invalidParams, `Unknown tool: ${name}`);
    }

    const rawArguments = isObject(params) ? params['arguments'] : undefined;
    if (rawArguments !== undefined && rawArguments !== null && !isObject(rawArguments)) {
      return errorResponse(id, RPC_ERROR.invalidParams, 'Tool "arguments" must be an object.');
    }

    const args = (rawArguments ?? {}) as ToolArguments;

    try {
      const value = await tool.handler(args);
      return successResponse(id, { content: toContent(value), isError: false });
    } catch (err: unknown) {
      return successResponse(id, { content: toContent(`Error: ${errMsg(err)}`), isError: true });
    }
  }

  async function handleMessage(message: unknown): Promise<JsonRpcResponse | null> {
    if (!isObject(message)) {
      return errorResponse(null, RPC_ERROR.invalidRequest, 'Invalid JSON-RPC message.');
    }

    const hasId = Object.prototype.hasOwnProperty.call(message, 'id');
    const id = (hasId ? message['id'] : null) as JsonRpcId;
    const method = message['method'];

    if (message['jsonrpc'] !== JSONRPC_VERSION || typeof method !== 'string') {
      if (!hasId) return null;
      return errorResponse(id, RPC_ERROR.invalidRequest, 'Expected a JSON-RPC 2.0 request with a "method" string.');
    }

    if (!hasId) return null;

    switch (method) {
      case 'initialize':
        return successResponse(id, initializeResult(message['params']));
      case 'ping':
        return successResponse(id, {});
      case 'tools/list':
        return successResponse(id, listResult());
      case 'tools/call':
        return await callTool(id, message['params']);
      default:
        return errorResponse(id, RPC_ERROR.methodNotFound, `Unknown method: ${method}`);
    }
  }

  return { tools, handleMessage };
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function toContent(value: unknown): Array<{ type: 'text'; text: string }> {
  if (typeof value === 'string') return [{ type: 'text', text: value }];
  if (value === undefined) return [{ type: 'text', text: 'null' }];
  return [{ type: 'text', text: JSON.stringify(value, null, 2) }];
}
