import type { ToolArguments } from './protocol';

export function requireString(args: ToolArguments, name: string): string {
  const value = args[name];
  if (typeof value !== 'string' || value.trim() === '') {
    throw new Error(`"${name}" is required and must be a non-empty string.`);
  }
  return value.trim();
}

export function optionalString(args: ToolArguments, name: string): string | undefined {
  const value = args[name];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') throw new Error(`"${name}" must be a string.`);
  const trimmed = value.trim();
  return trimmed === '' ? undefined : trimmed;
}

export function optionalNumber(args: ToolArguments, name: string): number | undefined {
  const value = args[name];
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value))) {
    return Number(value);
  }
  throw new Error(`"${name}" must be a number.`);
}

export function requireNumber(args: ToolArguments, name: string): number {
  const value = optionalNumber(args, name);
  if (value === undefined) throw new Error(`"${name}" is required and must be a number.`);
  return value;
}

export function optionalBoolean(args: ToolArguments, name: string): boolean | undefined {
  const value = args[name];
  if (value === undefined || value === null) return undefined;
  if (typeof value === 'boolean') return value;
  throw new Error(`"${name}" must be a boolean.`);
}

export function optionalStringArray(args: ToolArguments, name: string): string[] | undefined {
  const value = args[name];
  if (value === undefined || value === null) return undefined;
  if (typeof value === 'string') {
    const list = value.split(',').map((entry) => entry.trim()).filter(Boolean);
    return list.length > 0 ? list : undefined;
  }
  if (Array.isArray(value) && value.every((entry) => typeof entry === 'string')) {
    const list = (value as string[]).map((entry) => entry.trim()).filter(Boolean);
    return list.length > 0 ? list : undefined;
  }
  throw new Error(`"${name}" must be an array of strings.`);
}
