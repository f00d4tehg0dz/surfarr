// The CRT look (the old TV set, scanlines, the static between channels) is
// on unless this browser switched it off.
export const CRT_KEY = 'surfarr.crt';

export function readCrt(storage = typeof localStorage !== 'undefined' ? localStorage : null) {
  try {
    return storage ? storage.getItem(CRT_KEY) !== 'off' : true;
  } catch {
    return true; // storage blocked: the default
  }
}
