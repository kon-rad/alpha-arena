/** Per-call speaker; shares an analyser with the animated portrait and releases device resources on hang-up. */
export function createCallSpeaker(win = window) {
  let audioContext,
    source,
    analyser,
    levels,
    utterance,
    audio,
    url,
    cycle = 0;
  const now = () => win.performance.now();
  let browserSpeaking = false,
    pulseAt = 0;

  function unlock() {
    try {
      const Context = win.AudioContext || win.webkitAudioContext;
      if (!audioContext && Context) audioContext = new Context();
      if (audioContext?.state === 'suspended')
        audioContext.resume().catch(() => {});
    } catch {}
  }
  function stop() {
    ++cycle;
    if (utterance) {
      utterance.onboundary =
        utterance.onstart =
        utterance.onend =
        utterance.onerror =
          null;
      win.speechSynthesis?.cancel();
      utterance = null;
    }
    if (source) {
      source.onended = null;
      try {
        source.stop();
      } catch {}
      source.disconnect();
      source = null;
    }
    analyser?.disconnect();
    analyser = null;
    if (audio) {
      audio.pause();
      audio.removeAttribute('src');
      audio.load();
      audio = null;
    }
    if (url) {
      win.URL.revokeObjectURL(url);
      url = null;
    }
    browserSpeaking = false;
  }
  function speakText(text) {
    stop();
    if (!win.speechSynthesis || !win.SpeechSynthesisUtterance) return false;
    utterance = new win.SpeechSynthesisUtterance(text);
    utterance.onstart = () => {
      browserSpeaking = true;
      pulseAt = now();
    };
    utterance.onboundary = () => {
      pulseAt = now();
    };
    utterance.onend = utterance.onerror = () => {
      browserSpeaking = false;
      utterance = null;
    };
    win.speechSynthesis.speak(utterance);
    return true;
  }
  async function speakAudio(blob) {
    stop();
    const current = cycle;
    if (audioContext?.state === 'running') {
      const decoded = await audioContext.decodeAudioData(
        await blob.arrayBuffer(),
      );
      if (current !== cycle) return;
      analyser = audioContext.createAnalyser();
      analyser.fftSize = 256;
      levels = new Uint8Array(analyser.fftSize);
      source = audioContext.createBufferSource();
      source.buffer = decoded;
      source.connect(analyser);
      analyser.connect(audioContext.destination);
      source.onended = () => {
        if (current === cycle) stop();
      };
      source.start();
      return;
    }
    url = win.URL.createObjectURL(blob);
    audio = new win.Audio(url);
    audio.onended = () => {
      if (current === cycle) stop();
    };
    await audio.play();
  }
  function mouth() {
    if (analyser) {
      analyser.getByteTimeDomainData(levels);
      let energy = 0;
      for (const sample of levels) energy += ((sample - 128) / 128) ** 2;
      return Math.min(1, Math.sqrt(energy / levels.length) * 5);
    }
    if (browserSpeaking || (audio && !audio.paused))
      return 0.2 + 0.65 * Math.abs(Math.sin((now() - pulseAt) * 0.022));
    return 0;
  }
  function dispose() {
    stop();
    audioContext?.close().catch(() => {});
    audioContext = null;
  }
  return { unlock, stop, speakText, speakAudio, mouth, dispose };
}
