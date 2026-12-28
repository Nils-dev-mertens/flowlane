export const JSONRPC_VERSION = '2.0';

export const SUPPORTED_PROTOCOL_VERSIONS = ['2024-11-05', '2025-03-26', '2025-06-18'] as const;

export const LATEST_PROTOCOL_VERSION: string =
  SUPPORTED_PROTOCOL_VERSIONS[SUPPORTED_PROTOCOL_VERSIONS.length - 1];

export const RPC_ERROR = {
  parse: -32700,
  invalidRequest: -32600,
  methodNotFound: -32601,
  invalidParams: -32602,
  internal: -32603,
} as const;

export type JsonRpcId = string | number | null;

export interface RpcErrorObject {
  code: number;
  message: string;
  data?: unknown;
}

export type JsonRpcResponse =
  | { jsonrpc: typeof JSONRPC_VERSION; id: JsonRpcId; result: unknown }
  | { jsonrpc: typeof JSONRPC_VERSION; id: JsonRpcId; error: RpcErrorObject };

export interface InputProperty {
  type: 'string' | 'number' | 'integer' | 'boolean' | 'array' | 'object';
  description: string;
  items?: { type: 'string' };
}

export interface InputSchema {
  type: 'object';
  properties: Record<string, InputProperty>;
  required?: string[];
  additionalProperties?: false;
}

export type ToolArguments = Record<string, unknown>;

export interface McpContent {
  type: 'text';
  text: string;
}

export interface McpToolResult {
  content: McpContent[];
  isError?: boolean;
}

export interface McpToolDefinition {
  name: string;
  description: string;
  inputSchema: InputSchema;
}

export interface McpTool extends McpToolDefinition {
  handler(args: ToolArguments): unknown;
}

export function successResponse(id: JsonRpcId, result: unknown): JsonRpcResponse {
  return { jsonrpc: JSONRPC_VERSION, id, result };
}

export function errorResponse(id: JsonRpcId, code: number, message: string): JsonRpcResponse {
  return { jsonrpc: JSONRPC_VERSION, id, error: { code, message } };
}
