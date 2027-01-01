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

// Footer year
(function () {
  const y = document.getElementById('footer-year');
  if (y) y.textContent = new Date().getFullYear();
})();
