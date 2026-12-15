(() => {
  const app=document.querySelector('main');
  const $=q=>app.querySelector(q), all=q=>Array.from(app.querySelectorAll(q));
  const draft=$('textarea'), query=$('.query input');
  const panels=all('[data-view]').map(p=>p.dataset.view);
  let parentMenu=null, timer;
  function show(name) {
    app.dataset.open=name;
    for (const b of all('.dock [data-action]')) {
      if(panels.includes(b.dataset.action)) b.setAttribute('aria-expanded',String(b.dataset.action===name));
    }
    if(name==='model'){query.value='';filter()}
  }
  function filter(){
    const buttons=all('.models .item');
    for(const b of buttons)b.hidden=!b.textContent.toLowerCase().includes(query.value.trim().toLowerCase());
    for(const label of all('.provider')){
      let next=label.nextElementSibling;
      while(next && next.classList.contains('item') && next.hidden)next=next.nextElementSibling;
      label.hidden=!next?.classList.contains('item');
    }
    $('.no-results').hidden=buttons.some(b=>!b.hidden);
  }
  function send(queue) {
    if(!draft.value.trim()){draft.focus();return}
    const feedback=$('.feedback');
    feedback.textContent='Preview: '+(app.dataset.running==='false'?'message sent.':queue?'message queued.':'run steered.');
    feedback.hidden=false;
    clearTimeout(timer);timer=setTimeout(()=>feedback.hidden=true,1900);
    draft.value='';$('.chip').hidden=true;app.dataset.running='true';draft.placeholder='Send a follow-up…';show('none');
  }
  query.addEventListener('input',filter);
  app.addEventListener('click',e=>{
    const button=e.target.closest('button');
    if(!button){if(!e.target.closest('.popup'))show('none');return}
    const key=button.dataset.action, current=app.dataset.open;
    if(panels.includes(key)){
      parentMenu=button.closest('.popup')&&current==='config'?'config':null;
      show(current===key?'none':key);return;
    }
    if(button.dataset.value){
      const choice=button.dataset.value;
      if(['mode','level','checkout','model'].includes(current)){
        for(const label of all('.'+current))label.textContent=choice;
        for(const option of all(`[data-view="${current}"] [data-value]`)) option.setAttribute('aria-pressed',String(option===button));
        show(parentMenu||'none');parentMenu=null;
      } else {
        $('.chip span').textContent=({files:'',skill:'$',mention:'@'})[current]+choice;
        $('.chip').hidden=false;show('none');draft.focus();
      }
      return;
    }
    if(key==='theme'){app.classList.toggle('light');return}
    if(key==='fast'){button.setAttribute('aria-pressed',String(button.getAttribute('aria-pressed')!=='true'));return}
    if(key==='remove')$('.chip').hidden=true;
    if(key==='stop'){app.dataset.running='false';draft.placeholder='Ask Apex anything…'}
    if(key==='voice')draft.value='Check the time zone in the exported chart.';
    if(key==='send')return send(false);
    if(key==='close'&&parentMenu){show(parentMenu);parentMenu=null;return}
    show('none');
  });
  document.addEventListener('keydown',e=>{
    if(e.key==='Escape'){show(parentMenu||'none');parentMenu=null;draft.focus()}
    if(e.target===draft&&e.key==='Enter'&&!e.shiftKey&&!e.isComposing){e.preventDefault();send(e.ctrlKey||e.metaKey)}
  });
  show(app.dataset.open);
})();
