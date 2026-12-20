import { useEffect, useRef, useState } from 'react';
import { iptvStreamUrl } from '../shared/media';

// An IPTV channel in the dashboard. The server passes the channel on as MP4
// (/stream/<id>?format=mp4) and a plain <video> plays it as it arrives.
//
// While this is on screen the server holds a tuner, and a connection to the
// IPTV provider, so leaving has to hang up properly.

const MAX_TRIES = 4;

export default function IptvPlayer({ videoId, controls = true, title = 'SurfArr', className = 'absolute inset-0 h-full w-full' }) {
  const ref = useRef(null);
  const tries = useRef(0);
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState('tuning'); // tuning | playing | failed
  const [muted, setMuted] = useState(false);
  // Still tuning after a while: say why, so it doesn't look stuck
  const [slow, setSlow] = useState(false);

  useEffect(() => {
    const v = ref.current;
    if (!v) return undefined;
    let timer = null;
    let gone = false;
    setState('tuning');
    setSlow(false);
    // A provider hands the stream over from wherever it is, and there is no
    // picture until its next keyframe. On some channels that is 10 seconds or more.
    const slowTimer = setTimeout(() => { if (!gone) setSlow(true); }, 8000);

    const onPlaying = () => setState('playing');
    // It has been on for a while: a later drop starts counting from scratch
    const onTime = () => { if (v.currentTime > 10) tries.current = 0; };
    // The stream ended or would not start. Tune in again a few times (the
    // server moves on to the channel's backup address, or converts it).
    const again = () => {
      if (gone) return;
      if (tries.current >= MAX_TRIES) {
        setState('failed');
        return;
      }
      tries.current += 1;
      setState('tuning');
      timer = setTimeout(() => setAttempt((n) => n + 1), 1500 * tries.current);
    };
    v.addEventListener('playing', onPlaying);
    v.addEventListener('timeupdate', onTime);
    v.addEventListener('error', again);
    v.addEventListener('ended', again);

    // A new address each time, so the browser opens a new connection
    v.src = `${iptvStreamUrl(videoId)}&try=${attempt}`;
    v.play().catch((err) => {
      // Browsers block autoplay with sound until the page has been clicked
      if (gone || err?.name !== 'NotAllowedError') return;
      v.muted = true;
      setMuted(true);
      v.play().catch(() => {});
    });

    return () => {
      gone = true;
      clearTimeout(timer);
      clearTimeout(slowTimer);
      v.removeEventListener('playing', onPlaying);
      v.removeEventListener('timeupdate', onTime);
      v.removeEventListener('error', again);
      v.removeEventListener('ended', again);
      // Hang up, or the tuner stays busy
      v.pause();
      v.removeAttribute('src');
      v.load();
    };
  }, [videoId, attempt]);

  function retry() {
    tries.current = 0;
    setAttempt((n) => n + 1);
  }

  function soundOn() {
    const v = ref.current;
    if (v) v.muted = false;
    setMuted(false);
  }

  return (
    <div className={`${className} bg-black`}>
      <video ref={ref} className="h-full w-full object-contain" title={title} controls={controls && state === 'playing'} playsInline autoPlay />

      {state === 'tuning' && (
        <div className="absolute inset-0 grid place-items-center bg-black/70" role="status">
          <div className="text-center">
            <div className="font-mono text-sm font-bold tracking-[0.3em] text-m3-primary animate-on-air">TUNING</div>
            <div className="mt-2 text-xs text-m3-muted">
              {slow ? 'Waiting for the channel to send a full picture. Some channels take 10 to 30 seconds to start.' : 'Connecting to the channel…'}
            </div>
          </div>
        </div>
      )}

      {state === 'failed' && (
        <div className="absolute inset-0 grid place-items-center bg-black/80 p-4">
          <div className="text-center">
            <div className="font-mono text-sm font-bold tracking-[0.3em] text-m3-primary">NO SIGNAL</div>
            <div className="mx-auto mt-2 max-w-xs text-xs text-m3-muted">
              This channel isn't answering. It may be off the air, your provider may only allow one stream at a time, or every tuner is busy.
            </div>
            <button type="button" className="btn-secondary mt-3 !px-4 !py-1.5" onClick={retry}>Try again</button>
          </div>
        </div>
      )}

      {state === 'playing' && muted && (
        <button type="button" onClick={soundOn}
          className="absolute left-3 top-3 rounded-full border border-white/20 bg-black/70 px-3 py-1 text-xs font-semibold text-white hover:bg-black/90">
          Sound on
        </button>
      )}
    </div>
  );
}
