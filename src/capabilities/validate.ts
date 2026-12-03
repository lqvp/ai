import type { OpenaiFunctionParameters } from '@/modules/aichat/types.js';

type JsonSchema = Record<string, unknown>;

function typeMatches(value: unknown, type: unknown): boolean {
  if (typeof type !== 'string') return true;
  switch (type) {
    case 'string':
      return typeof value === 'string';
    case 'number':
      return typeof value === 'number' && Number.isFinite(value);
    case 'integer':
      return typeof value === 'number' && Number.isInteger(value);
    case 'boolean':
      return typeof value === 'boolean';
    case 'array':
      return Array.isArray(value);
    case 'object':
      return (
        value != null && typeof value === 'object' && !Array.isArray(value)
      );
    case 'null':
      return value === null;
    default:
      return false;
  }
}

function validateValue(
  value: unknown,
  schema: JsonSchema,
  path: string,
  issues: string[]
): void {
  const type = schema.type;
  if (!typeMatches(value, type)) {
    issues.push(`${path} は ${String(type)} である必要があります`);
    return;
  }

  if (Array.isArray(schema.enum) && !schema.enum.includes(value)) {
    issues.push(
      `${path} は ${schema.enum.map(String).join(' / ')} のいずれかである必要があります`
    );
  }

  if (typeof value === 'number') {
    if (typeof schema.minimum === 'number' && value < schema.minimum) {
      issues.push(`${path} は ${schema.minimum} 以上である必要があります`);
    }
    if (typeof schema.maximum === 'number' && value > schema.maximum) {
      issues.push(`${path} は ${schema.maximum} 以下である必要があります`);
    }
  }

  if (typeof value === 'string') {
    if (
      typeof schema.minLength === 'number' &&
      value.length < schema.minLength
    ) {
      issues.push(
        `${path} は ${schema.minLength} 文字以上である必要があります`
      );
    }
    if (
      typeof schema.maxLength === 'number' &&
      value.length > schema.maxLength
    ) {
      issues.push(
        `${path} は ${schema.maxLength} 文字以下である必要があります`
      );
    }
  }

  if (Array.isArray(value)) {
    if (typeof schema.minItems === 'number' && value.length < schema.minItems) {
      issues.push(`${path} は ${schema.minItems} 件以上である必要があります`);
    }
    if (typeof schema.maxItems === 'number' && value.length > schema.maxItems) {
      issues.push(`${path} は ${schema.maxItems} 件以下である必要があります`);
    }
    const itemSchema = schema.items;
    if (itemSchema != null && typeof itemSchema === 'object') {
      value.forEach((item, index) =>
        validateValue(
          item,
          itemSchema as JsonSchema,
          `${path}[${index}]`,
          issues
        )
      );
    }
  }

  if (value != null && typeof value === 'object' && !Array.isArray(value)) {
    const properties = schema.properties;
    if (properties != null && typeof properties === 'object') {
      const objectValue = value as Record<string, unknown>;
      const required = Array.isArray(schema.required) ? schema.required : [];
      for (const key of required) {
        if (typeof key === 'string' && objectValue[key] === undefined) {
          issues.push(`${path}.${key} は必須です`);
        }
      }
      for (const [key, childSchema] of Object.entries(
        properties as Record<string, unknown>
      )) {
        if (objectValue[key] === undefined) continue;
        if (childSchema != null && typeof childSchema === 'object') {
          validateValue(
            objectValue[key],
            childSchema as JsonSchema,
            `${path}.${key}`,
            issues
          );
        }
      }
    }
  }
}

/** OpenAI function parameters のうち、このbotで使うJSON Schema subsetを検証する。 */
export function validateCapabilityArguments(
  parameters: OpenaiFunctionParameters,
  args: Record<string, unknown>
): string[] {
  const issues: string[] = [];
  validateValue(args, parameters as unknown as JsonSchema, 'arguments', issues);
  return issues;
}
