// 오디오 인터페이스 입력을 가공 없이(에코 제거·노이즈 억제·자동 게인 끔) 받아 24bit PCM WAV로 만든다.
const captureProcessor = `
registerProcessor('voicelab-capture', class extends AudioWorkletProcessor {
  process(inputs) {
    const channels = inputs[0];
    if (channels.length) this.port.postMessage(channels.map(channel => channel.slice(0)));
    return true;
  }
});`;

export async function listInputs() {
  const devices = await navigator.mediaDevices.enumerateDevices();
  return devices.filter(device => device.kind === 'audioinput')
    .map((device, index) => ({ id: device.deviceId, label: device.label || `입력 장치 ${index + 1}` }));
}

export async function openInput({ deviceId, onLevel }) {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: {
      deviceId: deviceId ? { exact: deviceId } : undefined,
      channelCount: { ideal: 8 },
      sampleRate: { ideal: 48000 },
      echoCancellation: false,
      noiseSuppression: false,
      autoGainControl: false,
    },
  });
  const [track] = stream.getAudioTracks();
  const settings = track.getSettings();
  let context;
  try {
    context = new AudioContext({ sampleRate: settings.sampleRate, latencyHint: 'interactive' });
  } catch {
    context = new AudioContext({ latencyHint: 'interactive' });
  }
  const moduleUrl = URL.createObjectURL(new Blob([captureProcessor], { type: 'text/javascript' }));
  try {
    await context.audioWorklet.addModule(moduleUrl);
  } finally {
    URL.revokeObjectURL(moduleUrl);
  }

  const channelCount = Math.max(1, settings.channelCount || 1);
  const source = context.createMediaStreamSource(stream);
  const capture = new AudioWorkletNode(context, 'voicelab-capture', {
    channelCount, channelCountMode: 'explicit', channelInterpretation: 'discrete',
  });
  source.connect(capture);
  capture.connect(context.destination);

  let channel = 0;
  let take = null;
  capture.port.onmessage = ({ data }) => {
    const samples = data[Math.min(channel, data.length - 1)];
    let peak = 0;
    for (const sample of samples) peak = Math.max(peak, Math.abs(sample));
    onLevel?.(peak);
    if (take) {
      take.chunks.push(samples);
      take.peak = Math.max(take.peak, peak);
    }
  };
  await context.resume();

  return {
    deviceLabel: track.label,
    sampleRate: context.sampleRate,
    channelCount,
    setChannel(index) { channel = index; },
    start() { take = { chunks: [], peak: 0 }; },
    stop() {
      const finished = take;
      take = null;
      if (!finished) return null;
      const length = finished.chunks.reduce((sum, chunk) => sum + chunk.length, 0);
      return { wav: encodeWav(finished.chunks, length, context.sampleRate), seconds: length / context.sampleRate, peak: finished.peak };
    },
    async close() {
      take = null;
      capture.port.onmessage = null;
      stream.getTracks().forEach(item => item.stop());
      await context.close();
    },
  };
}

function encodeWav(chunks, length, sampleRate) {
  const bytesPerSample = 3;
  const view = new DataView(new ArrayBuffer(44 + length * bytesPerSample));
  const text = (offset, value) => [...value].forEach((character, index) => view.setUint8(offset + index, character.charCodeAt(0)));
  text(0, 'RIFF');
  view.setUint32(4, 36 + length * bytesPerSample, true);
  text(8, 'WAVEfmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * bytesPerSample, true);
  view.setUint16(32, bytesPerSample, true);
  view.setUint16(34, 24, true);
  text(36, 'data');
  view.setUint32(40, length * bytesPerSample, true);
  let offset = 44;
  for (const chunk of chunks) {
    for (const sample of chunk) {
      const value = Math.round(Math.max(-1, Math.min(1, sample)) * 0x7fffff);
      view.setUint8(offset, value & 0xff);
      view.setUint8(offset + 1, (value >> 8) & 0xff);
      view.setUint8(offset + 2, (value >> 16) & 0xff);
      offset += bytesPerSample;
    }
  }
  return new Blob([view], { type: 'audio/wav' });
}
