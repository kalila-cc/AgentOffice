const { contextBridge, ipcRenderer } = require('electron');
const call = async (action, payload = {}) => {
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
