import { contextBridge, ipcRenderer, webUtils } from 'electron';

type Listener<T> = (value: T) => void;

function on<T>(channel: string, listener: Listener<T>): () => void {
  const handler = (_e: unknown, value: T) => listener(value);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.off(channel, handler);
}

contextBridge.exposeInMainWorld('osp', {
  invoke: (action: string, arg?: unknown) => ipcRenderer.invoke('osp:shell', action, arg),
  onState: (l: Listener<unknown>) => on('osp:shell-state', l),
  onLog: (l: Listener<string>) => on('osp:log', l),
  onLogReset: (l: Listener<void>) => on('osp:log-reset', l),
  onRecentChanged: (l: Listener<void>) => on('osp:recent-changed', l),
  onUpdateChanged: (l: Listener<void>) => on('osp:update-changed', l),
  pathForFile: (file: File) => webUtils.getPathForFile(file),
});
