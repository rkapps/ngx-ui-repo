import type { Schema } from '../../services/admin-config.service';
import { filesByPath, normalize } from '../admin-config/agent-import';

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** An entry of a `schemas.json`: a `Schema`, with the document either inline or in the file `schema_json_path` names. */
type SchemaEntry = Omit<Schema, 'schema_json'> & { schema_json?: string; schema_json_path?: string };

/**
 * Schema entries from `schemas.json` text — `{ "schemas": [...] }`, a JSON array, or a single schema —
 * or an error message. Checks the fields the table needs; the backend validates the rest.
 */
function parseSchemaEntries(text: string): SchemaEntry[] | string {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return 'The file is not valid JSON.';
  }
  const wrapped = isObject(json) && Array.isArray(json['schemas']) ? json['schemas'] : json;
  const list = Array.isArray(wrapped) ? wrapped : [wrapped];
  if (!list.length) return 'The file has no schemas.';
  for (const [i, s] of list.entries()) {
    const where = `Schema ${i + 1}`;
    if (!isObject(s)) return `${where} is not an object.`;
    if (typeof s['id'] !== 'string' || !s['id']) return `${where} needs an "id".`;
    if (typeof s['name'] !== 'string' || !s['name']) return `${where} (${s['id']}) needs a "name".`;
    if (s['description'] != null && typeof s['description'] !== 'string') return `${where} (${s['id']}): "description" must be a string.`;
    if (s['origin'] !== 'system' && s['origin'] !== 'client') return `${where} (${s['id']}): "origin" must be "system" or "client".`;
    if (typeof s['enabled'] !== 'boolean') return `${where} (${s['id']}) needs "enabled" (true/false).`;
    if (typeof s['schema_json_path'] !== 'string' && typeof s['schema_json'] !== 'string') {
      return `${where} (${s['id']}) needs "schema_json_path" (or an inline "schema_json").`;
    }
  }
  return list as SchemaEntry[];
}

/** Every `schemas.json` in a picked folder, as paths inside it, sorted. */
export function schemasFilesIn(files: readonly File[]): string[] {
  return [...filesByPath(files).keys()].filter(p => p.split('/').pop() === 'schemas.json').sort();
}

/**
 * Schemas from a picked config folder (an `<input webkitdirectory>` file list), resolved the way the
 * backend's startup loader does: each `schemas.json` entry's `schema_json_path` is read relative to
 * the folder holding that `schemas.json` (`..` allowed), parsed and stored compactly as `schema_json`;
 * the path itself is dropped. An entry with an inline `schema_json` keeps it. Returns an error
 * message instead when a file is missing or isn't valid JSON, or two entries share an id.
 */
export async function resolveSchemasFolder(files: readonly File[]): Promise<Schema[] | string> {
  const byPath = filesByPath(files);
  const schemaFiles = schemasFilesIn(files);
  if (!schemaFiles.length) return 'No schemas.json found in the folder.';

  const resolved: Schema[] = [];
  const sourceOf = new Map<string, string>();
  for (const path of schemaFiles) {
    const entries = parseSchemaEntries(await byPath.get(path)!.text());
    if (typeof entries === 'string') return `${path}: ${entries}`;
    const dir = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '';

    for (const entry of entries) {
      const other = sourceOf.get(entry.id);
      if (other) return `Schema "${entry.id}" is in both ${other} and ${path}.`;
      sourceOf.set(entry.id, path);

      const { schema_json_path: schemaPath, schema_json: inline, ...rest } = entry;
      let text = inline;
      if (schemaPath) {
        const key = normalize(dir ? `${dir}/${schemaPath}` : schemaPath);
        const file = key ? byPath.get(key) : undefined;
        if (!file) return `${path}: schema "${entry.id}": file "${schemaPath}" was not found.`;
        text = await file.text();
      }
      try {
        resolved.push({ ...rest, schema_json: JSON.stringify(JSON.parse(text ?? '')) });
      } catch {
        return `${path}: schema "${entry.id}": ${schemaPath ? `"${schemaPath}"` : 'schema_json'} is not valid JSON.`;
      }
    }
  }
  return resolved;
}
