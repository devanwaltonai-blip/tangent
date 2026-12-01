// The only bridge between the sandboxed page and the main process.
// The page gets a short list of named operations — no Node, no file paths it
// didn't get from a dialog, no generic "run this" channel.

const { contextBridge, ipcRenderer } = require('electron');

const call = (channel) => (...args) => ipcRenderer.invoke(channel, ...args);

contextBridge.exposeInMainWorld('host', {
  boot: call('boot'),
  saveProfile: call('profile:save'),
  recents: call('recents'),

  pickAssignment: call('assignment:pick'),
  importAssignment: call('assignment:import'),
  loadAssignment: call('assignment:load'),
  putAssignment: call('assignment:put'),
  removeAssignment: call('assignment:remove'),
  loadProgress: call('progress:load'),
  saveProgress: call('progress:save'),

  signSubmission: call('submission:sign'),
  exportSubmission: call('submission:export'),
  reveal: call('reveal'),

  pickSource: call('source:pick'),
  saveSource: call('source:save'),
  publish: call('publish'),
  /** Called when an assignment file is opened from outside while the app is running. */
  onAssignmentOpened: (listener) => {
    ipcRenderer.on('assignment:opened', (_event, result) => listener(result));
  },

  loadGradebook: call('gradebook:load'),
  saveGradebook: call('gradebook:save'),
  pickRoster: call('roster:pick'),
  pickSubmissions: call('submissions:pick'),
  readSubmissions: call('submissions:read'),
  saveCsv: call('csv:save'),
});
