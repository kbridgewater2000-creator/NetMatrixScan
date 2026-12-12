import { createRoot } from 'react-dom/client';
import '@fontsource/ibm-plex-sans/latin-400.css';
import '@fontsource/ibm-plex-sans/latin-500.css';
import '@fontsource/ibm-plex-sans/latin-600.css';
import '@fontsource/ibm-plex-mono/latin-400.css';
import '@fontsource/ibm-plex-sans-condensed/latin-500.css';
import '@fontsource/ibm-plex-sans-condensed/latin-600.css';
import './ui/styles.css';
import { createNative } from './native';
import { loadVendors } from './core/vendor';
import { App } from './ui/app';

void fetch('./oui.txt').then((r) => r.text()).then(loadVendors).catch(() => undefined)
  .finally(() => createRoot(document.getElementById('root')!).render(<App native={createNative()} />));
