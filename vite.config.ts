import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
// @ts-ignore plain JS dev tool
import { nativeBridge } from './tools/native-node.mjs';

// The built page may only load its own files. All network access goes through the native layer.
const csp = {
  name: 'csp', apply: 'build' as const,
  transformIndexHtml: (html: string) => html.replace('<meta charset="utf-8" />', `$&\n    <meta http-equiv="Content-Security-Policy" content="default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; object-src 'none'; base-uri 'none'; form-action 'none'" />`),
};

export default defineConfig({
  base: './',
  plugins: [react(), nativeBridge(), csp],
  server: { host: '127.0.0.1', port: 5183, strictPort: true },
  build: { target: 'chrome87', assetsInlineLimit: 0 },
});
