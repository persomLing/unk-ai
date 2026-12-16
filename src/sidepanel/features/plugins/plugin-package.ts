import type { PluginManifest } from '../../../types/plugin-sdk.ts';
import { awaitWithAbort } from '../../../utils/abortable.ts';
import { RESERVED_PLUGIN_COMMANDS, validatePluginManifest } from './plugin-discovery.ts';

export const MAX_ZIP_BYTES = 8 * 1024 * 1024;
export const MAX_EXTRACTED_BYTES = 16 * 1024 * 1024;
export const MAX_FILE_BYTES = 2 * 1024 * 1024;
export const MAX_FILE_COUNT = 64;
export const MAX_STYLE_CHARS = 65536;

const SOURCE_ALLOWED_EXTENSIONS = new Set(['.ts', '.css', '.md', '.json', '.txt', '.svg']);
const COMPILED_ALLOWED_EXTENSIONS = new Set(['.js', '.css', '.md', '.json', '.txt', '.svg']);
const FORBIDDEN_GLOBALS = new Set([
  'chrome', 'browser', 'fetch', 'XMLHttpRequest', 'WebSocket', 'eval', 'require', 'Function',
]);
const SEMVER_PATTERN = /^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/;
const FORBIDDEN_CSS = /@(?:import|font-face|property|keyframes|namespace|page)\b|url\s*\(/i;
const DANGEROUS_KEYS = new Set(['__proto__', 'prototype', 'constructor']);
const REGEX_PREV_IDENTS = new Set([
  'return', 'throw', 'case', 'typeof', 'void', 'delete', 'await', 'yield', 'else', 'do', 'in', 'of',
]);
const REGEX_PREV_PUNCTS = new Set(['=', '(', ',', '[', '{', ':', ';', '!', '?', '&', '|', '^', '~', '+', '-', '*', '%', '<', '>', '=>']);

type Token =
  | { kind: 'ident'; value: string }
  | { kind: 'number'; value: number }
  | { kind: 'string'; value: string }
  | { kind: 'punct'; value: string };

type ZipFileInput = Pick<File, 'name' | 'size' | 'arrayBuffer'>;

export type PluginPackageFormat = 'source' | 'compiled';

export interface ParsedPluginPackage {
  format: PluginPackageFormat;
  manifest: PluginManifest;
  minHostVersion?: string;
  entryFile: 'plugin.ts' | 'plugin.js';
  files: Map<string, Uint8Array>;
  totalBytes: number;
}

export function compareSemver(left: string, right: string): number {
  const a = SEMVER_PATTERN.exec(left);
  const b = SEMVER_PATTERN.exec(right);
  if (!a || !b) throw packageError('版本号必须是 X.Y.Z 格式。');
  for (let i = 1; i <= 3; i++) {
    const diff = Number(a[i]) - Number(b[i]);
    if (diff !== 0) return diff > 0 ? 1 : -1;
  }
  return 0;
}

function assertSafeJsonObject(value: unknown, path: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw packageError(`${path} 必须是 JSON 对象。`);
  }
  for (const key of Object.keys(value)) {
    if (DANGEROUS_KEYS.has(key)) throw packageError(`${path} 包含不安全的键名 ${key}。`);
  }
  return value as Record<string, unknown>;
}

export function parseCompiledPluginManifestSource(
  source: string,
  { hostVersion }: { hostVersion?: string } = {},
): { manifest: PluginManifest; minHostVersion?: string } {
  let raw: unknown;
  try {
    raw = JSON.parse(source);
  } catch {
    throw packageError('manifest.json 不是有效的 JSON 文件。');
  }
  const obj = assertSafeJsonObject(raw, 'manifest.json');
  if (obj.packageFormat !== 2 || obj.entry !== 'plugin.js') {
    throw packageError('预编译插件包缺少 packageFormat: 2 或 entry: "plugin.js"。');
  }
  let minHostVersion: string | undefined;
  if (obj.minHostVersion !== undefined) {
    if (typeof obj.minHostVersion !== 'string' || !SEMVER_PATTERN.test(obj.minHostVersion)) {
      throw packageError('manifest.json 中的 minHostVersion 格式无效。');
    }
    minHostVersion = obj.minHostVersion;
    if (hostVersion && SEMVER_PATTERN.test(hostVersion) && compareSemver(hostVersion, minHostVersion) < 0) {
      throw packageError(`该插件需要 UNK AI v${minHostVersion} 或更高版本（当前为 v${hostVersion}）。`);
    }
  }
  const manifestInput: Record<string, unknown> = {};
  for (const key of ['apiVersion', 'id', 'version', 'name', 'description', 'exclusiveMode', 'icon', 'slashCommand', 'manual', 'compatibility', 'permissions'] as const) {
    if (obj[key] !== undefined) manifestInput[key] = obj[key];
  }
  return {
    manifest: manifestInput as unknown as PluginManifest,
    ...(minHostVersion ? { minHostVersion } : {}),
  };
}

const packageError = (message: string) => Object.assign(new Error(message), { code: 'ERR_PLUGIN_PACKAGE' });
const utf8Decoder = new TextDecoder('utf-8', { fatal: true });

function decodeUtf8(bytes: Uint8Array, path: string): string {
  try {
    return utf8Decoder.decode(bytes);
  } catch {
    throw packageError(`文件 ${path} 不是有效的 UTF-8 文本。`);
  }
}

function readStringLiteral(source: string, start: number): { value: string; next: number } {
  const quote = source[start]!;
  let index = start + 1;
  let value = '';
  while (index < source.length) {
    const ch = source[index]!;
    if (ch === quote) return { value, next: index + 1 };
    if ((quote === "'" || quote === '"') && (ch === '\n' || ch === '\r')) {
      throw packageError('清单字符串中不允许出现未转义的换行符。');
    }
    if (quote === '`' && ch === '$' && source[index + 1] === '{') {
      throw packageError('manifest.ts 不允许在字符串中使用模板插值。');
    }
    if (ch === '\\') {
      index++;
      const esc = source[index];
      if (esc === undefined) throw packageError('清单字符串转义不完整。');
      if (esc === 'n') value += '\n';
      else if (esc === 'r') value += '\r';
      else if (esc === 't') value += '\t';
      else if (esc === 'b') value += '\b';
      else if (esc === 'f') value += '\f';
      else if (esc === 'v') value += '\v';
      else if (esc === '0' && !/[0-9]/.test(source[index + 1] ?? '')) value += '\0';
      else if (esc === 'x') {
        const hex = source.slice(index + 1, index + 3);
        if (!/^[0-9a-fA-F]{2}$/.test(hex)) throw packageError('清单字符串十六进制转义无效。');
        value += String.fromCharCode(Number.parseInt(hex, 16));
        index += 2;
      } else if (esc === 'u') {
        if (source[index + 1] === '{') {
          const end = source.indexOf('}', index + 2);
          const hex = end > index + 2 ? source.slice(index + 2, end) : '';
          if (!/^[0-9a-fA-F]{1,6}$/.test(hex)) throw packageError('清单字符串 Unicode 转义无效。');
          const codePoint = Number.parseInt(hex, 16);
          if (codePoint > 0x10ffff) throw packageError('清单字符串 Unicode 码点越界。');
          value += String.fromCodePoint(codePoint);
          index = end;
        } else {
          const hex = source.slice(index + 1, index + 5);
          if (!/^[0-9a-fA-F]{4}$/.test(hex)) throw packageError('清单字符串 Unicode 转义无效。');
          value += String.fromCharCode(Number.parseInt(hex, 16));
          index += 4;
        }
      } else if (esc === '\r') {
        if (source[index + 1] === '\n') index++;
      } else if (esc !== '\n') {
        value += esc;
      }
      index++;
      continue;
    }
    value += ch;
    index++;
  }
  throw packageError('清单字符串未闭合。');
}

function skipComment(source: string, index: number): number {
  if (source[index] === '/' && source[index + 1] === '/') {
    const end = source.indexOf('\n', index + 2);
    return end === -1 ? source.length : end + 1;
  }
  if (source[index] === '/' && source[index + 1] === '*') {
    const end = source.indexOf('*/', index + 2);
    if (end === -1) throw packageError('源码存在未闭合的块注释。');
    return end + 2;
  }
  return index;
}

function skipRegexLiteral(source: string, start: number): number {
  let index = start + 1;
  let inClass = false;
  while (index < source.length) {
    const ch = source[index]!;
    if (ch === '\n' || ch === '\r') return start + 1;
    if (ch === '\\') { index += 2; continue; }
    if (ch === '[') { inClass = true; index++; continue; }
    if (ch === ']') { inClass = false; index++; continue; }
    if (ch === '/' && !inClass) {
      index++;
      while (index < source.length && /[a-zA-Z]/.test(source[index]!)) index++;
      return index;
    }
    index++;
  }
  return start + 1;
}

function tokenizeModule(source: string, { allowTemplates = false } = {}): Token[] {
  const tokens: Token[] = [];
  const templateBraceDepths: number[] = [];
  let braceDepth = 0;
  let index = 0;

  function scanTemplateChunk(from: number, isHead: boolean): void {
    let i = from;
    let literal = '';
    while (i < source.length) {
      const ch = source[i]!;
      if (ch === '`') {
        if (isHead) tokens.push({ kind: 'string', value: literal });
        index = i + 1;
        return;
      }
      if (ch === '$' && source[i + 1] === '{') {
        if (isHead) tokens.push({ kind: 'string', value: literal });
        templateBraceDepths.push(braceDepth);
        braceDepth++;
        tokens.push({ kind: 'punct', value: '${' });
        index = i + 2;
        return;
      }
      if (ch === '\\') {
        i += 2;
        continue;
      }
      if (isHead) literal += ch;
      i++;
    }
    throw packageError('模板字符串未闭合。');
  }

  while (index < source.length) {
    const ch = source[index]!;
    if (/\s/.test(ch)) { index++; continue; }
    if (ch === '/' && (source[index + 1] === '/' || source[index + 1] === '*')) {
      index = skipComment(source, index);
      continue;
    }
    if (ch === '/' && allowTemplates) {
      const prev = tokens.at(-1);
      const canStartRegex = !prev
        || (prev.kind === 'punct' && REGEX_PREV_PUNCTS.has(prev.value))
        || (prev.kind === 'ident' && REGEX_PREV_IDENTS.has(prev.value));
      if (canStartRegex) {
        const next = skipRegexLiteral(source, index);
        if (next > index + 1) {
          tokens.push({ kind: 'punct', value: '/' });
          index = next;
          continue;
        }
      }
    }
    if (ch === "'" || ch === '"') {
      const { value, next } = readStringLiteral(source, index);
      tokens.push({ kind: 'string', value });
      index = next;
      continue;
    }
    if (ch === '`') {
      if (!allowTemplates) {
        const { value, next } = readStringLiteral(source, index);
        tokens.push({ kind: 'string', value });
        index = next;
        continue;
      }
      scanTemplateChunk(index + 1, true);
      continue;
    }
    if (ch === '}' && templateBraceDepths.length && templateBraceDepths.at(-1) === braceDepth - 1) {
      braceDepth--;
      templateBraceDepths.pop();
      tokens.push({ kind: 'punct', value: '}' });
      scanTemplateChunk(index + 1, false);
      continue;
    }
    if (ch === '{') braceDepth++;
    else if (ch === '}' && braceDepth > 0) braceDepth--;

    const numMatch = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?![A-Za-z0-9_$])/.exec(source.slice(index));
    if (numMatch && (ch !== '-' || !tokens.at(-1) || tokens.at(-1)!.kind === 'punct')) {
      tokens.push({ kind: 'number', value: Number(numMatch[0]) });
      index += numMatch[0].length;
      continue;
    }
    const idMatch = /^[A-Za-z_$][A-Za-z0-9_$]*/.exec(source.slice(index));
    if (idMatch) {
      tokens.push({ kind: 'ident', value: idMatch[0] });
      index += idMatch[0].length;
      continue;
    }
    if (source.slice(index, index + 2) === '=>') {
      tokens.push({ kind: 'punct', value: '=>' });
      index += 2;
      continue;
    }
    tokens.push({ kind: 'punct', value: ch });
    index++;
  }
  return tokens;
}

/** Static, zero-eval parser for bundled-style plugin `manifest.ts` files. */
export function parsePluginManifestSource(source: string): PluginManifest {
  if (typeof source !== 'string' || !source.trim()) throw packageError('manifest.ts 为空。');
  const tokens = tokenizeModule(source, { allowTemplates: false });
  let pos = 0;

  const peek = (offset = 0) => tokens[pos + offset];
  const eatPunct = (value: string) => {
    const token = peek();
    if (token?.kind === 'punct' && token.value === value) { pos++; return true; }
    return false;
  };
  const eatIdent = (value: string) => {
    const token = peek();
    if (token?.kind === 'ident' && token.value === value) { pos++; return true; }
    return false;
  };

  while (pos < tokens.length) {
    if (eatPunct(';')) continue;
    if (eatIdent('import')) {
      if (!eatIdent('type')) throw packageError('manifest.ts 不允许执行运行时 import。');
      while (pos < tokens.length && !eatPunct(';')) {
        if (eatIdent('from')) {
          const spec = peek();
          if (spec?.kind !== 'string') throw packageError('manifest.ts 的类型导入路径无效。');
          pos++;
          eatPunct(';');
          break;
        }
        pos++;
      }
      continue;
    }
    break;
  }

  if (!eatIdent('export') || !eatIdent('default')) {
    throw packageError('manifest.ts 必须通过 export default 导出清单对象。');
  }

  let wrappedFreeze = false;
  if (eatIdent('Object')) {
    if (!eatPunct('.') || !eatIdent('freeze')) throw packageError('manifest.ts 仅支持导出静态字面量或 Object.freeze({...})。');
    if (eatPunct('<')) {
      let depth = 1;
      while (pos < tokens.length && depth > 0) {
        if (eatPunct('<')) depth++;
        else if (eatPunct('>')) depth--;
        else pos++;
      }
      if (depth !== 0) throw packageError('manifest.ts 泛型参数未闭合。');
    }
    if (!eatPunct('(')) throw packageError('Object.freeze 缺少左括号。');
    wrappedFreeze = true;
  }

  function parseValue(): unknown {
    const token = peek();
    if (!token) throw packageError('manifest.ts 缺少属性值。');
    if (token.kind === 'string' || token.kind === 'number') { pos++; return token.value; }
    if (token.kind === 'ident' && (token.value === 'true' || token.value === 'false')) {
      pos++;
      return token.value === 'true';
    }
    if (eatPunct('[')) {
      const items: unknown[] = [];
      while (!eatPunct(']')) {
        if (pos >= tokens.length) throw packageError('manifest.ts 数组未闭合。');
        items.push(parseValue());
        if (!eatPunct(',')) {
          if (!eatPunct(']')) throw packageError('manifest.ts 数组缺少逗号或右括号。');
          break;
        }
      }
      return items;
    }
    if (eatPunct('{')) {
      const obj: Record<string, unknown> = {};
      while (!eatPunct('}')) {
        if (pos >= tokens.length) throw packageError('manifest.ts 对象未闭合。');
        const keyToken = peek();
        if (!keyToken || (keyToken.kind !== 'ident' && keyToken.kind !== 'string')) {
          throw packageError('manifest.ts 对象键名无效。');
        }
        pos++;
        const key = keyToken.value;
        if (DANGEROUS_KEYS.has(key)) throw packageError(`manifest.ts 包含禁止的属性名 ${key}。`);
        if (!eatPunct(':')) throw packageError(`manifest.ts 属性 ${key} 缺少冒号。`);
        Object.defineProperty(obj, key, { value: parseValue(), enumerable: true, writable: true, configurable: true });
        if (!eatPunct(',')) {
          if (!eatPunct('}')) throw packageError('manifest.ts 对象缺少逗号或右大括号。');
          break;
        }
      }
      return obj;
    }
    throw packageError(`manifest.ts 包含不支持的表达式：${token.kind === 'punct' ? token.value : String(token.value)}`);
  }

  function skipTypeAssertion() {
    while (eatIdent('as') || eatIdent('satisfies')) {
      const next = peek();
      if (!next || next.kind !== 'ident') throw packageError('manifest.ts 类型断言语法无效。');
      pos++;
      if (eatPunct('<')) {
        let depth = 1;
        while (pos < tokens.length && depth > 0) {
          if (eatPunct('<')) depth++;
          else if (eatPunct('>')) depth--;
          else pos++;
        }
      }
    }
  }

  const rootToken = peek();
  if (rootToken?.kind !== 'punct' || rootToken.value !== '{') {
    throw packageError('manifest.ts 默认导出必须是静态对象字面量。');
  }
  const value = parseValue();
  skipTypeAssertion();
  if (wrappedFreeze) {
    if (!eatPunct(')')) throw packageError('Object.freeze 缺少右括号。');
    skipTypeAssertion();
  }
  while (eatPunct(';')) { /* trailing semicolons */ }
  if (pos < tokens.length) throw packageError('manifest.ts 存在不被支持的额外语句。');
  return value as PluginManifest;
}

function resolveVirtualImport(filePath: string, specifier: string, isManifest: boolean, isTypeOnly: boolean, allPaths: ReadonlySet<string>): void {
  if (isManifest && !isTypeOnly) throw packageError('manifest.ts 不允许包含运行时导入。');
  if (!specifier.startsWith('.')) throw packageError(`${filePath} 引用了非相对路径依赖 ${specifier}。`);
  const [cleanPath, query = ''] = specifier.split('?');
  if (!cleanPath || specifier.includes('#') || (query && query !== 'inline')) {
    throw packageError(`${filePath} 的导入路径 ${specifier} 不受支持。`);
  }
  const baseSegments = ['plugins', 'demo', ...filePath.split('/').slice(0, -1)];
  for (const part of cleanPath.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') {
      if (!baseSegments.length) throw packageError(`${filePath} 的导入越出了合法边界：${specifier}`);
      baseSegments.pop();
    } else {
      baseSegments.push(part);
    }
  }
  const resolved = baseSegments.join('/');
  if (resolved === 'types/plugin-sdk.ts' && !query) return;
  if (!resolved.startsWith('plugins/demo/')) {
    throw packageError(`${filePath} 尝试导入插件外部文件：${specifier}`);
  }
  const localPath = resolved.slice('plugins/demo/'.length);
  if (query === 'inline') {
    if (!localPath.endsWith('.css') || !allPaths.has(localPath)) {
      throw packageError(`${filePath} 的内联样式引用无效或缺失：${specifier}`);
    }
    return;
  }
  if (!localPath.endsWith('.ts') || !allPaths.has(localPath)) {
    throw packageError(`${filePath} 引用的本地模块不存在或后缀不是 .ts：${specifier}`);
  }
}

/** Static boundary & security scan matching `tests/plugin-boundaries.test.js` + CSS style rules. */
export function checkPluginPackageBoundaries(files: ReadonlyMap<string, Uint8Array>): void {
  if (!files.has('manifest.ts') || !files.has('plugin.ts')) {
    throw packageError('插件包必须同时包含 manifest.ts 和 plugin.ts。');
  }
  const allPaths = new Set(files.keys());

  for (const [path, bytes] of files) {
    if (path.endsWith('.css')) {
      const css = decodeUtf8(bytes, path);
      if (!css.trim() || css.length > MAX_STYLE_CHARS || FORBIDDEN_CSS.test(css)) {
        throw packageError(`样式文件 ${path} 超限、为空或包含禁止的 @规则 / url()。`);
      }
      continue;
    }
    if (!path.endsWith('.ts')) continue;

    const source = decodeUtf8(bytes, path);
    const tokens = tokenizeModule(source, { allowTemplates: true });
    const isManifest = path === 'manifest.ts';

    for (let i = 0; i < tokens.length; i++) {
      const token = tokens[i]!;
      if (token.kind !== 'ident') continue;
      if (FORBIDDEN_GLOBALS.has(token.value)) {
        throw packageError(`${path} 不能直接调用或引用受限全局对象 ${token.value}，请改用插件 SDK。`);
      }
      const prev = tokens[i - 1];
      if (prev?.kind === 'punct' && prev.value === '.') continue;
      if (token.value === 'import') {
        const next = tokens[i + 1];
        if (next?.kind === 'punct' && next.value === '(') {
          throw packageError(`${path} 不允许使用动态 import()。`);
        }
        const isTypeOnly = next?.kind === 'ident' && next.value === 'type';
        let cursor = i + (isTypeOnly ? 2 : 1);
        const first = tokens[cursor];
        if (first?.kind === 'string') {
          resolveVirtualImport(path, first.value, isManifest, isTypeOnly, allPaths);
          i = cursor;
          continue;
        }
        while (cursor < tokens.length) {
          const cur = tokens[cursor]!;
          if (cur.kind === 'punct' && cur.value === ';') break;
          if (cur.kind === 'ident' && cur.value === 'from') {
            const spec = tokens[cursor + 1];
            if (spec?.kind !== 'string') throw packageError(`${path} 存在无效的 import 来源。`);
            resolveVirtualImport(path, spec.value, isManifest, isTypeOnly, allPaths);
            i = cursor + 1;
            break;
          }
          cursor++;
        }
      } else if (token.value === 'export') {
        const next = tokens[i + 1];
        const isTypeOnly = next?.kind === 'ident' && next.value === 'type';
        let cursor = i + (isTypeOnly ? 2 : 1);
        const head = tokens[cursor];
        if (head?.kind !== 'punct' || (head.value !== '{' && head.value !== '*')) continue;
        while (cursor < tokens.length) {
          const cur = tokens[cursor]!;
          if (cur.kind === 'punct' && cur.value === ';') break;
          if (cur.kind === 'ident' && cur.value === 'from') {
            const spec = tokens[cursor + 1];
            if (spec?.kind !== 'string') throw packageError(`${path} 存在无效的 export 来源。`);
            resolveVirtualImport(path, spec.value, isManifest, isTypeOnly, allPaths);
            i = cursor + 1;
            break;
          }
          cursor++;
        }
      }
    }
  }
}

function normalizeArchiveEntryPath(rawPath: string): string {
  if (!rawPath || /[\u0000-\u001f]/.test(rawPath) || rawPath.includes('\\') || rawPath.startsWith('/') || /^[a-zA-Z]:/.test(rawPath)) {
    throw packageError(`压缩包包含不安全路径：${rawPath}`);
  }
  const segments = rawPath.split('/');
  if (segments.some(part => !part || part === '.' || part === '..' || part.startsWith('.'))) {
    throw packageError(`压缩包包含非法路径片段：${rawPath}`);
  }
  return segments.join('/');
}

function isIgnoredArchiveEntry(rawPath: string): boolean {
  if (!rawPath || rawPath.endsWith('/')) return true;
  const parts = rawPath.split('/');
  return parts[0] === '__MACOSX' || parts.at(-1) === '.DS_Store';
}

/** Static boundary & security scan for precompiled packageFormat v2 `.js` bundles. */
export function checkCompiledPluginPackageBoundaries(files: ReadonlyMap<string, Uint8Array>): void {
  if (!files.has('manifest.json') || !files.has('plugin.js')) {
    throw packageError('预编译插件包必须同时包含 manifest.json 和 plugin.js。');
  }
  for (const [path, bytes] of files) {
    if (path.endsWith('.ts')) {
      throw packageError(`预编译插件包不允许混入 TypeScript 源码：${path}`);
    }
    if (path.endsWith('.css')) {
      const css = decodeUtf8(bytes, path);
      if (!css.trim() || css.length > MAX_STYLE_CHARS || FORBIDDEN_CSS.test(css)) {
        throw packageError(`样式文件 ${path} 超限、为空或包含禁止的 @规则 / url()。`);
      }
      continue;
    }
    if (!path.endsWith('.js')) continue;
    if (path !== 'plugin.js') {
      throw packageError(`预编译插件包仅允许单入口文件 plugin.js，不支持额外脚本：${path}`);
    }
    const source = decodeUtf8(bytes, path);
    const tokens = tokenizeModule(source, { allowTemplates: true });
    for (let i = 0; i < tokens.length; i++) {
      const token = tokens[i]!;
      if (token.kind !== 'ident') continue;
      if (FORBIDDEN_GLOBALS.has(token.value)) {
        throw packageError(`${path} 不能直接调用或引用受限全局对象 ${token.value}，请改用插件 SDK。`);
      }
      const prev = tokens[i - 1];
      if (prev?.kind === 'punct' && prev.value === '.') continue;
      if (token.value === 'import') {
        const next = tokens[i + 1];
        if (next?.kind === 'punct' && next.value === '(') {
          throw packageError(`${path} 不允许使用动态 import()。`);
        }
        throw packageError(`${path} 必须是自包含 ESM 产物，不允许包含外部 import。`);
      }
      if (token.value === 'export') {
        const next = tokens[i + 1];
        const isTypeOnly = next?.kind === 'ident' && next.value === 'type';
        let cursor = i + (isTypeOnly ? 2 : 1);
        const head = tokens[cursor];
        if (head?.kind !== 'punct' || (head.value !== '{' && head.value !== '*')) continue;
        while (cursor < tokens.length) {
          const cur = tokens[cursor]!;
          if (cur.kind === 'punct' && cur.value === ';') break;
          if (cur.kind === 'ident' && cur.value === 'from') {
            throw packageError(`${path} 必须是自包含 ESM 产物，不允许 re-export 外部模块。`);
          }
          cursor++;
        }
      }
    }
  }
}

function isForbiddenPluginDevPath(relativePath: string): boolean {
  const segments = relativePath.split('/');
  if (segments.some(part => /^(?:tests|__tests__)$/i.test(part))) return true;
  const fileName = segments.at(-1) ?? '';
  return /(?:\.test|\.spec)\.[a-z0-9]+$/i.test(fileName);
}

/** Validate, extract, parse manifest, and statically check a `.zip` plugin package (source or precompiled). */
export async function parsePluginZip(
  file: ZipFileInput | null | undefined,
  { existingCommands = [], hostVersion, signal }: { existingCommands?: Iterable<string>; hostVersion?: string; signal?: AbortSignal } = {},
): Promise<ParsedPluginPackage> {
  signal?.throwIfAborted();
  if (!file || typeof file.arrayBuffer !== 'function' || typeof file.name !== 'string' || !/\.zip$/i.test(file.name)) {
    throw packageError('请选择 .zip 格式的插件压缩包。');
  }
  if (!Number.isFinite(file.size) || file.size < 1 || file.size > MAX_ZIP_BYTES) {
    throw packageError(`插件压缩包必须非空且不超过 ${Math.round(MAX_ZIP_BYTES / 1024 / 1024)} MiB。`);
  }
  const buffer = await awaitWithAbort(file.arrayBuffer(), signal);
  signal?.throwIfAborted();
  if (!(buffer instanceof ArrayBuffer) || buffer.byteLength < 1 || buffer.byteLength > MAX_ZIP_BYTES) {
    throw packageError(`插件压缩包实际大小超限或无法读取（上限 ${Math.round(MAX_ZIP_BYTES / 1024 / 1024)} MiB）。`);
  }
  const { unzipSync } = await awaitWithAbort(import('fflate'), signal);
  signal?.throwIfAborted();
  let entries: Record<string, Uint8Array>;
  try {
    entries = unzipSync(new Uint8Array(buffer));
  } catch {
    throw packageError('无法解压该插件 ZIP 包，请确认文件未损坏。');
  }

  const rawFiles: Array<{ path: string; bytes: Uint8Array }> = [];
  let totalBytes = 0;
  for (const [rawPath, bytes] of Object.entries(entries)) {
    if (isIgnoredArchiveEntry(rawPath)) continue;
    const normalized = normalizeArchiveEntryPath(rawPath);
    if (bytes.byteLength > MAX_FILE_BYTES) {
      throw packageError(`单文件 ${normalized} 超过 ${Math.round(MAX_FILE_BYTES / 1024 / 1024)} MiB 上限。`);
    }
    totalBytes += bytes.byteLength;
    if (totalBytes > MAX_EXTRACTED_BYTES) {
      throw packageError(`解压后总大小超过 ${Math.round(MAX_EXTRACTED_BYTES / 1024 / 1024)} MiB 上限。`);
    }
    rawFiles.push({ path: normalized, bytes });
    if (rawFiles.length > MAX_FILE_COUNT) throw packageError(`插件包文件数量超过 ${MAX_FILE_COUNT} 个上限。`);
  }
  if (!rawFiles.length) throw packageError('插件压缩包内没有可用文件。');

  const firstSegments = new Set(rawFiles.map(item => (item.path.includes('/') ? item.path.split('/')[0]! : '')));
  const stripRoot = firstSegments.size === 1 && !firstSegments.has('');
  const files = new Map<string, Uint8Array>();
  const lowerNames = new Set<string>();
  const pendingPaths: Array<{ relative: string; ext: string; bytes: Uint8Array }> = [];
  for (const { path, bytes } of rawFiles) {
    const relative = stripRoot ? path.slice(path.indexOf('/') + 1) : path;
    if (!relative) continue;
    if (isForbiddenPluginDevPath(relative)) {
      throw packageError(`插件包不能包含测试目录或测试文件（${relative}），请在插件独立目录中维护测试，打包时仅包含运行时文件与操作手册。`);
    }
    const lower = relative.toLowerCase();
    if (lowerNames.has(lower)) throw packageError(`插件包存在大小写重名文件：${relative}`);
    lowerNames.add(lower);
    const dot = relative.lastIndexOf('.');
    const ext = dot >= 0 ? relative.slice(dot).toLowerCase() : '';
    pendingPaths.push({ relative, ext, bytes });
    files.set(relative, bytes);
  }

  const isCompiled = files.has('manifest.json');
  const isSource = files.has('manifest.ts');
  if (!isCompiled && !isSource) {
    throw packageError('插件包根目录缺少 manifest.json 或 manifest.ts。');
  }
  if (isCompiled && isSource) {
    throw packageError('插件包不能同时包含 manifest.json 和 manifest.ts。');
  }
  const allowedExts = isCompiled ? COMPILED_ALLOWED_EXTENSIONS : SOURCE_ALLOWED_EXTENSIONS;
  for (const { relative, ext } of pendingPaths) {
    if (!allowedExts.has(ext)) {
      throw packageError(`插件包包含不受支持的文件类型：${relative}`);
    }
  }

  const commands = new Set<string>([...RESERVED_PLUGIN_COMMANDS, ...existingCommands]);
  if (isCompiled) {
    const { manifest: parsedManifest, minHostVersion } = parseCompiledPluginManifestSource(
      decodeUtf8(files.get('manifest.json')!, 'manifest.json'),
      { hostVersion },
    );
    const manifest = validatePluginManifest(parsedManifest, parsedManifest.id, commands);
    if (manifest.manual && !files.has(manifest.manual)) {
      throw packageError(`插件清单声明的操作手册不存在：${manifest.manual}`);
    }
    checkCompiledPluginPackageBoundaries(files);
    return {
      format: 'compiled',
      manifest,
      ...(minHostVersion ? { minHostVersion } : {}),
      entryFile: 'plugin.js',
      files,
      totalBytes,
    };
  }

  const parsedManifest = parsePluginManifestSource(decodeUtf8(files.get('manifest.ts')!, 'manifest.ts'));
  const manifest = validatePluginManifest(parsedManifest, parsedManifest.id, commands);
  if (manifest.manual && !files.has(manifest.manual)) {
    throw packageError(`插件清单声明的操作手册不存在：${manifest.manual}`);
  }
  checkPluginPackageBoundaries(files);
  return {
    format: 'source',
    manifest,
    entryFile: 'plugin.ts',
    files,
    totalBytes,
  };
}
