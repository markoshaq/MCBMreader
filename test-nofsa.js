try {
  for (const k of ['showOpenFilePicker', 'showSaveFilePicker', 'showDirectoryPicker']) {
    delete window[k];
    delete Window.prototype[k];
  }
} catch { }
