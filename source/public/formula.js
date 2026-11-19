/* AppForge formula language (#32). Shared by the server (require) and the browser (<script>).
   A small, safe expression language – it can only compute values, never run code:
     numbers, 'text' / "text", true, false, null, field link names
     + - * / % **   == != === !== < > <= >=   && || !   cond ? a : b   ( )
     Math.round/floor/ceil/abs/min/max/pow/sqrt/trunc/sign, Math.PI
     ROUND(x, digits) IF(cond, a, b) MIN(..) MAX(..) SUM(..) AVG(..) ABS(x)
     CONCAT(..) LEN(t) UPPER(t) LOWER(t) TRIM(t) LEFT(t,n) RIGHT(t,n) CONTAINS(t, part)
     TODAY() NOW() DAYS(from, to) YEAR(d) MONTH(d) DAY(d) ISBLANK(x) NUMBER(x) TEXT(x)
   Formulas written for the old JavaScript engine (e.g. "Qty * Price", "Math.round(Total / 3)") keep working. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.AFFormula = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  const MATH = { round: Math.round, floor: Math.floor, ceil: Math.ceil, abs: Math.abs, min: Math.min, max: Math.max, pow: Math.pow, sqrt: Math.sqrt, trunc: Math.trunc, sign: Math.sign, log: Math.log, exp: Math.exp };
  const num = (v) => (v === '' || v == null ? 0 : typeof v === 'boolean' ? +v : +v);
  const str = (v) => (v == null ? '' : Array.isArray(v) ? v.join(', ') : String(v));
  const date = (v) => { if (v == null || v === '') return NaN; const s = String(v); if (/^\d{4}-\d{2}-\d{2}$/.test(s)) { const [y, m, d] = s.split('-').map(Number); return +new Date(y, m - 1, d); } return typeof v === 'number' ? v : Date.parse(s); };
  const pad = (n) => String(n).padStart(2, '0');
  const FUNCS = {
    ROUND: (x, d = 0) => { const f = 10 ** num(d); return Math.round(num(x) * f) / f; },
    IF: (c, a, b) => (c ? a : b), MIN: (...a) => Math.min(...a.flat().map(num)), MAX: (...a) => Math.max(...a.flat().map(num)),
    SUM: (...a) => a.flat().reduce((t, x) => t + num(x), 0), AVG: (...a) => { const f = a.flat(); return f.length ? f.reduce((t, x) => t + num(x), 0) / f.length : 0; },
    ABS: (x) => Math.abs(num(x)), CONCAT: (...a) => a.map(str).join(''), LEN: (t) => str(t).length, UPPER: (t) => str(t).toUpperCase(), LOWER: (t) => str(t).toLowerCase(),
    TRIM: (t) => str(t).trim(), LEFT: (t, n) => str(t).slice(0, num(n)), RIGHT: (t, n) => { const s = str(t); return s.slice(Math.max(0, s.length - num(n))); },
    CONTAINS: (t, p) => str(t).toLowerCase().includes(str(p).toLowerCase()),
    // Subforms (#34): SUMOF(Items, "Amount") adds up a column of a subform; COUNTOF(Items) counts its rows.
    SUMOF: (rows, col) => (Array.isArray(rows) ? rows.reduce((t, r) => t + num(r && typeof r === 'object' ? r[str(col)] : 0), 0) : 0),
    COUNTOF: (rows) => (Array.isArray(rows) ? rows.length : 0),
    TODAY: () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; },
    NOW: () => new Date().toISOString(), DAYS: (a, b) => Math.round((date(b) - date(a)) / 864e5),
    YEAR: (d) => new Date(date(d)).getFullYear(), MONTH: (d) => new Date(date(d)).getMonth() + 1, DAY: (d) => new Date(date(d)).getDate(),
    ISBLANK: (x) => x == null || x === '' || (Array.isArray(x) && !x.length), NUMBER: (x) => num(x), TEXT: (x) => str(x),
  };
  const RESERVED = new Set(['this', 'new', 'function', 'var', 'let', 'const', 'return', 'typeof', 'instanceof', 'in', 'of', 'delete', 'void', 'class', 'import', 'export', 'await', 'async', 'yield', 'super', 'globalThis', 'window', 'self', 'process', 'require', 'eval', 'undefined']);
  // ---- tokenizer ----
  function tokenize(src) {
    const t = [], re = /\s*(?:(\d+\.?\d*(?:[eE][+-]?\d+)?|\.\d+)|('(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*")|([A-Za-z_$][\w$]*)|(===|!==|\*\*|==|!=|<=|>=|&&|\|\||[-+*/%<>!?:(),.]))/y;
    let m, i = 0;
    src = String(src);
    while (i < src.length) {
      if (/^\s*$/.test(src.slice(i))) break;
      re.lastIndex = i; m = re.exec(src);
      if (!m) throw new SyntaxError(`Unexpected "${src.slice(i).trim()[0]}" at position ${i + 1}`);
      i = re.lastIndex;
      if (m[1] !== undefined) t.push({ k: 'num', v: parseFloat(m[1]) });
      else if (m[2] !== undefined) t.push({ k: 'str', v: m[2].slice(1, -1).replace(/\\(.)/g, '$1') });
      else if (m[3] !== undefined) t.push({ k: 'id', v: m[3] });
      else t.push({ k: 'op', v: m[4] });
    }
    return t;
  }
  // ---- parser (precedence climbing) → AST ----
  const BIN = { '||': 1, '&&': 2, '==': 3, '!=': 3, '===': 3, '!==': 3, '<': 4, '>': 4, '<=': 4, '>=': 4, '+': 5, '-': 5, '*': 6, '/': 6, '%': 6, '**': 7 };
  function parse(src) {
    const t = tokenize(src); let p = 0;
    const peek = () => t[p], take = () => t[p++];
    const expect = (v) => { const x = take(); if (!x || x.v !== v) throw new SyntaxError(`Expected "${v}"`); };
    function primary() {
      const x = take(); if (!x) throw new SyntaxError('Formula ends too early');
      if (x.k === 'num' || x.k === 'str') return { t: 'lit', v: x.v };
      if (x.k === 'op' && x.v === '(') { const e = ternary(); expect(')'); return e; }
      if (x.k === 'op' && (x.v === '-' || x.v === '+' || x.v === '!')) return { t: 'un', op: x.v, a: unary2() };
      if (x.k === 'id') {
        if (x.v === 'true' || x.v === 'false') return { t: 'lit', v: x.v === 'true' };
        if (x.v === 'null') return { t: 'lit', v: null };
        if (x.v === 'Math' && peek()?.v === '.') {
          take(); const n = take(); if (!n || n.k !== 'id') throw new SyntaxError('Expected a Math function');
          if (n.v === 'PI') return { t: 'lit', v: Math.PI };
          if (!MATH[n.v]) throw new SyntaxError(`Math.${n.v} is not available`);
          return { t: 'call', fn: MATH[n.v], args: args() };
        }
        if (peek()?.v === '(') { const f = FUNCS[x.v.toUpperCase()]; if (!f) throw new SyntaxError(`Unknown function ${x.v}`); return { t: 'call', fn: f, args: args() }; }
        if (peek()?.v === '.') throw new SyntaxError('Only Math.… is allowed after a dot');
        if (RESERVED.has(x.v)) throw new SyntaxError(`"${x.v}" can't be used in a formula`);
        return { t: 'var', n: x.v };
      }
      throw new SyntaxError(`Unexpected "${x.v}"`);
    }
    function args() { expect('('); const a = []; if (peek()?.v !== ')') { do a.push(ternary()); while (peek()?.v === ',' && take()); } expect(')'); return a; }
    function unary2() { return primary(); }
    function binary(min) {
      let left = primary();
      for (;;) {
        const o = peek(); if (!o || o.k !== 'op' || !(o.v in BIN) || BIN[o.v] < min) break;
        take(); const right = binary(o.v === '**' ? BIN[o.v] : BIN[o.v] + 1);
        left = { t: 'bin', op: o.v, a: left, b: right };
      }
      return left;
    }
    function ternary() {
      const c = binary(1);
      if (peek()?.v === '?') { take(); const a = ternary(); expect(':'); const b = ternary(); return { t: 'tern', c, a, b }; }
      return c;
    }
    const ast = ternary();
    if (p < t.length) throw new SyntaxError(`Unexpected "${t[p].v}"`);
    return ast;
  }
  function ev(n, vars) {
    switch (n.t) {
      case 'lit': return n.v;
      case 'var': return Object.prototype.hasOwnProperty.call(vars, n.n) ? vars[n.n] : undefined;
      case 'un': { const a = ev(n.a, vars); return n.op === '-' ? -num(a) : n.op === '+' ? num(a) : !a; }
      case 'tern': return ev(n.c, vars) ? ev(n.a, vars) : ev(n.b, vars);
      case 'call': return n.fn(...n.args.map((x) => ev(x, vars)));
      case 'bin': {
        if (n.op === '&&') return ev(n.a, vars) && ev(n.b, vars);
        if (n.op === '||') return ev(n.a, vars) || ev(n.b, vars);
        const a = ev(n.a, vars), b = ev(n.b, vars);
        switch (n.op) {
          case '+': return typeof a === 'string' || typeof b === 'string' ? str(a) + str(b) : num(a) + num(b);
          case '-': return num(a) - num(b); case '*': return num(a) * num(b); case '/': return num(a) / num(b); case '%': return num(a) % num(b); case '**': return num(a) ** num(b);
          case '==': case '===': return a == b; case '!=': case '!==': return a != b; // eslint-disable-line eqeqeq
          case '<': return a < b; case '>': return a > b; case '<=': return a <= b; case '>=': return a >= b;
        }
      }
    }
    throw new Error('bad formula');
  }
  const cache = new Map();
  function compile(src) {
    if (cache.has(src)) return cache.get(src);
    const ast = parse(src); if (cache.size > 2000) cache.clear(); cache.set(src, ast); return ast;
  }
  // evaluate(formula, values) → value, or '#ERR' if the formula is invalid or the result isn't a finite value
  function evaluate(src, vars) {
    try {
      const v = ev(compile(src), vars || {});
      if (typeof v === 'number' && !Number.isFinite(v)) return '#ERR';
      return v === undefined ? '' : v;
    } catch { return '#ERR'; }
  }
  // check(formula, fieldNames) → null if fine, else an error message (for the builder)
  function check(src, names) {
    try {
      const ast = compile(src), unknown = new Set();
      (function walk(n) { if (!n) return; if (n.t === 'var' && names && !names.includes(n.n)) unknown.add(n.n); for (const k of ['a', 'b', 'c']) walk(n[k]); (n.args || []).forEach(walk); })(ast);
      return unknown.size ? `Unknown field${unknown.size > 1 ? 's' : ''}: ${[...unknown].join(', ')}` : null;
    } catch (e) { return e.message; }
  }
  // variables(formula) → field names used
  function variables(src) { const out = new Set(); try { (function walk(n) { if (!n) return; if (n.t === 'var') out.add(n.n); for (const k of ['a', 'b', 'c']) walk(n[k]); (n.args || []).forEach(walk); })(compile(src)); } catch {} return [...out]; }
  return { evaluate, check, variables, functions: Object.keys(FUNCS) };
});
