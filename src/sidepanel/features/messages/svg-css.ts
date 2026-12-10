export const SVG_SCOPE_PREFIX = 'unk-svg-scope-';

const KEYFRAMES_HEADER = /^(@(?:-webkit-)?keyframes)\s+(\S+)$/i;
const CSS_IDENTIFIER = /^(?:--|-?[_a-z\u0080-\uffff])[-_a-z0-9\u0080-\uffff]*$/i;
const RESERVED_NAMES = /^(?:none|initial|inherit|unset|revert|revert-layer|default)$/i;
const CSS_NUMBER = /^[+-]?(?:\d*\.)?\d+(?:e[+-]?\d+)?$/i;
const CSS_STRING = /^(?:"([^"\\]*)"|'([^'\\]*)')$/;
const CSS_TOKENS = /\/\*[\s\S]*?(?:\*\/|$)|"(?:[^"\\\r\n\f]|\\[\s\S])*"|'(?:[^'\\\r\n\f]|\\[\s\S])*'|\\[\s\S]?|[{}()[\];,>+~|"']|[ \t\r\n\f]+/g;
const CSS_CLOSERS: ReadonlyMap<string, string> = new Map([['{', '}'], ['(', ')'], ['[', ']']]);
const DISALLOWED_VALUE = /[\\{}<>]|\b(?:expression|src|image|image-set)\s*\(/i;
const URL_TOKENS = /"[^"]*"|'[^']*'|\burl\s*\(\s*(?:"([^"]*)"|'([^']*)'|([^'"()]*))\s*\)|\burl\s*\(/gi;

type CssRule = { selector: string; body: string };

function withoutComments(css: string) {
  return css.replace(CSS_TOKENS, token => token.startsWith('/*') ? ' ' : token);
}

// Read separators outside strings, functions, attribute selectors and nested blocks.
function* cssBoundaries(css: string, separators: RegExp) {
  const closers: string[] = [];
  for (const { 0: token, index } of css.matchAll(CSS_TOKENS)) {
    if (token === '"' || token === "'") return;
    if ((token === '}' || token === ')' || token === ']') && closers.pop() !== token) return;
    if (!closers.length && separators.test(token)) yield { token, index };
    const closer = CSS_CLOSERS.get(token);
    if (closer) closers.push(closer);
  }
  if (!closers.length) yield { token: '', index: css.length };
}

function* splitCss(css: string, separators: RegExp) {
  let start = 0;
  for (const { token, index } of cssBoundaries(css, separators)) {
    yield css.slice(start, index).trim();
    start = index + token.length;
  }
}

function* cssRules(css: string): Iterable<CssRule> {
  let start = 0;
  let open = -1;
  for (const { token, index } of cssBoundaries(css, /^[{};]$/)) {
    if (token === '{') {
      open = index;
      continue;
    }
    if (token === '}' && open >= start) {
      yield { selector: css.slice(start, open).trim(), body: css.slice(open + 1, index) };
    }
    start = index + 1;
    open = -1;
  }
}

export function scopeSvgCssUrls(value: string, ids: ReadonlyMap<string, string>) {
  if (DISALLOWED_VALUE.test(value)) return '';
  let malformed = false;
  const scoped = value.replace(URL_TOKENS, (token, dq, sq, bare) => {
    if (token.startsWith('"') || token.startsWith("'")) return token;
    if (dq === undefined && sq === undefined && bare === undefined) malformed = true;
    const ref = String(dq ?? sq ?? bare ?? '').trim();
    const id = ref.startsWith('#') ? ids.get(ref.slice(1)) : undefined;
    return id ? `url(#${id})` : 'none';
  });
  return malformed ? '' : scoped;
}

const ANIMATION_KEYWORDS = new Map<string, string>([
  ...['ease', 'ease-in', 'ease-out', 'ease-in-out', 'linear', 'step-start', 'step-end'].map(keyword => [keyword, 'timing-function'] as const),
  ...['normal', 'reverse', 'alternate', 'alternate-reverse'].map(keyword => [keyword, 'direction'] as const),
  ...['none', 'forwards', 'backwards', 'both'].map(keyword => [keyword, 'fill-mode'] as const),
  ['infinite', 'iteration-count'], ['running', 'play-state'], ['paused', 'play-state'],
]);

function rewriteAnimation(value: string, names: ReadonlyMap<string, string>, shorthand: boolean) {
  const animations: string[] = [];
  for (const animation of splitCss(value, /^,$/)) {
    const tokens = shorthand ? [...splitCss(animation, /^[ \t\r\n\f]+$/)] : [animation];
    const used = new Set<string>();
    const rewritten = tokens.map(token => {
      if (shorthand) {
        if (/^(?:linear|steps|cubic-bezier)\(/i.test(token)) {
          used.add('timing-function');
          return token;
        }
        if (CSS_NUMBER.test(token)) {
          used.add('iteration-count');
          return token;
        }
        if ((/m?s$/i.test(token) && CSS_NUMBER.test(token.replace(/m?s$/i, '')))
          || /^(?:calc|min|max|clamp|scroll|view)\(/i.test(token)) return token;
        const property = ANIMATION_KEYWORDS.get(token.toLowerCase());
        if (property && !used.has(property)) {
          used.add(property);
          return token;
        }
      }
      // CSS allows a keyword as a name after the corresponding longhand is set.
      const quoted = CSS_STRING.exec(token);
      return names.get(quoted?.[1] ?? quoted?.[2] ?? token) ?? 'none';
    });
    if (rewritten.length) animations.push(rewritten.join(' '));
  }
  return animations.join(', ');
}

function sanitizeDeclarations(body: string, ids: ReadonlyMap<string, string>, names?: ReadonlyMap<string, string>) {
  const declarations: string[] = [];
  for (const declaration of splitCss(body, /^;$/)) {
    const colon = declaration.indexOf(':');
    if (colon < 1) continue;
    const property = declaration.slice(0, colon).trim();
    if (!CSS_IDENTIFIER.test(property) || /^(?:behavior|-ms-behavior|-moz-binding)$/i.test(property)) continue;
    let value = scopeSvgCssUrls(declaration.slice(colon + 1).trim(), ids);
    if (!value) continue;
    const animation = /^(?:-webkit-)?animation(-name)?$/i.exec(property);
    const priority = /\s*!\s*important$/i;
    const preservePriority = names && animation?.[1] && priority.test(value);
    if (!names || animation || /^(?:all|(?:-webkit-)?animation-play-state)$/i.test(property)) {
      value = value.replace(priority, '').trimEnd();
    }
    if (animation) value = names ? rewriteAnimation(value, names, !animation[1]) : '';
    if (value) declarations.push(`${property}: ${value}${preservePriority ? ' !important' : ''}`);
  }
  return declarations.join('; ');
}

function isKeyframeSelector(selector: string) {
  return selector.split(',').every(part => {
    const offset = part.trim();
    if (/^(?:from|to)$/i.test(offset)) return true;
    const number = offset.slice(0, -1);
    return offset.endsWith('%') && CSS_NUMBER.test(number) && Number(number) >= 0 && Number(number) <= 100;
  });
}

function scopeSelector(selector: string, scopeClass: string, ids: ReadonlyMap<string, string>) {
  if (!selector || /^[>+~|]/.test(selector) || /[\\&<@]/.test(selector)) return '';
  const scoped = selector.replace(/"[^"]*"|'[^']*'|#([-\w\u0080-\uffff]+)/g, (token, id) => (
    id && ids.has(id) ? `#${ids.get(id)}` : token
  ));
  if (!/^svg(?=$|[\s.#:[>+~|])/i.test(scoped)) return `.${scopeClass} ${scoped}`;

  // A root selector followed by a sibling combinator would leave the SVG.
  const rootEnd = cssBoundaries(scoped, /^(?:[>+~|]|[ \t\r\n\f]+)$/).next().value?.index;
  if (rootEnd !== undefined && /^[+~|]/.test(scoped.slice(rootEnd).trimStart())) return '';
  return `.${scopeClass}${scoped.slice(3)}`;
}

export function sanitizeSvgCss(styleTexts: readonly string[], scopeClass: string, ids: ReadonlyMap<string, string>, allowMotion: boolean) {
  // Stylesheets and inline declarations can reference a definition in any style element in this SVG.
  const names = new Map<string, string>();
  const sheets = styleTexts.map(text => Array.from(cssRules(withoutComments(text)), rule => {
    if (!rule.selector.startsWith('@')) return { ...rule, keyframes: false };
    const header = KEYFRAMES_HEADER.exec(rule.selector);
    const name = header?.[2];
    if (!allowMotion || !name || !CSS_IDENTIFIER.test(name) || RESERVED_NAMES.test(name)) return null;

    const frames: string[] = [];
    for (const frame of cssRules(rule.body)) {
      if (!isKeyframeSelector(frame.selector)) continue;
      const declarations = sanitizeDeclarations(frame.body, ids);
      if (declarations) frames.push(`${frame.selector} { ${declarations} }`);
    }
    if (!frames.length) return null;
    const scopedName = `${scopeClass}-kf-${name}`;
    names.set(name, scopedName);
    return { selector: `${header[1]!.toLowerCase()} ${scopedName}`, body: frames.join(' '), keyframes: true };
  }));

  const styles = sheets.map(rules => rules.flatMap(rule => {
    if (!rule) return [];
    if (rule.keyframes) return `${rule.selector} { ${rule.body} }`;
    const selectors = [...splitCss(rule.selector, /^,$/)].map(selector => scopeSelector(selector, scopeClass, ids)).filter(Boolean);
    const body = sanitizeDeclarations(rule.body, ids, names);
    return selectors.length && body ? `${selectors.join(', ')} { ${body} }` : [];
  }).join('\n'));

  return { styles, inlineStyle: (text: string) => sanitizeDeclarations(withoutComments(text), ids, names) };
}

export function hasScopedSvgKeyframes(css: string) {
  for (const { selector } of cssRules(css)) {
    const name = KEYFRAMES_HEADER.exec(selector)?.[2];
    if (name?.startsWith(SVG_SCOPE_PREFIX) && name.includes('-kf-')) return true;
  }
  return false;
}
