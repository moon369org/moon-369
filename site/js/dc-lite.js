/*
 * dc-lite: renders the Moon site pages without a build step.
 *
 * Each page keeps its markup in <template data-dc> (inert, so readers and crawlers skip the raw
 * {{placeholders}}; older pages may still use <x-dc>) and its logic in
 * <script type="text/x-dc" data-dc-script>class Component extends DCLogic { ... }</script>.
 * Supported template features:
 *   {{path.to.value}}  in text and attributes (whole-value attributes keep raw values, e.g. functions)
 *   <sc-for list="{{items}}" as="item">  with {{item.x}} and {{$index}}
 *   <sc-if value="{{cond}}">
 *   onClick / onChange / onInput attributes bound to functions
 *   <helmet>  content is moved into <head>
 * Rendering and diffing use Preact (vendored in preact.umd.js), so inputs keep focus between updates.
 */
(function () {
  const { h, render, Component } = window.preact;

  const HOLE = /\{\{\s*([^}]+?)\s*\}\}/g;
  const WHOLE = /^\{\{\s*([^}]+?)\s*\}\}$/;

  function lookup(scope, path) {
    path = path.trim();
    if (path === 'true') return true;
    if (path === 'false') return false;
    if (/^-?\d+(\.\d+)?$/.test(path)) return Number(path);
    let v = scope;
    for (const k of path.split('.')) {
      if (v == null) return undefined;
      v = v[k];
    }
    return v;
  }

  function interp(str, scope) {
    const w = WHOLE.exec(str);
    if (w) return lookup(scope, w[1]);
    return str.replace(HOLE, (_, p) => {
      const v = lookup(scope, p);
      return v == null ? '' : String(v);
    });
  }

  const EVENT = { onclick: 'onClick', onchange: 'onChange', oninput: 'onInput', onsubmit: 'onSubmit', onkeydown: 'onKeyDown' };
  const BOOL = { hidden: 1, multiple: 1, required: 1, disabled: 1, checked: 1, selected: 1, readonly: 1, autofocus: 1, novalidate: 1, open: 1, muted: 1, autoplay: 1, loop: 1, controls: 1, playsinline: 1, inert: 1, reversed: 1, allowfullscreen: 1 };

  function build(node, scope, key) {
    if (node.nodeType === 3) {
      const t = node.nodeValue;
      return t.indexOf('{{') === -1 ? t : interp(t, scope);
    }
    if (node.nodeType !== 1) return null;
    const tag = node.localName;

    if (tag === 'sc-for') {
      const list = interp(node.getAttribute('list') || '', scope) || [];
      const as = node.getAttribute('as') || 'item';
      return list.map((item, i) => {
        const s = Object.assign(Object.create(scope), { [as]: item, $index: i });
        return kids(node, s, i);
      });
    }
    if (tag === 'sc-if') {
      return interp(node.getAttribute('value') || '', scope) ? kids(node, scope) : null;
    }

    const props = key != null ? { key } : {};
    for (const a of Array.from(node.attributes)) {
      if (a.name.startsWith('hint-')) continue;
      const name = EVENT[a.name.toLowerCase()] || a.name;
      // A bare boolean attribute (hidden, required, checked...) means true; passed as "" Preact would switch it off.
      props[name] = a.value === '' && BOOL[name] ? true : a.value.indexOf('{{') === -1 ? a.value : interp(a.value, scope);
    }
    // Controlled inputs: Preact needs an onInput/onChange to accept typing; keep value as given.
    return h(tag, props, ...kids(node, scope));
  }

  function kids(node, scope) {
    const out = [];
    for (const c of Array.from(node.childNodes)) {
      const v = build(c, scope);
      if (v == null || v === false) continue;
      if (Array.isArray(v)) out.push(...v.flat(Infinity)); else out.push(v);
    }
    return out;
  }

  class DCLogic extends Component {
    renderVals() { return {}; }
    render() {
      const vals = this.renderVals() || {};
      return kids(this.props.__template, vals);
    }
  }
  window.DCLogic = DCLogic;

  function mount() {
    const tpl = document.querySelector('template[data-dc]') || document.querySelector('x-dc');
    if (!tpl) return;
    const box = tpl.content || tpl;   // a <template>'s markup lives in its content fragment
    const helmet = box.querySelector('helmet');
    if (helmet) {
      for (const el of Array.from(helmet.children)) document.head.appendChild(el.cloneNode(true));
      helmet.remove();
    }
    const src = document.querySelector('script[data-dc-script]');
    let Comp = class extends DCLogic {};
    if (src) {
      // eslint-disable-next-line no-new-func
      Comp = new Function('DCLogic', `${src.textContent}\n;return Component;`)(DCLogic);
    }
    // Keep the template as an inert fragment, then render in its place.
    const template = document.createElement('div');
    while (box.firstChild) template.appendChild(box.firstChild);
    const root = document.createElement('div');
    root.setAttribute('data-dc-root', '');
    tpl.replaceWith(root);
    render(h(Comp, { __template: template }), root);
    // The saved first render (see scripts/prerender.cjs) leaves in the same frame the live page arrives.
    const snap = document.querySelector('[data-dc-snapshot]');
    if (snap) snap.remove();
    // The page is built after load, so the browser's own jump to #anchor finds nothing. Jump once it exists.
    const hash = location.hash && decodeURIComponent(location.hash.slice(1));
    if (hash) {
      const go = () => { const el = document.getElementById(hash); if (el) el.scrollIntoView(); };
      requestAnimationFrame(go);
      if (document.fonts && document.fonts.ready) document.fonts.ready.then(() => requestAnimationFrame(go));
    }
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount);
  else mount();
})();
