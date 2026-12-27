const { contextBridge, ipcRenderer } = require('electron');
const allowed = new Set([
  'load',
  'sessionStates',
  'context',
  'heavyLog',
  'previewStatus',
  'registration',
  'config',
  'copy',
  'theme',
  'resources',
]);
const call = async (action, payload = {}) => {
  if (!allowed.has(action)) throw new Error('桌面端仅支持查看');
  const result = await ipcRenderer.invoke('office', action, payload);
  if (!result.ok) throw new Error(result.error);
  return result.value;
};
contextBridge.exposeInMainWorld('office', {
  call,
  subscribe(fn) {
    const f = (_, event) => fn(event);
    ipcRenderer.on('changed', f);
    return () => ipcRenderer.removeListener('changed', f);
  },
});
