import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { readdirSync } from 'node:fs'
import { explorerSharePages, sitePreview } from './src/sharePages.js'

const siteOrigin = 'https://noryangjinlab.org'

function escapeHtml(value) {
  const entities = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }
  return value.replace(/[&<>"]/g, character => entities[character])
}

function previewHtml(html, page) {
  const title = escapeHtml(page.title)
  const description = escapeHtml(page.description)
  const image = escapeHtml(new URL(page.image, siteOrigin).href)
  const url = escapeHtml(new URL(page.path, siteOrigin).href)
  return html.replace(/<title>[^<]*<\/title>/, () => [
    `<title>${title}</title>`,
    `<meta name="description" content="${description}">`,
    '<meta property="og:type" content="website">',
    `<meta property="og:site_name" content="${escapeHtml(sitePreview.title)}">`,
    `<meta property="og:title" content="${title}">`,
    `<meta property="og:description" content="${description}">`,
    `<meta property="og:image" content="${image}">`,
    `<meta property="og:url" content="${url}">`,
    '<meta name="twitter:card" content="summary">',
  ].join('\n    '))
}

const sharePreview = {
  name: 'share-preview',
  apply: 'build',
  generateBundle: {
    order: 'post',
    handler(_, bundle) {
      const index = bundle['index.html']
      const source = index.source
      index.source = previewHtml(source, sitePreview)
      for (const page of explorerSharePages) {
        this.emitFile({
          type: 'asset',
          fileName: `${page.path.slice(1)}index.html`,
          source: previewHtml(source, page),
        })
      }
    },
  },
}

const documentIcons = {
  name: 'document-icons',
  resolveId(id) { if (id === 'virtual:document-icons') return '\0document-icons' },
  load(id) {
    if (id !== '\0document-icons') return
    const directory = new URL('./public/images/icon/', import.meta.url)
    const icons = readdirSync(directory).filter(name => /\.(png|webp|gif|jpe?g|svg|ico|bmp)$/i.test(name)).sort()
      .map(name => ({ name, url: `/images/icon/${encodeURIComponent(name)}` }))
    return `export default ${JSON.stringify(icons)}`
  },
}

export default defineConfig({
  plugins: [react(), documentIcons, sharePreview],
  base: '/',
  server: {
    proxy: { '/api': { target: 'http://127.0.0.1:3000', changeOrigin: true } },
  },
})
