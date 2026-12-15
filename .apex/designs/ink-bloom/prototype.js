(() => {
  const $ = s => document.querySelector(s);
  const all = s => [...document.querySelectorAll(s)];
  const app = $('.desktop');
  const input = $('textarea');
  const tray = $('.queued');
  const search = $('input[type=search]');
  const title = $('.session-name');
  const tabs = all('.tabs button');
  const tabsByName = tabs.map(button => button.dataset.command);
  const diffs = [
    ['@@ -48,4 +48,6 @@','  const markers = solarTimes(day)','- drawMarkers(markers)','+ drawMarkers(markers, {','+   timeZone: station.timeZone,','+   labelOffset: 16,','+ })'],
    ['@@ -22,2 +22,3 @@','- const time = date.toISOString()','+ const time = formatLocalTime(','+   date, station.timeZone','+ )'],
    ['@@ -12,2 +12,5 @@','+ it("uses local solar time", () => {','+   expect(labels.sunrise)','+     .toBe("7:11 AM")','+ })']
  ];
  let lastScreen = 'session';
  let activeName = title.textContent;
  const setBusy = busy => {
    app.dataset.busy = String(busy);
    input.placeholder = busy ? 'Enter to steer, Ctrl+Enter to queue…' : 'Ask Apex anything…';
    $('.state-copy').textContent = busy ? 'Running tests' : 'Stopped';
    $('.send').setAttribute('aria-label', busy ? 'Steer this run' : 'Send message');
    $('.running span').textContent = busy ? '1' : '0';
    $('.test-state').textContent = busy ? 'Running' : 'Paused';
    $('.attention').hidden = !busy;
  };
  function show(screen) {
    if (screen === 'appearance' || screen === 'projects') {
      if (['session','new'].includes(app.dataset.screen)) lastScreen = app.dataset.screen;
    }
    app.dataset.screen = screen;
    title.textContent = {new:'New session', session:activeName, appearance:'Appearance', projects:'Projects'}[screen];
  }
  function panel(name) {
    if (['appearance','projects'].includes(app.dataset.screen)) show(lastScreen);
    app.dataset.tab = name;
    app.classList.remove('hide-inspector');
    for (const tab of tabs) tab.setAttribute('aria-pressed',String(tab.dataset.command===name));
    for (const pane of all('[data-panel]')) pane.hidden = pane.dataset.panel !== name;
  }
  function diff(file) {
    $('.diff-title b').textContent = ['TideChart.tsx','solarTime.ts','TideChart.test.tsx'][file];
    $('.diff pre').replaceChildren(...diffs[file].map(line => {
      const row = document.createElement('span');
      row.textContent = line;
      row.className = line.startsWith('+') ? 'plus' : line.startsWith('-') ? 'minus' : '';
      return row;
    }));
  }
  function send(queue) {
    const message = input.value.trim();
    if (!message) return;
    if (queue && app.dataset.busy==='true') {
      tray.hidden = false;
      $('.queued span').textContent = 'Queued: ' + message;
    } else {
      if (app.dataset.screen === 'new') {
        activeName = message.slice(0,42);
        show('session');
        app.classList.add('draft-session');
        $('.added').replaceChildren();
      }
      const turn = document.createElement('p');
      turn.textContent = message;
      $('.added').append(turn);
      setBusy(true);
      $('.conversation').scrollTop = $('.conversation').scrollHeight;
    }
    input.value = '';
    $('.send').disabled = true;
  }
  app.addEventListener('click', event => {
    const button=event.target.closest('[data-command]');
    if (!button) return;
    const action = button.dataset.command;
    if (tabsByName.includes(action)) return panel(action);
    switch (action) {
      case 'theme': app.dataset.theme = app.dataset.theme==='light'?'dark':'light'; break;
      case 'art': app.classList.toggle('no-art'); break;
      case 'sidebar': app.classList.toggle('hide-side'); break;
      case 'inspector': app.classList.toggle('hide-inspector'); break;
      case 'terminal': if (['appearance','projects'].includes(app.dataset.screen)) show(lastScreen);app.classList.toggle('show-terminal'); $('.conversation').scrollTop = $('.conversation').scrollHeight; break;
      case 'search': search.focus(); break;
      case 'group': button.setAttribute('aria-expanded', String(button.getAttribute('aria-expanded') !== 'true')); break;
      case 'fold': { const opened=all('.group-name[aria-expanded=true]').length;all('.group-name').forEach(group=>group.setAttribute('aria-expanded',String(!opened))); break; }
      case 'sort': $('.project-groups').replaceChildren(...all('.group').reverse()); break;
      case 'projects': case 'appearance': show(action); break;
      case 'back': show(lastScreen); break;
      case 'new': case 'history':
        show('new'); setBusy(false);tray.hidden=true;input.value='';$('.send').disabled=true;
        if (action==='history') title.textContent = button.querySelector('b,span:not(.cover)')?.textContent || 'New session';
        break;
      case 'session': activeName='Tide chart annotations';app.classList.remove('draft-session');show('session');setBusy(true);$('.added').replaceChildren();break;
      case 'suggest': input.value=button.textContent; input.focus();$('.send').disabled=false;break;
      case 'diff': diff(Number(button.dataset.file));panel('changes');break;
      case 'send':send(false);break;
      case 'stop':setBusy(false);break;
      case 'dequeue':tray.hidden=true;break;
    }
  });
  input.addEventListener('input',()=>{ $('.send').disabled=!input.value.trim() });
  input.addEventListener('keydown',e=>{if(e.key==='Enter'&&!e.shiftKey&&!e.isComposing){e.preventDefault();send(e.ctrlKey||e.metaKey)}});
  search.addEventListener('input',()=>{
    const q=search.value.trim().toLowerCase();
    for(const group of all('.group')) {
      group.hidden=!group.textContent.toLowerCase().includes(q);
      if (q&&!group.hidden) group.querySelector('button').setAttribute('aria-expanded','true');
    }
  });
  $('input[type=range]').addEventListener('input',event=>{
    app.classList.remove('no-art');
    $('output').textContent = event.target.value+'%';app.style.setProperty('--strength',event.target.value/100);
  });
  $('.send').disabled=true;diff(0);panel('overview');
})();
