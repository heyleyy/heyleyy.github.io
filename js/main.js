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
