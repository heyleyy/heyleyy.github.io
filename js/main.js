// Highlights the nav link of the section currently in view.
(() => {
  const links = [...document.querySelectorAll('.nav a')];
  const byId = new Map(links.map(a => [a.getAttribute('href').slice(1), a]));
  const setActive = id => links.forEach(a => a.classList.toggle('active', a === byId.get(id)));

  const observer = new IntersectionObserver(entries => {
    entries.forEach(e => { if (e.isIntersecting) setActive(e.target.id); });
  }, { rootMargin: '-30% 0px -60% 0px' });

  document.querySelectorAll('main section[id]').forEach(s => observer.observe(s));
  setActive(location.hash.slice(1) || 'about');
})();

// Dark-mode toggle: starts from the OS setting; a click flips it and remembers the choice.
(() => {
  const root = document.documentElement;
  const btn = document.querySelector('.theme-toggle');
  const media = matchMedia('(prefers-color-scheme: dark)');
  const current = () => root.dataset.theme || (media.matches ? 'dark' : 'light');
  const label = () => btn.setAttribute('aria-pressed', String(current() === 'dark'));

  btn.addEventListener('click', () => {
    const next = current() === 'dark' ? 'light' : 'dark';
    root.dataset.theme = next;
    try { localStorage.setItem('theme', next); } catch (e) {}
    label();
  });
  media.addEventListener('change', label);
  label();
})();
