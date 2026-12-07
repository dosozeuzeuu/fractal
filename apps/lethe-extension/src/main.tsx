import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource-variable/cormorant-garamond';
import '@fontsource-variable/ibm-plex-sans';
import '@fontsource/ibm-plex-mono/400.css';
import '@fontsource/ibm-plex-mono/500.css';
import './styles.css';
import App from './App';
import { inPopup } from './session';

document.documentElement.classList.toggle('popup', inPopup());
createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>);
