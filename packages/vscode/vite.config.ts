import { cp, readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import stylex from '@stylexjs/unplugin'
import react from '@vitejs/plugin-react'
import { defineConfig, type Plugin } from 'vite'

// The webview renders pi-desktop's own components and styles, so it tracks the Apex desktop look.
const piDesktop = resolve(process.env.PI_DESKTOP_DIR ?? resolve(__dirname, '../../apps/desktop'))
const webviewOutDir = resolve(__dirname, 'dist/webview')

/** VS Code webviews serve from `vscode-webview://<id>/...`, where root-relative `/fonts/...` URLs 404. */
function relativeWebviewAssetUrls(): Plugin {
  const rewrite = (css: string) => css.replace(/url\((['"]?)\/(fonts|assets)\//g, 'url($1./$2/')
  return {
    name: 'apex-relative-webview-asset-urls',
    enforce: 'post',
    generateBundle(_options, bundle) {
      for (const item of Object.values(bundle)) {
        if (item.type !== 'asset' || !item.fileName.endsWith('.css') || typeof item.source !== 'string') continue
        item.source = rewrite(item.source)
      }
    },
    async writeBundle() {
      const cssPath = resolve(webviewOutDir, 'main.css')
      const css = await readFile(cssPath, 'utf8')
      const rewritten = rewrite(css)
      if (rewritten !== css) await writeFile(cssPath, rewritten, 'utf8')
      await cp(resolve(piDesktop, 'public/fonts'), resolve(webviewOutDir, 'fonts'), { recursive: true })
    },
  }
}

export default defineConfig({
  base: './',
  root: resolve(__dirname, 'webview'),
  plugins: [
    stylex.vite({
      runtimeInjection: false,
      unstable_moduleResolution: { type: 'commonJS', rootDir: resolve(__dirname, '../..') },
      useCSSLayers: {
        before: ['reset', 'apex-base', 'astryx-base', 'astryx-theme', 'apex'],
        after: ['apex-responsive'],
        prefix: 'stylex',
      },
    }),
    react(),
    relativeWebviewAssetUrls(),
  ],
  publicDir: false,
  resolve: {
    alias: { '@': resolve(piDesktop, 'src') },
    // pi-desktop's dependencies resolve from its node_modules; React must stay a single copy.
    dedupe: ['react', 'react-dom'],
  },
  build: {
    outDir: webviewOutDir,
    emptyOutDir: true,
    target: 'es2022',
    cssCodeSplit: false,
    rollupOptions: {
      input: resolve(__dirname, 'webview/main.tsx'),
      output: {
        entryFileNames: 'main.js',
        assetFileNames: (asset) => asset.names?.some((name) => name.endsWith('.css')) ? 'main.css' : 'assets/[name]-[hash][extname]',
        inlineDynamicImports: true,
      },
    },
  },
})
