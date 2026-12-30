// Inspired by React Bits SoftAurora (https://reactbits.dev/backgrounds/soft-aurora).
import * as stylex from '@stylexjs/stylex'
import { useEffect, useRef } from 'react'
import { parseCssColorToRgb, useApexThemePalette } from './theme'

const styles = stylex.create({
  canvas: { display: 'block', width: '100%', height: '100%', pointerEvents: 'none' },
})

export interface SoftAuroraProps {
  color1?: string
  color2?: string
  intensity?: number
  speed?: number
  lightMode?: boolean
  reducedMotion?: boolean
  xstyle?: stylex.StyleXStyles
}

const vertex = `#version 300 es
out vec2 uv;
void main() {
  vec2 corner = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  uv = vec2(corner.x, 1.0 - corner.y);
  gl_Position = vec4(corner * 2.0 - 1.0, 0.0, 1.0);
}`

const fragment = `#version 300 es
precision highp float;
in vec2 uv;
out vec4 pixel;
uniform vec3 color1, color2;
uniform float time, strength, aspect;

float hash(vec3 p) {
  p = fract(p * vec3(0.1031, 0.1030, 0.0973));
  p += dot(p, p.yzx + 33.33);
  return fract((p.x + p.y) * p.z);
}

float noise3(vec3 p) {
  vec3 i = floor(p);
  vec3 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  vec3 x = vec3(1,0,0), y = x.zxy, z = x.yzx;
  return mix(
    mix(mix(hash(i), hash(i+x), f.x), mix(hash(i+y), hash(i+x+y), f.x), f.y),
    mix(mix(hash(i+z), hash(i+x+z), f.x), mix(hash(i+y+z), hash(i+x+y+z), f.x), f.y),
    f.z);
}

void main() {
  float fade = 1.0 - smoothstep(0.04, 0.6, uv.y);
  if (fade == 0.0) { pixel = vec4(0); return; }
  float x = (uv.x - 0.5) * clamp(aspect, 1.0, 2.6);
  float t = time * 0.12;
  float wave = noise3(vec3(x * 2.3 + t, uv.y * 1.6, t + 4.7));
  float fold = noise3(vec3(x * 5.5 - t, wave * 2.4, 7.1 + t));
  float ridge = 0.03 + 0.24 * wave + 0.095 * (fold - 0.5);
  float d = uv.y - ridge;
  float veil = exp(-abs(d) * (d < 0.0 ? 6.0 : 18.0));
  float second = (uv.y - 0.27 + wave * 0.21 - fold * 0.08) * 16.0;
  float glow = 0.55 * veil + 0.28 * exp(-second * second) + 0.18 * exp(-uv.y * 7.0);
  vec3 tint = mix(color1, color2, smoothstep(0.16, 0.86, fold * 0.6 + uv.x * 0.4));
  float alpha = clamp(strength * glow * fade, 0.0, 1.0);
  pixel = vec4(tint * alpha, alpha);
}`

function createProgram(gl: WebGL2RenderingContext) {
  const program = gl.createProgram()
  if (!program) return null
  for (const [type, source] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]] as const) {
    const shader = gl.createShader(type)
    if (!shader) {
      gl.deleteProgram(program)
      return null
    }
    gl.shaderSource(shader, source)
    gl.compileShader(shader)
    gl.attachShader(program, shader)
    gl.deleteShader(shader)
  }
  gl.linkProgram(program)
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    gl.deleteProgram(program)
    return null
  }
  gl.useProgram(program)
  return program
}

function mountAurora(canvas: HTMLCanvasElement, gl: WebGL2RenderingContext) {
  let program: WebGLProgram | null = null
  let clock: WebGLUniformLocation | null = null
  let frame: number | undefined
  let previous: number | undefined
  let elapsed = 0
  let visible = true
  let measuredWidth = 0
  let measuredHeight = 0
  let options: Required<Omit<SoftAuroraProps, 'xstyle'>> | undefined

  function pause() {
    if (frame !== undefined) cancelAnimationFrame(frame)
    frame = previous = undefined
  }

  function draw(now: number) {
    if (!program || !options || document.hidden || !visible || !canvas.width || !canvas.height) return
    if (previous !== undefined) elapsed += (now - previous) * options.speed / 1000
    previous = now
    gl.uniform1f(clock, elapsed)
    gl.drawArrays(gl.TRIANGLES, 0, 3)
    if (!options.reducedMotion && options.speed && options.intensity > 0) frame = requestAnimationFrame(draw)
  }

  function refresh() {
    pause()
    if (!options || document.hidden || !visible || gl.isContextLost()) return
    // The diffuse gradients need only a modest drawing buffer, even on retina screens.
    measuredWidth = canvas.clientWidth
    measuredHeight = canvas.clientHeight
    const scale = Math.min(1, 1280 / Math.max(1, measuredWidth, measuredHeight))
    const width = Math.round(measuredWidth * scale)
    const height = Math.round(measuredHeight * scale)
    if (!width || !height) return
    if (canvas.width !== width) canvas.width = width
    if (canvas.height !== height) canvas.height = height
    if (!program) {
      program = createProgram(gl)
      if (!program) return
      clock = gl.getUniformLocation(program, 'time')
    }
    gl.viewport(0, 0, width, height)
    gl.uniform1f(gl.getUniformLocation(program, 'aspect'), width / height)
    gl.uniform1f(gl.getUniformLocation(program, 'strength'), options.intensity * (options.lightMode ? 0.55 : 1))
    gl.uniform3fv(gl.getUniformLocation(program, 'color1'), parseCssColorToRgb(options.color1))
    gl.uniform3fv(gl.getUniformLocation(program, 'color2'), parseCssColorToRgb(options.color2))
    draw(performance.now())
  }

  function lost(event: Event) {
    event.preventDefault()
    pause()
    program = null
  }

  // ResizeObserver also reports the initial size, already painted by update().
  const resize = new ResizeObserver(() => {
    if (canvas.clientWidth !== measuredWidth || canvas.clientHeight !== measuredHeight) refresh()
  })
  resize.observe(canvas)
  const intersection = new IntersectionObserver((entries) => {
    const entry = entries[entries.length - 1]
    if (entry && visible !== entry.isIntersecting) {
      visible = entry.isIntersecting
      refresh()
    }
  })
  intersection.observe(canvas)
  document.addEventListener('visibilitychange', refresh)
  canvas.addEventListener('webglcontextlost', lost)
  canvas.addEventListener('webglcontextrestored', refresh)

  return {
    update(next: Required<Omit<SoftAuroraProps, 'xstyle'>>) {
      options = next
      refresh()
    },
    dispose() {
      pause()
      resize.disconnect()
      intersection.disconnect()
      document.removeEventListener('visibilitychange', refresh)
      canvas.removeEventListener('webglcontextlost', lost)
      canvas.removeEventListener('webglcontextrestored', refresh)
      if (program) gl.deleteProgram(program)
      gl.useProgram(null)
      options = undefined
    },
  }
}

export function SoftAurora({ intensity = 0.6, speed = 1, xstyle, ...props }: SoftAuroraProps) {
  const palette = useApexThemePalette()
  const color1 = props.color1 ?? palette.apex
  const color2 = props.color2 ?? palette.interactionAccent
  const lightMode = props.lightMode ?? palette.isLight
  const reducedMotion = Boolean(props.reducedMotion || palette.reducedMotion)
  const ref = useRef<HTMLCanvasElement>(null)
  const renderer = useRef<ReturnType<typeof mountAurora> | null>(null)

  useEffect(() => {
    const canvas = ref.current
    if (!canvas || typeof WebGL2RenderingContext === 'undefined') return
    const gl = canvas.getContext('webgl2', { alpha: true, antialias: false, depth: false })
    if (!gl) return
    renderer.current = mountAurora(canvas, gl)
    return () => {
      renderer.current?.dispose()
      renderer.current = null
    }
  }, [])

  useEffect(() => {
    renderer.current?.update({ color1, color2, intensity, speed, lightMode, reducedMotion })
  }, [color1, color2, intensity, speed, lightMode, reducedMotion])

  return <canvas ref={ref} aria-hidden="true" {...stylex.props(styles.canvas, xstyle)} />
}
