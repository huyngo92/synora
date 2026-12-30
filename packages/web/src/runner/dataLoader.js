'use strict';

const fs = require('fs');
const path = require('path');

/**
 * DataLoader — loads test data from JSON/CSV files and resolves ${...} interpolation.
 *
 * Variable syntax:
 *   ${key}                  — look up key in vars map
 *   ${a.b.c}               — nested path lookup
 *   ${data.users[0].name}  — array index supported
 *   ${ENV_VAR}              — falls back to process.env if not in vars
 *   ${KEY:-default}         — default value if key is missing
 */
class DataLoader {
  constructor(flowDir, { allowEnv = true } = {}) {
    this._flowDir = flowDir; // directory of the YAML file being run
    this._vars = {};         // flat runtime var store
    this._allowEnv = allowEnv;
    this._captured = new Set();
  }

  /** Load a data file and merge into vars under the given namespace */
  loadFile(filePath, namespace) {
    const absPath = path.isAbsolute(filePath)
      ? filePath
      : path.resolve(this._flowDir, filePath);

    if (!fs.existsSync(absPath))
      throw new Error(`Data file not found: ${absPath}`);

    const ext = path.extname(absPath).toLowerCase();
    let data;
    if (ext === '.json') {
      data = JSON.parse(fs.readFileSync(absPath, 'utf-8'));
    } else if (ext === '.csv') {
      data = _parseCsv(fs.readFileSync(absPath, 'utf-8'));
    } else {
      throw new Error(`Unsupported data file format: ${ext} (supported: .json, .csv)`);
    }

    if (namespace)
      this.set(namespace, data);
    else {
      for (const [key, value] of Object.entries(data && typeof data === 'object' && !Array.isArray(data) ? data : { data })) {
        assertSegment(key);
        this._vars[key] = value;
      }
    }
  }

  /** Set a variable at a dot-notation path */
  set(path, value) {
    _setPath(this._vars, path, value);
    const normalized = path.replace(/\[(\d+)\]/g, '.$1');
    for (const captured of this._captured) {
      if (captured === normalized || captured.startsWith(normalized + '.') || normalized.startsWith(captured + '.'))
        this._captured.delete(captured);
    }
  }

  setCaptured(path, value) {
    this.set(path, value);
    this._captured.add(path.replace(/\[(\d+)\]/g, '.$1'));
  }

  wasCaptured(path) { return this._captured.has(path.replace(/\[(\d+)\]/g, '.$1')); }

  /** Get a variable at a dot-notation path */
  get(dotPath) {
    return _getPath(this._vars, dotPath);
  }

  /** Get the full vars snapshot */
  getAll() {
    return this._vars;
  }

  /**
   * Resolve all ${...} interpolations in a string.
   * Returns the original value if it's not a string.
   */
  resolve(value) {
    if (typeof value !== 'string')
      return value;

    return value.replace(/\$\{([^}]+)\}/g, (match, expr) => {
      // Handle ${KEY:-default}
      const [keyPart, ...rest] = expr.split(':-');
      const defaultVal = rest.join(':-'); // in case default itself has :-
      const key = keyPart.trim();

      // Try vars first, then process.env
      let resolved = _getPath(this._vars, key);
      if (resolved === undefined && this._allowEnv)
        resolved = process.env[key];
      if (resolved === undefined)
        resolved = defaultVal !== undefined ? defaultVal : match; // keep original if unresolved

      return String(resolved);
    });
  }

  /** Recursively resolve all ${...} in an object/array/string */
  resolveDeep(obj) {
    if (typeof obj === 'string')
      return this.resolve(obj);
    if (Array.isArray(obj))
      return obj.map(item => this.resolveDeep(item));
    if (obj !== null && typeof obj === 'object') {
      const result = {};
      for (const [k, v] of Object.entries(obj)) {
        assertSegment(k);
        result[k] = this.resolveDeep(v);
      }
      return result;
    }
    return obj;
  }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function _getPath(obj, dotPath) {
  // Support array indexing: users[0].name → users.0.name
  const normalized = dotPath.replace(/\[(\d+)\]/g, '.$1');
  const parts = normalized.split('.');
  parts.forEach(assertSegment);
  let cur = obj;
  for (const part of parts) {
    if (cur === null || cur === undefined || !Object.hasOwn(Object(cur), part))
      return undefined;
    cur = cur[part];
  }
  return cur;
}

function _setPath(obj, dotPath, value) {
  const normalized = dotPath.replace(/\[(\d+)\]/g, '.$1');
  const parts = normalized.split('.');
  parts.forEach(assertSegment);
  let cur = obj;
  for (let i = 0; i < parts.length - 1; i++) {
    const p = parts[i];
    if (!Object.hasOwn(cur, p) || cur[p] === null || typeof cur[p] !== 'object')
      cur[p] = {};
    cur = cur[p];
  }
  cur[parts[parts.length - 1]] = value;
}

function assertSegment(key) {
  if (!key || ['__proto__', 'constructor', 'prototype'].includes(key)) throw new Error('Unsafe variable path');
}

function _parseCsv(content) {
  const lines = content.trim().split('\n');
  if (lines.length < 2) return [];
  const headers = lines[0].split(',').map(h => h.trim().replace(/^"|"$/g, ''));
  return lines.slice(1).map(line => {
    const values = line.split(',').map(v => v.trim().replace(/^"|"$/g, ''));
    const row = {};
    headers.forEach((h, i) => { assertSegment(h); row[h] = values[i] ?? ''; });
    return row;
  });
}

module.exports = { DataLoader };
