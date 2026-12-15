(() => {
  const main = document.querySelector('main');
  const all = q => [...main.querySelectorAll(q)];
  const feedback = main.querySelector('.feedback');
  let timeout;
  const tell = text => {
    feedback.textContent = text;
    feedback.hidden = false;
    clearTimeout(timeout);
    timeout = setTimeout(() => { feedback.hidden = true; }, 2500);
  };
  const setState = working => {
    main.dataset.running = String(working);
    all('.switch button').forEach(b => b.setAttribute('aria-pressed',String((b.dataset.action === 'run') === working)));
    all('textarea').forEach(box => {box.placeholder = working ? 'Send a follow-up…' : 'Ask Apex anything…'});
    all('.send').forEach(b => {b.title = working ? 'Steer this run' : 'Send message'; b.setAttribute('aria-label',b.title)});
  };
  const sync = draft => all('textarea').forEach(t => {
    if (t.value !== draft) t.value = draft;
    t.classList.toggle('multiline',draft.includes('\n') || draft.length > 65);
  });
  const submit = queue => {
    if (!main.querySelector('textarea').value.trim()) return tell('Type a message in any option to compare all three.');
    const working = main.dataset.running === 'true';
    tell('Preview: '+ (working ? queue ? 'queued for later.' : 'steered the current run.' : 'started a new run.'));
    sync('');setState(true);
  };
  const menus = { context:['Attach file','Add selection','Mention a file'], level:['Low','Medium','High','Extra high'], model:['GPT-6.3 Astra','Gemini 4 Neon'], commands:['/review','/plan','/compact'],config:['Mode: Apex','Mode: Work','Select model…','Thinking effort…'] };
  function close(){all('.menu').forEach(menu=>menu.hidden=true)}
  function open(trigger,key) {
    const demo=trigger.closest('.demo'), menu=demo.querySelector('.menu'), input=demo.querySelector('textarea');
    menu.replaceChildren();
    for (const choice of menus[key]) {
      const item=document.createElement('button');item.textContent=choice;
      item.onclick=event=>{
        event.stopPropagation();close();
        if(choice==='Select model…')return open(trigger,'model');
        if(choice==='Thinking effort…')return open(trigger,'level');
        if(['context','commands'].includes(key))sync((key==='commands'?choice:choice==='Attach file'?'@TideChart.tsx':choice==='Add selection'?'@selection':'@')+' '+input.value);
        else all('.'+(key==='config'?'mode':key)).forEach(e=>e.textContent=choice.replace('Mode: ',''));
        input.focus();
      };
      menu.append(item);
    }
    menu.hidden=false;
    const rect=trigger.getBoundingClientRect(),bounds=demo.getBoundingClientRect();
    menu.style.left=Math.max(0,Math.min(bounds.width-menu.offsetWidth,rect.left-bounds.left))+'px';
    menu.style.top=rect.top-bounds.top-menu.offsetHeight-5+'px';
    menu.querySelector('button').focus();
  }
  main.addEventListener('input',e=>{if(e.target.matches('textarea'))sync(e.target.value)});
  main.addEventListener('keydown',e=>{
    if(e.key==='Escape')close();
    if(e.key==='Enter' && !e.isComposing && !e.shiftKey && e.target.matches('textarea')){e.preventDefault();submit(e.ctrlKey||e.metaKey)}
  });
  main.addEventListener('click',e=>{
    const b=e.target.closest('[data-action]');close(); if(!b)return;
    const key=b.dataset.action;
    if(Object.hasOwn(menus,key))return open(b,key);
    if(key==='theme')main.classList.toggle('light');
    if(key==='run'||key==='stop')setState(key==='run');
    if(key==='send')submit(false);
    if(key==='usage')tell('24% of the context window used');
    if(key==='voice')sync('Show the local time on both chart markers.');
    if(key==='attach')sync('@TideChart.tsx '+main.querySelector('textarea').value);
  });
  setState(true);
})();
