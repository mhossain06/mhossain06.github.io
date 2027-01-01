// Mobile menu
(function () {
  const btn = document.querySelector('.menu-btn');
  const nav = document.getElementById('site-nav');
  if (!btn || !nav) return;
  function set(open) {
    nav.classList.toggle('open', open);
    btn.setAttribute('aria-expanded', String(open));
    btn.textContent = open ? 'Close' : 'Menu';
  }
  btn.addEventListener('click', () => set(!nav.classList.contains('open')));
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && nav.classList.contains('open')) { set(false); btn.focus(); }
  });
})();

// Home page: switch between results
(function () {
  const tabs = document.querySelectorAll('.tabs button');
  const img = document.getElementById('stage-img');
  if (!tabs.length || !img) return;
  const title = document.getElementById('stage-title');
  const text = document.getElementById('stage-text');
  const link = document.getElementById('stage-link');
  tabs.forEach(tab => tab.addEventListener('click', () => {
    tabs.forEach(t => t.setAttribute('aria-pressed', String(t === tab)));
    img.src = tab.dataset.src;
    img.alt = tab.dataset.alt;
    title.textContent = tab.dataset.title;
    text.textContent = tab.dataset.text;
    link.href = tab.dataset.link;
  }));
})();

// Home page: count the key numbers up once, when they scroll into view.
// The real numbers stay in the HTML, so they show without JavaScript
// and for visitors who ask for reduced motion.
(function () {
  const nums = document.querySelectorAll('.figures strong');
  if (!nums.length || !('IntersectionObserver' in window)) return;
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const DURATION = 1600;
  const final = new Map();
  const show = (el, n) => { el.textContent = n.toLocaleString('en-US') + '+'; };
  const obs = new IntersectionObserver(entries => entries.forEach(e => {
    if (!e.isIntersecting) return;
    obs.unobserve(e.target);
    const target = final.get(e.target);
    const start = performance.now();
    (function step(now) {
      const t = Math.min(Math.max(now - start, 0) / DURATION, 1);
      show(e.target, Math.round(target * (1 - Math.pow(1 - t, 3))));
      if (t < 1) requestAnimationFrame(step);
    })(start);
  }), { threshold: 0.6 });
  nums.forEach(el => {
    final.set(el, parseInt(el.textContent.replace(/\D/g, ''), 10));
    show(el, 0);
    obs.observe(el);
  });
  addEventListener('beforeprint', () => nums.forEach(el => { obs.unobserve(el); show(el, final.get(el)); }));
})();

// Footer year
(function () {
  const y = document.getElementById('footer-year');
  if (y) y.textContent = new Date().getFullYear();
})();
