// boot.js - saved theme, accent, and welcome backdrop before first paint
try {
  const root = document.documentElement;
  const rootStyle = root.style;

  let theme = localStorage.getItem('mreader.theme');
  let savedConfig = {};
  try { savedConfig = JSON.parse(localStorage.getItem('mreader.cfg') || '{}'); } catch { }
  if (!savedConfig || typeof savedConfig !== 'object') savedConfig = {};
  if (theme !== 'light' && theme !== 'dark') theme = savedConfig.bg === 'white' ? 'light' : 'dark';
  root.dataset.theme = theme;
  const themeMeta = document.querySelector('meta[name=theme-color]');
  if (themeMeta) themeMeta.content = theme === 'light' ? '#ececec' : '#000000';

  let accent = null;
  try { accent = JSON.parse(localStorage.getItem('mreader.acc') || 'null'); } catch { }
  if (accent && /^#[0-9a-f]{6}$/i.test(accent.a || '')) {
    rootStyle.setProperty('--acc', accent.a);
    rootStyle.setProperty('--onacc', /^#[0-9a-f]{6}$/i.test(accent.o || '') ? accent.o : '#101014');
  }

  let homebg = null;
  try { homebg = JSON.parse(localStorage.getItem('mreader.homebg') || 'null'); } catch { }
  if (!homebg || typeof homebg !== 'object' || Array.isArray(homebg)) homebg = {};
  if (/^#[0-9a-f]{6}$/i.test(homebg.c || '')) rootStyle.setProperty('--welbgc', homebg.c);

  const dimLevel = +homebg.dim, satLevel = +homebg.sat;
  const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
  if (Number.isFinite(dimLevel)) rootStyle.setProperty('--welbri', String(clamp(dimLevel, 20, 100) / 100));
  if (Number.isFinite(satLevel)) rootStyle.setProperty('--welsat', String(clamp(satLevel, 0, 150) / 100));

  // welcome text follows backdrop luminance, not the chrome theme.
  // homebg.js syncWelbright repeats this math for runtime edits; keep them in sync
  const linearize = channel => {
    channel /= 255;
    return channel <= 0.04045 ? channel / 12.92 : Math.pow((channel + 0.055) / 1.055, 2.4);
  };
  const luminanceOf = (red, green, blue) =>
    0.2126 * linearize(red) + 0.7152 * linearize(green) + 0.0722 * linearize(blue);
  const brightness = Number.isFinite(dimLevel) ? clamp(dimLevel, 20, 100) / 100 : 1;

  let luminance = null;
  if (homebg.img) {
    const luma = homebg.il;
    if (Array.isArray(luma) && luma.length === 3 && luma.every(value => Number.isFinite(+value)))
      luminance = luminanceOf(+luma[0] * brightness, +luma[1] * brightness, +luma[2] * brightness);
  } else {
    const hex = /^#[0-9a-f]{6}$/i.test(homebg.c || '')
      ? homebg.c
      : (theme === 'light' ? '#ececec' : '#000000');
    const rgbValue = parseInt(hex.slice(1), 16);
    luminance = luminanceOf(((rgbValue >> 16) & 255) * brightness,
      ((rgbValue >> 8) & 255) * brightness, (rgbValue & 255) * brightness);
  }
  if (luminance != null && luminance > 0.17) root.classList.add('welbright');
} catch { }

// iOS Safari pinch on the chrome zooms the whole page; the reader owns pinch
for (const gestureName of ['gesturestart', 'gesturechange'])
  document.addEventListener(gestureName, event => event.preventDefault(), { passive: false });
