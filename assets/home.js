(() => {
  'use strict';
  const toast = document.getElementById('toast');
  let toastTimer = 0;
  function showToast(message) {
    toast.textContent = message;
    toast.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toast.classList.remove('show'), 2200);
  }
  document.querySelectorAll('[data-copy-path]').forEach(button => {
    button.addEventListener('click', async () => {
      const url = new URL(button.dataset.copyPath, window.location.href).href;
      try {
        await navigator.clipboard.writeText(url);
        showToast('URLをコピーしました');
      } catch (_) {
        window.prompt('このURLをコピーしてください', url);
      }
    });
  });
  const cards = [...document.querySelectorAll('.card')];
  const search = document.getElementById('demo-search');
  let filter = 'all';
  function applyFilter() {
    const query = search.value.trim().toLowerCase();
    cards.forEach(card => {
      const matchesFilter = filter === 'all' || card.dataset.category.split(' ').includes(filter);
      const matchesQuery = !query || card.textContent.toLowerCase().includes(query);
      card.hidden = !(matchesFilter && matchesQuery);
    });
  }
  document.querySelectorAll('[data-filter]').forEach(button => {
    button.addEventListener('click', () => {
      filter = button.dataset.filter;
      document.querySelectorAll('[data-filter]').forEach(item => item.classList.toggle('active', item === button));
      applyFilter();
    });
  });
  search.addEventListener('input', applyFilter);
})();
