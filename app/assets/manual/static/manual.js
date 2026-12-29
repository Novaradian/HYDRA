document.addEventListener('DOMContentLoaded', () => {
  // click a figure to enlarge it
  const box = document.createElement('dialog'); box.id = 'lightbox'; box.setAttribute('aria-label', 'Enlarged figure'); box.innerHTML = '<img alt="">'; document.body.append(box);
  box.addEventListener('click', () => box.close()); document.addEventListener('keydown', e => { if (e.key === 'Escape' && box.open) box.close(); });
  document.querySelectorAll('article figure img').forEach(im => {
    im.tabIndex = 0; im.setAttribute('role', 'button');
    const open = () => { const b = box.firstChild; b.src = im.src; b.alt = im.alt; box.classList.toggle('tall', im.naturalHeight > im.naturalWidth * .8); box.showModal(); };
    im.addEventListener('click', open); im.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); } });
  });
  // pictures with switchable states
  document.querySelectorAll('.states').forEach(s => {
    const b = [...s.querySelectorAll('[role=tab]')], p = [...s.querySelectorAll('[role=tabpanel]')];
    const show = i => { b.forEach((x, k) => { x.setAttribute('aria-selected', k === i); x.tabIndex = k === i ? 0 : -1; p[k].hidden = k !== i; }); };
    b.forEach((x, i) => { x.addEventListener('click', () => show(i)); x.addEventListener('keydown', e => { const d = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0; if (d) { const n = (i + d + b.length) % b.length; show(n); b[n].focus(); } }); });
    show(0);
  });
  // clips play only while visible, and never by themselves when the reader prefers less motion
  const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  document.querySelectorAll('.clip').forEach(c => {
    const v = c.querySelector('video'), b = c.querySelector('button'); let want = !still;
    const run = on => on ? v.play().catch(() => {}) : v.pause();
    v.addEventListener('play', () => b.textContent = 'Pause'); v.addEventListener('pause', () => b.textContent = 'Play');
    [b, v].forEach(x => x.addEventListener('click', () => { want = v.paused; run(want); }));
    new IntersectionObserver(es => run(es[es.length - 1].isIntersecting && want), { threshold: .3 }).observe(v);
  });
});
