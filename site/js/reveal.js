/* Subtle bottom-to-top reveal for content below the fold, on every page.
   Content already on screen at load never moves, so nothing flickers. */
(function () {
  if (navigator.webdriver) return;   // the prerender snapshot must stay clean
  if (!window.IntersectionObserver) return;
  if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;

  var css = document.createElement('style');
  css.textContent =
    '[data-rv="0"]{opacity:0;transform:translate3d(0,22px,0)}' +
    '[data-rv="1"]{opacity:1;transform:none;transition:opacity .9s cubic-bezier(.2,.7,.2,1),transform 1.1s cubic-bezier(.2,.7,.2,1);transition-delay:var(--rvd,0ms)}';
  document.head.appendChild(css);

  var io = new IntersectionObserver(function (entries) {
    var n = 0;
    entries.forEach(function (e) {
      if (!e.isIntersecting) return;
      var el = e.target; io.unobserve(el);
      var d = Math.min(n++ * 80, 400);
      el.style.setProperty('--rvd', d + 'ms');
      el.setAttribute('data-rv', '1');
      setTimeout(function () { el.removeAttribute('data-rv'); el.style.removeProperty('--rvd'); }, d + 1300);
    });
  }, { rootMargin: '0px 0px -8% 0px', threshold: 0.01 });

  function isRow(el) {
    var cs = getComputedStyle(el);
    if (el.children.length < 3) return false;
    return cs.display.indexOf('grid') > -1 || (cs.display.indexOf('flex') > -1 && cs.flexDirection.indexOf('row') === 0 && cs.flexWrap !== 'nowrap');
  }
  function targets(section) {
    var box = section;
    while (box.children.length === 1 && box.firstElementChild.children.length) box = box.firstElementChild;
    var out = [];
    for (var i = 0; i < box.children.length; i++) {
      var c = box.children[i];
      if (c.tagName === 'SCRIPT' || c.tagName === 'STYLE' || c.tagName === 'TEMPLATE') continue;
      if (isRow(c)) { for (var j = 0; j < c.children.length; j++) out.push(c.children[j]); }
      else out.push(c);
    }
    return out;
  }

  var fold = window.innerHeight || 800;
  function scan() {
    document.querySelectorAll('section, main > *').forEach(function (s) {
      if (s.id === 'top' || s.closest('header, nav, footer, [data-dc-snapshot], #top') || (s.parentElement && s.parentElement.closest('section'))) return;
      targets(s).forEach(function (el) {
        if (el.__rv) return;
        el.__rv = 1;
        if (el.getAttribute('data-rv') === '0') { io.observe(el); return; }   // a copy made by re-rendering: keep watching it
        if (el.hasAttribute('data-rv')) return;
        var pos = getComputedStyle(el).position;
        if (pos === 'fixed' || pos === 'sticky') return;
        if (el.getBoundingClientRect().top < fold) return;   // already on screen: leave it be
        el.setAttribute('data-rv', '0');
        io.observe(el);
      });
    });
  }

  // A jump past content (an anchor link, a fast flick) shows what was skipped, without animating it.
  var sk = 0;
  window.addEventListener('scroll', function () {
    if (sk) return; sk = requestAnimationFrame(function () {
      sk = 0;
      document.querySelectorAll('[data-rv="0"]').forEach(function (el) {
        if (el.getBoundingClientRect().bottom < 0) { io.unobserve(el); el.removeAttribute('data-rv'); }
      });
    });
  }, { passive: true });

  var t = 0;
  function soon() { if (t) return; t = setTimeout(function () { t = 0; scan(); }, 120); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', soon); else soon();
  new MutationObserver(soon).observe(document.body, { childList: true, subtree: true });
})();
