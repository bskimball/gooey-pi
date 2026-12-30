// Adapted from React Bits SignalOrb (https://reactbits.dev).
import * as stylex from '@stylexjs/stylex'
import { useEffect, useRef } from 'react'
import { useInstantMotion } from '@/components/ContentMotion'
import { parseCssColorToRgb, useApexThemePalette } from './theme'

const rates = { idle: 0.065, listening: 0.44, thinking: 0.82, speaking: 0.94, muted: 0, error: 0 }

export interface SignalOrbProps {
  state?: keyof typeof rates
  level?: number
  size?: number
  reducedMotion?: boolean
  xstyle?: stylex.StyleXStyles
}

const styles = stylex.create({
  surface: {
    display: 'block',
    borderRadius: '50%',
    pointerEvents: 'none',
    backgroundImage: 'radial-gradient(closest-side, var(--interaction-accent) 13%, var(--apex) 78%, transparent 84%)',
  },
  listening: { boxShadow: 'inset 0 0 12px var(--interaction-accent)' },
  muted: { filter: 'grayscale(1)', opacity: 0.65 },
  error: { boxShadow: 'inset 0 0 18px var(--danger)' },
})

const FRAGMENT = `#version 300 es
precision highp float;
uniform float time;
uniform vec2 resolution;
uniform vec3 tint;
uniform vec3 light;
uniform vec4 motion;

out vec4 color;

float grain(vec2 p) {
  vec3 q = fract(p.xyx * vec3(0.1031, 0.103, 0.0973));
  q += dot(q, q.yzx + 33.33);
  return fract((q.x + q.y) * q.z);
}

float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(grain(i), grain(i + vec2(1, 0)), f.x),
             mix(grain(i + vec2(0, 1)), grain(i + 1.0), f.x), f.y) - 0.5;
}

float haze(vec2 p) {
  mat2 m = mat2(1.69, 1.27, -1.27, 1.69);
  return noise(p) + 0.48 * noise(m*p) + 0.24 * noise(m*m*p) + 0.12 * noise(m*m*m*p);
}

float speechRipple(float a, float t, float energy) {
  float roll = sin(2.0*a + t*3.1 + 0.6*sin(2.4*t));
  float swell = sin(3.0*a - t*3.9 + 1.2*sin(1.9*t));
  float ripple = sin(5.0*a + t*5.8 + roll) + 0.5*sin(7.0*a - t*4.4 + swell);
  return (0.51 + 0.49*energy) * (0.038*roll + 0.045*swell + 0.019*ripple);
}

void main() {
  vec2 uv = gl_FragCoord.xy / resolution.x * 2.0 - 1.0;
  float t = time;
  float energy = motion.x, listen = motion.y, wave = motion.z, speak = motion.w;
  float small = 1.0 - smoothstep(36.0, 124.0, resolution.y);
  float radius = 0.84 + 0.024*listen + 0.006*sin(t*2.0) + energy*0.076 - 0.018*speak;
  float ripple = speechRipple(atan(uv.y, uv.x + 0.00001), t, energy);
  ripple *= speak * smoothstep(0.0, 0.68, length(uv));
  float peak = max(0.0, radius + ripple - 0.92);
  radius += ripple - peak * peak / (peak + 0.07);

  vec2 p = uv / radius;
  float phase = (5.1 - small*0.4)*p.x - 3.2*t + 0.34*sin(p.x*2.4 + t*1.6);
  float crest = sin(phase);
  float swell = 0.5 + 0.5*sin(2.2*t);
  p /= vec2(1.0 + wave*0.032, 1.0 - wave*0.059);
  p.y -= wave * (0.03 + 0.019*swell) * crest;
  float d = length(p) - 1.0;
  float aa = max(1.0/resolution.x, 0.5*fwidth(d));
  float coverage = 1.0 - smoothstep(-aa, aa, d);
  if (coverage <= 0.0) { color = vec4(0.0); return; }

  vec3 mist = mix(light, vec3(1.0), 0.65);
  vec3 deep = tint * vec3(0.17, 0.14, 0.28);
  float z = sqrt(max(0.0, 1.0 - dot(p, p)));
  float arc = 1.0 - z;
  vec2 q = p;
  q *= 1.0 + 0.80*arc;
  float angle = (0.18 + 0.24*sin(0.82*t) + (0.56 + speak*0.32)*z) * (1.0 - 0.63*wave);
  q = mat2(cos(angle), sin(angle), -sin(angle), cos(angle)) * q;
  float band = (0.23 + 0.094*swell) * sin(phase + 2.1*arc);
  q.y -= 0.54*arc;
  q.y += mix(0.24*sin(q.x*3.6 - t*1.3), -0.46*band, wave) - energy*0.22 + ripple*0.85;

  vec2 drift = vec2(haze(q*1.45 - vec2(t*0.42, 0.7)), haze(q*1.15 + vec2(2.0, t*0.36)));
  vec2 flow = q + 0.62*drift;
  float vapor = haze(flow*1.7 - vec2(0.31*t, 0.0));
  float wisps = haze(flow*vec2(2.6, 6.4) + vapor*0.78 - t*0.16);
  float h = q.y - 0.54*wave*band + (0.44*drift.y + 0.36*vapor + (1.0-small)*0.092*wisps)*(1.0 - 0.30*wave);

  float shade = 0.26*vapor + 0.35*drift.x - 0.18*drift.y;
  float offset = p.x + 0.27 + shade;
  float beam = exp(-1.85*offset*offset);
  float cloud = h + 0.072*wisps*(1.0-small) + 0.10*drift.y;
  float height = p.y + 0.61*drift.y + 0.15*vapor;
  vec3 air = mix(tint, light, 0.49 + 0.41*beam);
  vec3 sky = mix(air, tint*0.54, smoothstep(0.06, 1.57, height)*(0.77 + 0.23*wave));
  float density = smoothstep(-0.15, 0.28 + 0.06*wave, cloud);
  float scatter = smoothstep(-0.41, 0.16, h)*(1.0 - smoothstep(0.12, 0.68, cloud));
  sky = mix(sky, mist, (0.22 + 0.69*beam - 0.08*wave + 0.09*small)*scatter);

  float wake = p.y + 0.25 - 0.23*sin(phase + 0.84 + 2.3*arc) + 0.26*vapor;
  float fold = mix(h + 0.34 + 0.37*drift.x - 0.14*flow.x, wake, 0.55*wave);
  float front = smoothstep(-0.32, 0.13, fold);
  vec3 base = mix(deep, tint*0.94, smoothstep(-0.95, 0.0, h - shade));
  base = mix(base, light, 0.52*front*smoothstep(-0.45, 0.21, h + shade + 0.16));
  vec3 col = mix(base, sky, density);
  col = mix(col, deep, 0.44*(1.0-front));
  float layer = 1.0 - smoothstep(0.0, 0.21, abs(fold + 0.07*vapor));
  col = mix(col, light, layer*(0.035 + 0.20*beam));

  vec3 keyDir = normalize(vec3(-0.50, 0.58, 0.64));
  float key = dot(vec3(p, z), keyDir);
  float fill = smoothstep(-0.12, 0.98, dot(p, vec2(0.76, -0.65)));
  float rim = arc*arc;
  float diffuse = smoothstep(-0.18, 0.88, key + 0.10*shade);
  col *= 0.23 + 0.85*diffuse;
  col = mix(col, mist, 0.18*smoothstep(0.62, 1.0, key + 0.11*shade));
  col += tint * fill * (0.17 + 0.65*arc);
  col = mix(col, light, rim*(0.2 + 0.46*fill + 0.52*smoothstep(-0.31, 0.65, key)));
  col += (grain(gl_FragCoord.xy) - 0.5) * 0.068 * (1.0-small);
  color = vec4(clamp(col, 0.0, 1.0) * coverage, coverage);
}`;

const VERTEX = `#version 300 es
void main(){
  vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

function createProgram(gl: WebGL2RenderingContext) {
  const program = gl.createProgram();
  if (!program) return null;
  const attach = (type: number, source: string) => {
    const shader = gl.createShader(type);
    if (!shader) return;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
    gl.deleteShader(shader);
  };
  attach(gl.VERTEX_SHADER, VERTEX);
  attach(gl.FRAGMENT_SHADER, FRAGMENT);
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    gl.deleteProgram(program);
    return null;
  }
  gl.useProgram(program);
  return program;
}


export function SignalOrb({ state = 'idle', level, size = 92, reducedMotion, xstyle }: SignalOrbProps) {
  const palette = useApexThemePalette()
  const instant = useInstantMotion()
  const still = instant || palette.reducedMotion || Boolean(reducedMotion) || rates[state] === 0
  const { apex, interactionAccent } = palette
  const canvas = useRef<HTMLCanvasElement>(null)
  const settings = useRef({ state, level, still, apex, interactionAccent, size })
  const update = useRef<() => void>(undefined)

  useEffect(() => {
    settings.current = { state, level, still, apex, interactionAccent, size }
    update.current?.()
  }, [state, level, still, apex, interactionAccent, size])

  useEffect(() => {
    const el = canvas.current
    if (!el || typeof HTMLCanvasElement === 'undefined' || typeof WebGL2RenderingContext === 'undefined'
      || navigator.userAgent.includes('jsdom') || typeof requestAnimationFrame !== 'function') return
    const gl = el.getContext('webgl2', { antialias: false, depth: false })
    if (!gl) return
    let visible = true
    let frame = 0, previous = 0, time = 0
    let program: WebGLProgram | null = null
    const uniforms: Record<string, WebGLUniformLocation | null> = {}
    let listening = Number(settings.current.state === 'listening')
    let thinking = Number(settings.current.state === 'thinking')
    let speaking = Number(settings.current.state === 'speaking')
    let energy = 0
    const stop = () => {
      if (frame) cancelAnimationFrame(frame)
      frame = previous = 0
    }
    const paint = (now: number) => {
      frame = 0
      if (!visible || !program) return
      const opts = settings.current
      const dt = previous ? Math.min(0.05, (now - previous) / 1000) : 0.016
      const k = opts.still ? 1 : 1 - Math.exp(-dt * 10)
      previous = now
      listening += (Number(opts.state === 'listening') - listening) * k
      thinking += (Number(opts.state === 'thinking') - thinking) * k
      speaking += (Number(opts.state === 'speaking') - speaking) * k
      const speech = 0.16 + 0.68 * Math.abs(Math.sin(8 * time) * Math.sin(5.4 * time + 0.72))
      const signal = opts.level ?? speaking * speech + listening * (0.24 + 0.15 * Math.sin(time * 5))
      energy += (Math.max(0, Math.min(1, signal)) - energy) * (opts.still ? 1 : 1 - Math.exp(-dt * 16))
      if (!opts.still) time += dt * rates[opts.state]
      gl.uniform1f(uniforms.time, time)
      gl.uniform4f(uniforms.motion, energy, listening, thinking, speaking)
      gl.drawArrays(gl.TRIANGLES, 0, 3)
      if (!opts.still) frame = requestAnimationFrame(paint)
    }
    const sync = () => {
      if (!program) return
      const opts = settings.current
      const diameter = el.clientWidth || opts.size
      const width = Math.max(1, Math.min(900, Math.round(diameter * Math.min(window.devicePixelRatio || 1, 2))))
      if (el.width !== width || el.height !== width) el.width = el.height = width
      gl.viewport(0, 0, width, width)
      gl.uniform2f(uniforms.resolution, width, diameter)
      gl.uniform3fv(uniforms.tint, parseCssColorToRgb(opts.apex))
      gl.uniform3fv(uniforms.light, parseCssColorToRgb(opts.interactionAccent))
      if (visible && !frame) frame = requestAnimationFrame(paint)
    }
    const init = () => {
      program = createProgram(gl)
      if (!program) return
      for (const name of ['time', 'resolution', 'tint', 'light', 'motion'])
        uniforms[name] = gl.getUniformLocation(program, name)
      sync()
    }
    const lost = (event: Event) => {
      event.preventDefault()
      stop()
      program = null
    }
    const resize = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(sync)
    const visibility = typeof IntersectionObserver === 'undefined' ? null : new IntersectionObserver(entries => {
      visible = entries[entries.length - 1].isIntersecting
      if (visible) sync()
      else stop()
    })
    init()
    update.current = sync
    resize?.observe(el)
    visibility?.observe(el)
    el.addEventListener('webglcontextlost', lost)
    el.addEventListener('webglcontextrestored', init)
    return () => {
      update.current = undefined
      stop()
      resize?.disconnect()
      visibility?.disconnect()
      el.removeEventListener('webglcontextlost', lost)
      el.removeEventListener('webglcontextrestored', init)
      gl.useProgram(null)
      if (program) gl.deleteProgram(program)
    }
  }, [])

  const props = stylex.props(styles.surface, state === 'listening' && styles.listening,
    state === 'muted' && styles.muted, state === 'error' && styles.error, xstyle)
  return (
    <canvas {...props} ref={canvas} aria-hidden="true" data-state={state} data-reduced-motion={still}
      style={{ width: size, height: size, ...props.style }} />
  )
}
