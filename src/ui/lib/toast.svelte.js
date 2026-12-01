// A short message at the bottom of the screen.

export const toast = $state({ text: '', shown: false });
let timer;

export function say(text, ms = 2200) {
  toast.text = text;
  toast.shown = true;
  clearTimeout(timer);
  timer = setTimeout(() => (toast.shown = false), ms);
}

export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    say('Copied');
  } catch {
    say('Copy was blocked; select the text instead');
  }
}
