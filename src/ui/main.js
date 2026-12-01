import '@fontsource-variable/inter';
import '@fontsource-variable/eb-garamond';
import '@fontsource-variable/jetbrains-mono';
import './styles/tokens.css';
import './styles/base.css';
import { mount } from 'svelte';
import App from './App.svelte';
import { readTheme } from './lib/theme.js';

// Apply the remembered theme before the first paint of the app.
document.documentElement.dataset.theme = readTheme();

mount(App, { target: document.getElementById('app') });
