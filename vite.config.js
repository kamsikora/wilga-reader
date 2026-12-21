import { defineConfig } from 'vite';
import { licenseFiles, readLicense } from './scripts/license-files.mjs';
import { resolve } from 'node:path';

export default defineConfig({
  base: './',
  publicDir: 'public',
  plugins: [
    {
      name: 'wilga-notice',
      apply: 'build',
      generateBundle() {
        for (const fileName of licenseFiles) {
          this.emitFile({
            type: 'asset',
            fileName,
            source: readLicense(fileName),
          });
        }
      },
    },
  ],
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    rollupOptions: {
      input: { sidepanel: resolve(process.cwd(), 'sidepanel.html') },
      output: {
        entryFileNames: 'assets/[name].js',
        chunkFileNames: 'assets/[name]-[hash].js',
        assetFileNames: 'assets/[name]-[hash][extname]',
      },
    },
  },
});
