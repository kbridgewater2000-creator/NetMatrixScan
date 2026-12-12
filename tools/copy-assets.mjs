// Copies the built web interface into the Android project.
import { cpSync, existsSync, rmSync } from 'node:fs';
const to = new URL('../android/app/src/main/assets/', import.meta.url), from = new URL('../dist/', import.meta.url);
if (!existsSync(from)) throw new Error('Run "npm run build" first');
rmSync(to, { recursive: true, force: true });
cpSync(from, to, { recursive: true });
console.log('Copied dist to android/app/src/main/assets');
