(() => {
  // Design can remount identical HTML on every frame. Keep the live board and
  // its clock when the source is unchanged, but accept edits on the next load.
  const board = document.getElementById('board')
  const scriptURL = document.currentScript.src
  if (window.submitMotion?.board === board && window.submitMotion.scriptURL === scriptURL) return
  window.submitMotion?.dispose()
  const source = board.innerHTML
  const mounts = new MutationObserver(() => {
    if (board.isConnected) return
    const next = document.getElementById('board')
    if (next && next.innerHTML === source && document.querySelector('script[src]')?.src === scriptURL) {
      next.replaceWith(board)
    }
  })
  mounts.observe(document.body, {childList: true})
  const main = document.querySelector('main')
  const root = document.documentElement
  const slider = document.querySelector('input')
  const play = document.querySelector('#play')
  const theme = document.querySelector('#theme')
  root.classList.remove('dark')
  const reduced = matchMedia('(prefers-reduced-motion: reduce)')
  // A remount between pointerdown and pointerup cancels the browser's click.
  // Keyboard and assistive activation still arrive as zero-detail clicks.
  function bind(button, activate) {
    button.onpointerdown = event => {
      if (event.isPrimary && event.button === 0) activate()
    }
    button.onclick = event => {
      if (event.detail === 0) activate()
    }
  }
  const variants = [
    ['Morph', 220, 'The arrow widens into a square.'],
    ['Lift', 200, 'The arrow flies up and the square follows.'],
    ['Iris', 240, 'A red circle expands from the center.'],
    ['Split', 260, 'The arrow slides aside to reveal Stop.'],
  ]
  const clamp = n => Math.min(1, Math.max(0, n))
  const mix = (a, b, t) => a + (b - a) * t
  const color = (a, b, t) => 'color-mix(in srgb, var(--' + a + '), ' + b + ' ' + t * 100 + '%)'
  const arrow = '<path d="M11.5 15 16 10.5 20.5 15M16 10.5v11" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" fill="none"/>'
  const stop = '<rect x="12.25" y="12.25" width="7.5" height="7.5" rx=".65" fill="white"/>'
  const disc = '<circle cx="16" cy="16" r="16"/>'
  const icons = {
    Morph: '<path stroke="currentColor" fill="currentColor" stroke-linejoin="round"/>',
    Lift: '<g>' + arrow + stop.replace('x="12.25"', 'transform="translate(0 25)" x="12.25"') + '</g>',
    Iris: arrow + '<circle cx="16" cy="16" fill="var(--danger)"/>' + stop,
    Split: stop,
  }

  // The close-up isolates the rightmost action. The toolbar also retains the follow-up control.
  let unique = 0
  function makeButton(slot, name, context) {
    const split = name === 'Split'
    const follow = context === 'composer' || split
    const id = 'clip-' + unique++
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
    svg.setAttribute('viewBox', split && context === 'film' ? '-7 -7 46 46' : '0 0 32 32')
    svg.setAttribute('width', '100%')
    svg.setAttribute('height', '100%')
    svg.setAttribute('aria-hidden', 'true')
    const following = follow ? '<g class="follow">' + disc + arrow + '</g>' : ''
    svg.innerHTML =
      '<defs><clipPath id="' + id + '">' + disc + '</clipPath></defs>' +
      (split ? '' : following) +
      '<g class="front"><g class="base">' + disc + '</g>' +
      '<g class="symbol" clip-path="url(#' + id + ')">' + icons[name] + '</g></g>' +
      (split ? following : '')
    slot.append(svg)
    const base = svg.querySelector('.base')
    const symbol = svg.querySelector('.symbol')
    const followup = svg.querySelector('.follow')
    const front = svg.querySelector('.front')
    const icon = symbol.firstElementChild
    const set = (node, transform) => node.setAttribute('transform', transform)
    const move = x => 'translate(' + x + ' 0)'
    const scale = s => 'translate(16 16) scale(' + s + ') translate(-16 -16)'
    return t => {
      const x = split && context !== 'composer' ? 18.5 * t - (context === 'film' ? 11 * t : 0) : 0
      set(front, move(x))
      if (followup) {
        const f = split ? t : clamp((t - .08) / .92)
        set(followup, move(x - 37 * f) + scale(split ? 1 : .93 + .07 * f))
        followup.style.fill = split ? color('primary', 'var(--selected)', t) : 'var(--selected)'
        followup.style.color = split ? color('glyph', 'var(--muted)', t) : 'var(--muted)'
        followup.style.opacity = split ? 1 : clamp((f - .49) * 2.2)
      }
      base.style.fill = split ? 'var(--danger)' : name === 'Iris' ? 'var(--primary)' : color('primary', 'var(--danger)', t)
      symbol.style.color = color('glyph', 'white', t)
      switch (name) {
        case 'Morph': {
          const top = mix(10.5, 12.75, t)
          const w = 3.25 * (1 - (1 - t) ** 2)
          const side = mix(4.5, 3.25, t)
          const shoulder = mix(15, 12.75, t)
          const joint = top + 1.6 * Math.sin(t * Math.PI)
          const bottom = mix(21.5, 19.25, t)
          const points = [[16,top], [16+side,shoulder], [16+w,joint], [16+w,bottom],
            [16-w,bottom], [16-w,joint], [16-side,shoulder]]
          icon.setAttribute('d', 'M' + points.join(' ') + 'Z')
          break
        }
        case 'Lift':
          set(icon, 'translate(0 ' + (-25 * t) + ')')
          break
        case 'Iris':
          symbol.children[1].setAttribute('r', 16 * t)
          symbol.lastElementChild.style.opacity = clamp((t - .17) * 4)
          set(symbol.lastElementChild, scale(.6 + .4 * t))
          break
        case 'Split':
          set(symbol, scale(.78 + .22 * t))
          break
      }
    }
  }

  const rows = variants.map(([name, duration, description], index) => {
    const row = document.querySelector('#study').content.firstElementChild.cloneNode(true)
    const get = selector => row.querySelector(selector)
    get('.number').textContent = '0' + (index + 1)
    get('h2').textContent = name
    get('.duration').textContent = duration + ' ms'
    get('.study').title = description
    for (const sample of [0, .25, .5, .75, 1]) {
      const frame = document.createElement('span')
      get('.film').append(frame)
      makeButton(frame, name, 'film')(sample)
    }
    const detail = makeButton(get('.detail'), name, 'detail')
    const actual = makeButton(get('.actual'), name, 'composer')
    const tools = get('.tools')
    const prompt = get('.prompt')
    const placeholder = get('.placeholder')
    const buttons = row.querySelectorAll('button')
    buttons.forEach(button => {
      button.title = description + ' Click to switch all four.'
      bind(button, () => goTo(position === 0 ? 1 : position === 1 ? 0 : direction > 0 ? 0 : 1))
    })
    main.append(row)
    return p => {
      const t = clamp(p * 260 / duration)
      const eased = t * t * (3 - 2 * t)
      detail(eased)
      actual(eased)
      tools.style.transform = 'translateX(' + (-37 * eased) + 'px)'
      prompt.style.opacity = clamp(1 - eased * 2)
      placeholder.style.opacity = clamp(eased * 2 - 1)
      buttons.forEach(button => button.setAttribute('aria-label', name + (p > .5 ? ' · Stop' : ' · Submit')))
    }
  })

  let rate = .5
  let position = 0
  let direction = 1
  let looping = !reduced.matches
  let hold = 850
  let last = 0
  let frameId
  function draw() {
    rows.forEach(render => render(position))
    slider.value = Math.round(position * 1000)
    slider.style.setProperty('--progress', position * 100 + '%')
    slider.setAttribute('aria-valuetext', Math.round(position * 100) + '% toward Stop')
  }
  function schedule() {
    cancelAnimationFrame(frameId)
    last = performance.now()
    frameId = requestAnimationFrame(tick)
  }
  function tick(now) {
    if (!main.isConnected) return
    const delta = Math.max(0, Math.min(now - last, 64))
    last = now
    if (hold > 0) hold -= delta
    else {
      position = clamp(position + direction * delta * rate / 260)
      draw()
      if (position === 1 || position === 0) {
        if (!looping) return
        hold = 1150
        direction *= -1
      }
    }
    frameId = requestAnimationFrame(tick)
  }
  function setLoop(enabled) {
    looping = enabled
    root.classList.toggle('paused', !enabled)
    play.title = enabled ? 'Pause loop' : 'Play loop'
    play.setAttribute('aria-label', play.title)
    cancelAnimationFrame(frameId)
    if (enabled) {
      if (position === 0 || position === 1) direction = position ? -1 : 1
      schedule()
    } else hold = 0
  }
  function goTo(end) {
    setLoop(false)
    direction = end ? 1 : -1
    if (reduced.matches) {
      position = end
      draw()
    } else schedule()
  }
  bind(play, () => setLoop(!looping))
  slider.onpointerdown = event => {
    event.preventDefault()
    setLoop(false)
    const bounds = slider.getBoundingClientRect()
    const seek = e => {
      position = clamp((e.clientX - bounds.left - 7.5) / (bounds.width - 15))
      draw()
    }
    root.setPointerCapture(event.pointerId)
    root.addEventListener('pointermove', seek)
    root.addEventListener('lostpointercapture', () => root.removeEventListener('pointermove', seek), {once:true})
    seek(event)
  }
  slider.oninput = () => {
    setLoop(false)
    position = Number(slider.value) / 1000
    draw()
  }
  document.querySelectorAll('[data-end]').forEach(button => {
    bind(button, () => goTo(Number(button.dataset.end)))
  })
  const speeds = document.querySelectorAll('[data-rate]')
  speeds.forEach(button => {
    bind(button, () => {
      rate = Number(button.dataset.rate)
      speeds.forEach(b => b.setAttribute('aria-pressed', b === button))
    })
  })
  bind(theme, () => theme.setAttribute('aria-pressed', root.classList.toggle('dark')))
  window.submitMotion = {
    board, scriptURL,
    dispose() {
      mounts.disconnect()
      cancelAnimationFrame(frameId)
      reduced.onchange = null
    },
  }
  reduced.onchange = () => { if (reduced.matches) setLoop(false) }
  draw()
  setLoop(looping)
})()
