// dialog.js - modal text input: window.prompt is blocked in installed PWAs
import { $, modalInert, trapTab } from './util.js';

const askEl = $('ask'), askInput = $('askinput'), askHint = $('askhint'), askOk = $('askok');
let askResolve = null, askPrev = null;
export function ask({ title, hint = '', value = '', type = 'text', ok = 'OK' }) {
  if (askResolve) { const r = askResolve; askResolve = null; r(null); }
  return new Promise(res => {
    askResolve = res;
    askPrev = document.activeElement;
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
function askDone(v) {
  if (!askResolve) return;
  askEl.classList.remove('on');
  modalInert(false);
  const r = askResolve; askResolve = null;
  r(v);
  if (askPrev && askPrev.isConnected) askPrev.focus();
  askPrev = null;
}
$('askform').addEventListener('submit', e => { e.preventDefault(); askDone(askInput.value); });
$('askcancel').onclick = () => askDone(null);
askEl.addEventListener('click', e => { if (e.target === askEl) askDone(null); });
// reader shortcuts stay off while the dialog owns the keyboard
askEl.addEventListener('keydown', e => {
  e.stopPropagation();
  if (e.key === 'Escape') askDone(null);
});
trapTab(askEl);
