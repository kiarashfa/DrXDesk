// The 404 page of the online demo: the same fonts, tokens and theme as the app, nothing else.
import '@fontsource-variable/inter';
import '@fontsource-variable/eb-garamond';
import './styles/tokens.css';
import './styles/base.css';
import './styles/not-found.css';
import { readTheme } from './lib/theme.js';

document.documentElement.dataset.theme = readTheme();
