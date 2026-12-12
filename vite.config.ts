import { defineConfig } from 'vitest/config';
import { svelte } from '@sveltejs/vite-plugin-svelte';

// GitHub Pages では https://<user>.github.io/tja-editor/ で配信されるため、
// 相対パス('./')で出力して、どこに置いても動くようにする。
export default defineConfig({
  base: './',
  plugins: [svelte()],
  server: { host: true },
  build: { target: 'es2022', sourcemap: true },
  test: {
    include: ['tests/**/*.test.ts'],
    environment: 'node',
  },
});
