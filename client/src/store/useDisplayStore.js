import { create } from 'zustand';
import { readCrt, CRT_KEY } from './crtSetting';

// How the screens look, remembered in this browser: the CRT effect (the old
// TV set, scanlines, the static between channels) can be switched off.

function apply(on) {
  // Scanlines elsewhere in the dashboard (index.css) follow this class
  if (typeof document !== 'undefined') document.documentElement.classList.toggle('no-crt', !on);
}

const initial = readCrt();
apply(initial);

const useDisplayStore = create((set, get) => ({
  crt: initial,
  setCrt: (on) => {
    try {
      localStorage.setItem(CRT_KEY, on ? 'on' : 'off');
    } catch {
      // not remembered, but still switched for now
    }
    apply(on);
    set({ crt: on });
  },
  toggleCrt: () => get().setCrt(!get().crt),
}));

export default useDisplayStore;
