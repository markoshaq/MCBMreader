// dialog.js - modal text input: window.prompt is blocked in installed PWAs
import { $, modalInert, trapTab } from './util.js';

const askEl = $('ask'), askInput = $('askinput'), askHint = $('askhint'), askOk = $('askok');
let askResolve = null, prevFocus = null;
export function ask({ title, hint = '', value = '', type = 'text', ok = 'OK' }) {
  if (askResolve) { const pending = askResolve; askResolve = null; pending(null); }
  return new Promise(resolve => {
    askResolve = resolve;
    prevFocus = document.activeElement;
    $('asktitle').textContent = title;
    askHint.textContent = hint;
    askHint.style.display = hint ? '' : 'none';
    askInput.setAttribute('aria-label', title);
    askOk.textContent = ok;
    askInput.type = type;
    askInput.inputMode = type === 'tel' ? 'numeric' : '';
    askInput.value = value;
    askEl.classList.add('on');
    modalInert(true);
    askInput.select();
    askInput.focus();
  });
}
function askDone(value) {
  if (!askResolve) return;
  askEl.classList.remove('on');
  modalInert(false);
  const resolve = askResolve; askResolve = null;
  resolve(value);
  if (prevFocus && prevFocus.isConnected) prevFocus.focus();
  prevFocus = null;
}
$('askform').addEventListener('submit', event => { event.preventDefault(); askDone(askInput.value); });
$('askcancel').onclick = () => askDone(null);
askEl.addEventListener('click', event => { if (event.target === askEl) askDone(null); });
// reader shortcuts stay off while the dialog owns the keyboard
askEl.addEventListener('keydown', event => {
  event.stopPropagation();
  if (event.key === 'Escape') askDone(null);
});
trapTab(askEl);
