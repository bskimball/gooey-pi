(() => {
  const app = document.querySelector('.app');
  document.querySelectorAll('.theme-button').forEach(button => button.addEventListener('click', () => {
    app.dataset.theme = app.dataset.theme === 'dark' ? 'light' : 'dark';
  }));
  document.querySelectorAll('.prompt-choice').forEach(choice => choice.addEventListener('click', () => {
    const draft = app.querySelector('textarea');
    draft.value = choice.textContent;
    draft.focus();
  }));
  const range = app.querySelector('[type=range]');
  const output = app.querySelector('output');
  const search = app.querySelector('[type=search]');
  const cards = [...app.querySelectorAll('[data-name]')];
  const artButtons = app.querySelectorAll('.art-button');
  function setQuiet(value) {
    app.toggleAttribute('data-muted', value);
    artButtons.forEach(button => {
      button.setAttribute('aria-pressed', String(!value));
      button.title = value ? 'Show artwork' : 'Hide artwork';
    });
  }
  setQuiet(false);
  artButtons.forEach(button => button.addEventListener('click', () => setQuiet(!app.hasAttribute('data-muted'))));
  app.querySelectorAll('[data-goto]').forEach(button => button.addEventListener('click', () => {
    app.dataset.view = button.dataset.goto;
  }));
  range.addEventListener('input', () => {
    setQuiet(false);
    output.value = `${range.value}%`;
    app.style.setProperty('--intensity', String(range.valueAsNumber / 100));
    range.style.setProperty('--amount', output.value);
  });
  app.querySelectorAll('[data-toggle]').forEach(box => box.addEventListener('change', () => setQuiet(false)));
  search.addEventListener('input', () => {
    const term = search.value.trim().toLowerCase();
    let count = 0;
    for (const card of cards) {
      card.hidden = !card.dataset.name.includes(term);
      if (!card.hidden) count++;
    }
    app.querySelector('.project-count').textContent = `${count} project${count === 1 ? '' : 's'}`;
    app.querySelector('.no-projects').hidden = count > 0;
  });
})();
