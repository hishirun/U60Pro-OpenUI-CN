import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

const assetTag = process.env.DASHBOARD_ASSET_TAG?.trim()

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  base: './',
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('node_modules')) return 'vendor'
        },
        ...(assetTag
          ? {
              entryFileNames: `assets/[name]-${assetTag}.js`,
              chunkFileNames: `assets/[name]-${assetTag}.js`,
              assetFileNames: (info) =>
                info.names?.some((n) => n.endsWith('.css'))
                  ? `assets/[name]-${assetTag}.css`
                  : 'assets/[name]-[hash][extname]',
            }
          : {}),
      },
    },
  },
})
