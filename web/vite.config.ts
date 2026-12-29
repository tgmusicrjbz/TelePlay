import { defineConfig, type ResolvedConfig } from 'vite'
import { compactClasses } from './scripts/compact-classes.mjs'
import react from '@vitejs/plugin-react'
import { readdir, readFile, writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import path from 'node:path'

async function filesUnder(directory: string): Promise<string[]> {
    const entries = await readdir(directory, { withFileTypes: true })
    const nested = await Promise.all(entries.map(async entry => {
        const target = path.join(directory, entry.name)
        return entry.isDirectory() ? filesUnder(target) : [target]
    }))
    return nested.flat()
}

function injectOfflineBuildAssets() {
    let outputDirectory: string
    return {
        name: 'komod-offline-build-assets',
        apply: 'build' as const,
        configResolved(config: ResolvedConfig) {
            outputDirectory = path.resolve(config.root, config.build.outDir)
        },
        async closeBundle() {
            const workerPath = path.join(outputDirectory, 'sw.js')
            const assetsDirectory = path.join(outputDirectory, 'assets')
            const manifestPath = path.join(outputDirectory, '.vite', 'manifest.json')
            const indexPath = path.join(outputDirectory, 'index.html')
            // closeBundle also runs after a failed Rollup build. In that case
            // dist/assets does not exist and this helper must not hide the real
            // compiler error with a secondary ENOENT.
            const builtFiles = await filesUnder(assetsDirectory).catch((error:NodeJS.ErrnoException) => {
                if (error.code === 'ENOENT') return null
                throw error
            })
            if (!builtFiles) return
            const assets = builtFiles
                .map(file => `/${path.relative(outputDirectory, file).replace(/\\/g, '/')}`)
                // Modern browsers supported by the PWA use WOFF2. Do not
                // precache duplicate WOFF fallbacks for every KaTeX font.
                .filter(file => /\.(?:js|css|woff2|png|jpe?g|webp|svg)$/i.test(file))
                .sort()
            type ManifestChunk = {
                file: string
                name?: string
                css?: string[]
                assets?: string[]
                imports?: string[]
                isEntry?: boolean
            }
            const manifest = JSON.parse(await readFile(manifestPath, 'utf8')) as Record<string, ManifestChunk>
            const core = new Set<string>()
            const visited = new Set<string>()
            const collectStaticImports = (key: string) => {
                if (visited.has(key)) return
                visited.add(key)
                const chunk = manifest[key]
                if (!chunk) return
                core.add(`/${chunk.file}`)
                chunk.css?.forEach(file => core.add(`/${file}`))
                chunk.assets?.forEach(file => core.add(`/${file}`))
                chunk.imports?.forEach(collectStaticImports)
            }
            // FileBrowser is the authenticated app shell even though React
            // loads it dynamically to keep login/public routes fast.
            Object.entries(manifest)
                .filter(([, chunk]) => chunk.isEntry || chunk.name === 'FileBrowser')
                .forEach(([key]) => collectStaticImports(key))
            const coreAssets = [...core].filter(file => assets.includes(file)).sort()
            const optionalAssets = assets.filter(file => !core.has(file))
            const library = Object.values(manifest).find(chunk => chunk.name === 'FileBrowser')
            const bootScript = await readFile(path.join(outputDirectory, 'boot.js'))
            const bootVersion = createHash('sha256').update(bootScript).digest('hex').slice(0, 12)
            const indexHtml = (await readFile(indexPath, 'utf8')).replace(
                'src="/boot.js"', `src="/boot.js?v=${bootVersion}"`,
            ).replace(
                '</head>', library ? `    <meta name="komod-library-module" content="/${library.file}" />\n  </head>` : '</head>',
            )
            const integrity = Object.fromEntries(await Promise.all(assets.map(async file =>
                [file, 'sha256-' + createHash('sha256').update(await readFile(path.join(outputDirectory,file))).digest('base64')])))
            const worker = (await readFile(workerPath, 'utf8'))
                .replace('/*__KOMOD_INTEGRITY__*/ {}', JSON.stringify(integrity))
            // Keep the emergency fallback independent of React and hashed styles.
            const fallbackPath = path.join(outputDirectory, 'offline.html')
            const tokens = await Promise.all(['themes', 'tokens'].map(name =>
                readFile(path.resolve(__dirname, 'src/notionyar', name + '.css'), 'utf8')))
            const fallback = (await readFile(fallbackPath, 'utf8')).replace('/*__NY_OFFLINE_TOKENS__*/', tokens.join('\n'))
            await writeFile(fallbackPath, fallback, 'utf8')
            const buildId = createHash('sha256')
                .update(indexHtml)
                .update(bootScript)
                .update(fallback)
                .update(await readFile(path.join(outputDirectory, 'offline.js')))
                .update(worker)
                .update(assets.join('\n'))
                .digest('hex')
                .slice(0, 12)
            const packageInfo = JSON.parse(await readFile(path.resolve(__dirname, 'package.json'), 'utf8')) as {version:string}
            await writeFile(indexPath, indexHtml.replace('</head>', `    <meta name="komod-build-id" content="${buildId}" />\n  </head>`), 'utf8')
            await writeFile(path.join(outputDirectory, 'build-info.json'), JSON.stringify({version:packageInfo.version, build_id:buildId}), 'utf8')
            await writeFile(
                workerPath,
                worker
                    .replace('__KOMOD_BUILD_ID__', buildId)
                    .replace('/*__KOMOD_CORE_BUILD_ASSETS__*/ []', JSON.stringify(coreAssets))
                    .replace('/*__KOMOD_OPTIONAL_BUILD_ASSETS__*/ []', JSON.stringify(optionalAssets)),
                'utf8',
            )
        },
    }
}

export default defineConfig({
    plugins: [react({
        // Give Rollup named ESM bindings for repeated JSX calls in production.
        jsxImportSource: process.env.NODE_ENV === 'production' ? '/src/lib/compact-jsx' : 'react',
    }), compactClasses(async () => (await filesUnder(path.resolve(__dirname,'src'))).filter(file=>/\.(?:tsx?|css)$/.test(file))), injectOfflineBuildAssets()],
    // Consolidate identical license notices (notably one per Lucide icon).
    // Keep native optional chaining instead of expanding every null check.
    // All of the module build targets support this syntax.
    esbuild: { legalComments: 'eof', supported: { 'optional-chain': true } },
    build: {
        manifest: true,
        rollupOptions: {
            output: {
                manualChunks: {
                    'react-vendor': ['react', 'react-dom', 'react-router-dom'],
                    'data-vendor': ['axios', '@tanstack/react-query', 'zustand'],
                    'interaction-vendor': ['@dnd-kit/core', '@dnd-kit/sortable', '@dnd-kit/utilities'],
                    'markdown-vendor': ['katex'],
                    'markdown-parser': ['react-markdown', 'remark-gfm', 'remark-breaks'],
                    'icons-vendor': ['lucide-react'],
                },
            },
        },
    },
    server: {
        // 3000 is commonly occupied by local VPN/proxy software on Windows.
        port: 5173,
        proxy: {
            '/api': {
                target: 'http://localhost:8000',
                changeOrigin: true,
            },
        },
    },
})
