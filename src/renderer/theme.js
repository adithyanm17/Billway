'use strict';
// The look of the app, remembered on this computer. Loaded first so the screen never flashes the wrong one.
// Printouts and PDFs always stay black on white.
const THEMES = [['light', 'Light'], ['dark', 'Dark'], ['glass', 'Glass (glassmorphism)'], ['skeuo', 'Modern (skeuomorphism)'],
  ['redblack', 'Red, black and white']];

function applyTheme(name) {
  const theme = THEMES.some(([key]) => key === name) ? name : 'light';
  document.documentElement.dataset.theme = theme;
  localStorage.setItem('theme', theme);
}
applyTheme(localStorage.getItem('theme'));
