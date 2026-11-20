/* AppForge – mobile & touch support (#30).
   • Below 900px the sidebar is a slide-in menu opened from the top bar (☰). It closes on navigation, on Escape,
     on tapping outside, and when the window grows back to desktop size. Desktop layout is unchanged.
   • Kanban cards can be dragged with a finger: press and hold a card (~0.3 s), then drag it to another column.
     A quick tap still opens the record and a swipe still scrolls the board. Mouse drag-and-drop is unchanged.
   Uses the main page's globals (render, moveRec, app, V, EXT). */
(function () {
  const mq = window.matchMedia('(max-width: 900px)');
  const $ = (id) => document.getElementById(id);

  // ---------- mobile menu ----------
  window.toggleNav = (open) => {
    const on = open ?? !document.body.classList.contains('navopen');
    if (on && !mq.matches) return;
    document.body.classList.toggle('navopen', on);
    const btn = $('menuBtn');
    btn.setAttribute('aria-expanded', String(on)); btn.setAttribute('aria-label', on ? t('Close menu') : t('Open menu'));
    if (on) $('side').querySelector('a, button')?.focus(); else if (document.activeElement && $('side').contains(document.activeElement)) btn.focus();
  };
  // Top-bar title: the current app, or the page.
  function syncBar() {
    const side = $('side'), bar = $('mbar');
    bar.hidden = !side.textContent.trim();                       // sign-in screens have no menu
    let t = 'AppForge';
    try { const a = V.appId && app(); const on = side.querySelector('.nav a.on'); t = a ? a.name + (on ? ' · ' + on.textContent : '') : on ? on.textContent : t; } catch {}
    $('mtitle').textContent = t;
  }
  // Every navigation re-renders the sidebar; watch it rather than patching each caller.
  new MutationObserver(syncBar).observe($('side'), { childList: true, subtree: true, characterData: true });
  $('side').addEventListener('click', (e) => { if (e.target.closest('a') && mq.matches) toggleNav(false); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && document.body.classList.contains('navopen')) toggleNav(false); });
  mq.addEventListener('change', () => { if (!mq.matches) toggleNav(false); });

  // Form builder on small screens: the properties panel sits below the canvas, so bring it into view when a field is picked.
  document.addEventListener('af:go', (e) => {
    if (mq.matches && V.sec === 'forms' && V.sel && V.sel !== e.detail.prev.sel) document.querySelector('.builder > .card:last-child')?.scrollIntoView({ block: 'start' });
  });

  // ---------- touch dragging for kanban cards ----------
  const HOLD_MS = 300, SLOP = 10;
  let T = null;   // {card, id, x0, y0, timer, dragging, ghost, dx, dy, over, scrollTimer}
  const colAt = (x, y) => document.elementFromPoint(x, y)?.closest('.kanban .col');
  function start(card, t) {
    const r = card.getBoundingClientRect();
    const ghost = card.cloneNode(true); ghost.classList.add('kghost'); ghost.style.width = r.width + 'px';
    document.body.appendChild(ghost);
    Object.assign(T, { dragging: true, ghost, dx: t.clientX - r.left, dy: t.clientY - r.top });
    card.classList.add('lifting');
    navigator.vibrate?.(15);
    move(t);
  }
  function move(t) {
    T.ghost.style.left = t.clientX - T.dx + 'px'; T.ghost.style.top = t.clientY - T.dy + 'px';
    const col = colAt(t.clientX, t.clientY);
    if (col !== T.over) { T.over?.classList.remove('over'); col?.classList.add('over'); T.over = col; }
    // near the board's left/right edge: scroll it so far-away columns can be reached
    const board = T.card.closest('.kanban'), b = board.getBoundingClientRect();
    clearInterval(T.scrollTimer);
    const edge = t.clientX < b.left + 40 ? -1 : t.clientX > b.right - 40 ? 1 : 0;
    if (edge) T.scrollTimer = setInterval(() => { board.scrollLeft += edge * 12; }, 16);
  }
  function end(drop, t) {
    if (!T) return;
    clearTimeout(T.timer); clearInterval(T.scrollTimer);
    const s = T; T = null;
    if (!s.dragging) return;
    s.ghost.remove(); s.card.classList.remove('lifting'); s.over?.classList.remove('over');
    // the tap that ends a drag must not open the record
    const swallow = (e) => { e.stopPropagation(); e.preventDefault(); };
    document.addEventListener('click', swallow, { capture: true, once: true }); setTimeout(() => document.removeEventListener('click', swallow, true), 400);
    const col = drop && t && colAt(t.clientX, t.clientY);
    if (col) moveRec(col.dataset.form, col.dataset.field, JSON.parse(col.dataset.val), s.id);
  }
  document.addEventListener('touchstart', (e) => {
    const card = e.target.closest?.('.kanban .kcard');
    if (!card || e.touches.length !== 1 || card.getAttribute('draggable') !== 'true') return;
    const t = e.touches[0];
    T = { card, id: card.dataset.id, x0: t.clientX, y0: t.clientY, dragging: false };
    T.timer = setTimeout(() => { if (T && !T.dragging) start(card, { clientX: T.x0, clientY: T.y0 }); }, HOLD_MS);
  }, { passive: true });
  document.addEventListener('touchmove', (e) => {
    if (!T) return;
    const t = e.touches[0];
    if (T.dragging) { e.preventDefault(); move(t); return; }          // non-passive: stops the page scrolling while dragging
    if (Math.abs(t.clientX - T.x0) > SLOP || Math.abs(t.clientY - T.y0) > SLOP) { clearTimeout(T.timer); T = null; }   // it's a scroll
  }, { passive: false });
  document.addEventListener('touchend', (e) => end(true, e.changedTouches[0]));
  document.addEventListener('touchcancel', () => end(false));
  document.addEventListener('contextmenu', (e) => { if (T?.dragging || e.target.closest?.('.kanban .kcard[draggable="true"]') && T) e.preventDefault(); });

  syncBar();
})();
