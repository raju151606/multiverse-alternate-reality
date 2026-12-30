// The game HUD: a status block, a key prompt, name labels, notices, and one side panel at a time
// (conversation, journal, actions) with a keyboard-and-mouse option list. DOM only; it shows what
// index.mjs gives it and calls back with the chosen option. Styles live in shell.html (#g-*).
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

export function createHud(root = document.getElementById('hud')) {
  const el = (tag, id, parent = root) => { const e = document.createElement(tag); if (id) e.id = id; parent.appendChild(e); return e; };
  const status = el('div', 'g-status');
  const prompt = el('div', 'g-prompt');
  const notice = el('div', 'g-notice');
  const labels = el('div', 'g-labels');
  const panel = el('div', 'g-panel');
  panel.addEventListener('pointerdown', e => e.stopPropagation());
  let options = [], sel = 0, onPick = null, onClose = null, kind = null;
  const pool = [];

  function setStatus(html) { if (status._h !== html) { status.innerHTML = html; status._h = html; } }
  function setPrompt(html) { if (prompt._h !== html) { prompt.innerHTML = html; prompt._h = html; prompt.classList.toggle('on', !!html); } }

  // ------------------------------------------------------------ notices (things Luis saw, heard or read)
  const queue = []; let noticeT = 0, started = false;
  function pushNotice(html, ms = 6500) { queue.push({ html, ms }); if (started && !noticeT) nextNotice(); }
  function start() { if (started) return; started = true; if (!noticeT) nextNotice(); }
  function nextNotice() {
    const n = queue.shift();
    if (!n) { notice.classList.remove('on'); noticeT = 0; return; }
    notice.innerHTML = n.html; notice.classList.add('on');
    noticeT = setTimeout(() => { notice.classList.remove('on'); noticeT = setTimeout(nextNotice, 450); }, n.ms);
  }

  // ------------------------------------------------------------ labels above people and doors
  function setLabels(items) {
    while (pool.length < items.length) { const d = el('div', null, labels); d.className = 'g-label'; pool.push(d); }
    pool.forEach((d, i) => {
      const it = items[i];
      if (!it) { d.style.display = 'none'; return; }
      d.style.display = '';
      d.style.transform = `translate(${Math.round(it.x)}px, ${Math.round(it.y)}px) translate(-50%, -100%)`;
      d.style.opacity = it.alpha.toFixed(2);
      const h = `<b>${esc(it.name)}</b>${it.sub ? `<span>${esc(it.sub)}</span>` : ''}`;
      if (d._h !== h) { d.innerHTML = h; d._h = h; }
      d.classList.toggle('door', !!it.door);
      d.classList.toggle('say', !!it.say);
    });
  }

  // ------------------------------------------------------------ the side panel
  /** spec: { kind, title, sub, body (html), options: [{ label, hint, group, disabled }], onPick(i), onClose() } */
  function open(spec) {
    kind = spec.kind; options = spec.options ?? []; onPick = spec.onPick; onClose = spec.onClose;
    sel = Math.min(spec.keepSel ? sel : 0, Math.max(0, options.length - 1));
    while (options[sel]?.disabled && sel < options.length - 1) sel++;
    let lastGroup = null, html = `<div class="g-head"><div class="g-title">${esc(spec.title)}</div>${spec.sub ? `<div class="g-sub">${spec.sub}</div>` : ''}</div>`;
    if (spec.tabs) html += `<div class="g-tabs">${spec.tabs.map((t, i) => `<span class="${t.on ? 'on' : ''}" data-tab="${i}">${esc(t.label)}</span>`).join('')}</div>`;
    html += `<div class="g-body">${spec.body ?? ''}</div>`;
    if (options.length) {
      html += '<ol class="g-opts">';
      options.forEach((o, i) => {
        if (o.group && o.group !== lastGroup) { html += `<li class="g-group">${esc(o.group)}</li>`; lastGroup = o.group; }
        html += `<li data-i="${i}" class="${o.disabled ? 'off' : ''}"><span class="k">${i < 9 ? i + 1 : ''}</span>${esc(o.label)}${o.hint ? `<em>${esc(o.hint)}</em>` : ''}</li>`;
      });
      html += '</ol>';
    }
    if (spec.foot) html += `<div class="g-foot">${spec.foot}</div>`;
    panel.innerHTML = html;
    panel.className = 'on ' + (spec.kind ?? '');
    panel.querySelectorAll('li[data-i]').forEach(li => {
      li.addEventListener('click', () => choose(+li.dataset.i));
      li.addEventListener('pointerenter', () => { sel = +li.dataset.i; mark(); });
    });
    panel.querySelectorAll('[data-tab]').forEach(t => t.addEventListener('click', () => spec.onTab?.(+t.dataset.tab)));
    panel.querySelectorAll('[data-act]').forEach(b => b.addEventListener('click', () => spec.onAct?.(b.dataset.act)));
    mark();
    const body = panel.querySelector('.g-body');
    if (spec.scrollTop !== undefined && body) body.scrollTop = spec.scrollTop;
  }
  function mark() {
    panel.querySelectorAll('li[data-i]').forEach(li => li.classList.toggle('sel', +li.dataset.i === sel));
    panel.querySelector('li.sel')?.scrollIntoView({ block: 'nearest' });
  }
  function choose(i) { if (!options[i] || options[i].disabled) return; sel = i; onPick?.(i); }
  function close() { if (!kind) return; panel.className = ''; panel.innerHTML = ''; const f = onClose; kind = null; options = []; f?.(); }
  /** Keys while a panel is open. Returns true if used. */
  function key(e) {
    if (!kind) return false;
    if (e.code === 'Escape') { close(); return true; }
    if (e.code === 'ArrowDown' || e.code === 'KeyS') { do sel = (sel + 1) % Math.max(1, options.length); while (options[sel]?.disabled && options.length > 1); mark(); return true; }
    if (e.code === 'ArrowUp' || e.code === 'KeyW') { do sel = (sel - 1 + options.length) % Math.max(1, options.length); while (options[sel]?.disabled && options.length > 1); mark(); return true; }
    if (e.code === 'Enter' || e.code === 'Space') { choose(sel); return true; }
    const m = /^(Digit|Numpad)([1-9])$/.exec(e.code);
    if (m) { choose(+m[2] - 1); return true; }
    return false;
  }
  const scrollOf = () => panel.querySelector('.g-body')?.scrollTop ?? 0;

  return { start, setStatus, setPrompt, pushNotice, setLabels, open, close, key, get kind() { return kind; }, scrollOf, esc };
}
