import { useCallback, useEffect, useRef, useState } from 'react';
import { apiUrl, fetchApi } from '../api';
import { listInputs, openInput } from '../voicelab/recorder';
import '../style/voicelab.css';

const appName = '현태로이드';
const songGoal = 20;
const isWave = file => /\.wave?$/i.test(file.name);
const versioned = (endpoint, version, download) => apiUrl(`${endpoint}?v=${encodeURIComponent(version)}${download ? '&download=1' : ''}`);
const takeUrl = (number, version, download) => versioned(`/voicelab/recordings/${number}`, version, download);
const songUrl = (song, download) => versioned(`/voicelab/songs/${song.id}/audio`, song.updatedAt, download);
const megabytes = bytes => `${(bytes / 1024 / 1024).toFixed(1)}MB`;
const duration = seconds => `${Math.floor(seconds / 60)}:${String(Math.round(seconds % 60)).padStart(2, '0')}`;

function sendSong(method, endpoint, file, onProgress) {
  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest();
    const body = new FormData();
    body.append('file', file);
    request.open(method, apiUrl(endpoint));
    request.withCredentials = true;
    request.responseType = 'json';
    request.upload.onprogress = event => { if (event.lengthComputable) onProgress(event.loaded / event.total); };
    request.onload = () => {
      if (request.status >= 200 && request.status < 300) resolve(request.response);
      else reject(Object.assign(new Error(request.response?.message || (request.status === 413 ? '파일이 너무 큽니다.' : `업로드 실패 (${request.status})`)), { status: request.status }));
    };
    request.onerror = () => reject(new Error('네트워크 오류로 업로드하지 못했습니다.'));
    request.send(body);
  });
}

function Gate({ onEnter }) {
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function submit(event) {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      await fetchApi('/voicelab/session', { method: 'POST', body: JSON.stringify({ code }) });
      onEnter();
    } catch (failure) {
      setError(failure.message);
    } finally {
      setBusy(false);
    }
  }

  return <form className="voicelab-gate" onSubmit={submit}>
    <label>입장 코드<input type="password" value={code} onChange={event => setCode(event.target.value)} required autoComplete="off" autoFocus/></label>
    {error && <p role="alert">{error}</p>}
    <button type="submit" disabled={busy}>{busy ? '확인 중…' : '들어가기'}</button>
  </form>;
}

function InputSettings({ deviceId, setDeviceId, channel, setChannel, input, onOpen, opening }) {
  const [devices, setDevices] = useState([]);
  const refresh = useCallback(() => { listInputs().then(setDevices).catch(() => setDevices([])); }, []);
  useEffect(() => {
    refresh();
    navigator.mediaDevices?.addEventListener('devicechange', refresh);
    return () => navigator.mediaDevices?.removeEventListener('devicechange', refresh);
  }, [refresh, input]);

  return <fieldset className="voicelab-input">
    <legend>입력 장치</legend>
    <label>장치
      <select value={deviceId} onChange={event => setDeviceId(event.target.value)}>
        <option value="">시스템 기본 입력</option>
        {devices.filter(device => device.id && device.id !== 'default').map(device => <option key={device.id} value={device.id}>{device.label}</option>)}
      </select>
    </label>
    <label>채널
      <select value={channel} onChange={event => setChannel(Number(event.target.value))} disabled={!input}>
        {Array.from({ length: input?.channelCount || 1 }, (_, index) => <option key={index} value={index}>입력 {index + 1}</option>)}
      </select>
    </label>
    <button type="button" onClick={onOpen} disabled={opening}>{opening ? '여는 중…' : input ? '장치 다시 연결' : '마이크 연결'}</button>
    {input && <p className="voicelab-hint">{input.deviceLabel} · {input.sampleRate.toLocaleString()} Hz · {input.channelCount}채널 · 24bit WAV로 저장</p>}
  </fieldset>;
}

function RecordTab({ sentences, recordings, current, setCurrent, onSaved, input, meterRef, inputSettings, onSessionExpired }) {
  const [recording, setRecording] = useState(false);
  const [status, setStatus] = useState(null);
  const [lastTake, setLastTake] = useState(null);
  const startedAt = useRef(0);
  const [elapsed, setElapsed] = useState(0);
  const number = current + 1;
  const recordedAt = recordings[number];

  useEffect(() => {
    if (!recording) return;
    const timer = setInterval(() => setElapsed((performance.now() - startedAt.current) / 1000), 100);
    return () => clearInterval(timer);
  }, [recording]);

  const start = useCallback(() => {
    if (!input) return setStatus({ text: '먼저 마이크를 연결해 주세요.', error: true });
    input.start();
    startedAt.current = performance.now();
    setElapsed(0);
    setStatus(null);
    setRecording(true);
  }, [input]);

  const stop = useCallback(async () => {
    setRecording(false);
    const take = input?.stop();
    if (!take) return;
    if (take.seconds < 0.5) return setStatus({ text: '녹음이 너무 짧습니다. 다시 녹음해 주세요.', error: true });
    setStatus({ text: '저장하는 중…' });
    try {
      const { recordedAt: savedAt } = await fetchApi(`/voicelab/recordings/${number}`, { method: 'PUT', headers: { 'Content-Type': 'audio/wav' }, body: take.wav });
      onSaved(number, savedAt);
      setLastTake({ number, version: savedAt });
      const clipped = take.peak >= 0.999;
      const quiet = take.peak < 0.05;
      setStatus(clipped ? { text: `#${number} 저장됨 — 소리가 찢어졌습니다(클리핑). 게인을 낮추고 재녹음을 권장합니다.`, error: true }
        : quiet ? { text: `#${number} 저장됨 — 소리가 너무 작습니다. 게인을 높이고 재녹음을 권장합니다.`, error: true }
          : { text: `#${number} 저장됨 (${take.seconds.toFixed(1)}초)` });
      if (!clipped && !quiet && current < sentences.length - 1) setCurrent(current + 1);
    } catch (failure) {
      if (failure.status === 401) onSessionExpired();
      else setStatus({ text: `저장 실패: ${failure.message}`, error: true });
    }
  }, [input, number, current, sentences.length, setCurrent, onSaved, onSessionExpired]);

  useEffect(() => {
    function onKey(event) {
      if (event.target.closest?.('input, select, textarea')) return;
      if (event.code === 'Space') {
        event.preventDefault();
        if (event.type === 'keydown' && !event.repeat) (recording ? stop : start)();
      } else if (event.type === 'keydown' && !recording && event.key === 'ArrowLeft') setCurrent(Math.max(0, current - 1));
      else if (event.type === 'keydown' && !recording && event.key === 'ArrowRight') setCurrent(Math.min(sentences.length - 1, current + 1));
    }
    window.addEventListener('keydown', onKey);
    window.addEventListener('keyup', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('keyup', onKey);
    };
  }, [recording, start, stop, current, setCurrent, sentences.length]);

  return <section className="voicelab-record" aria-label="문장 녹음">
    {inputSettings}
    <div className="voicelab-meter" aria-hidden="true"><span ref={meterRef}/></div>

    <article className={`voicelab-card${recording ? ' is-recording' : ''}`}>
      <p className="voicelab-number">#{number} / {sentences.length} {recordedAt ? <span className="voicelab-done">녹음됨</span> : <span>미녹음</span>}</p>
      <p className="voicelab-sentence">{sentences[current].text}</p>
      <p className="voicelab-source">— {sentences[current].source}</p>
      <div className="voicelab-controls">
        <button type="button" onClick={() => setCurrent(current - 1)} disabled={recording || current === 0}>◀ 이전</button>
        <button type="button" className="voicelab-rec" onClick={recording ? stop : start} disabled={!input && !recording}>
          {recording ? `■ 정지 (${elapsed.toFixed(1)}초)` : recordedAt ? '● 재녹음' : '● 녹음'}
        </button>
        <button type="button" onClick={() => setCurrent(current + 1)} disabled={recording || current === sentences.length - 1}>다음 ▶</button>
      </div>
      <p className="voicelab-hint">Space 녹음/정지 · ←/→ 문장 이동 · 녹음 전후로 0.5초쯤 여유를 두세요.</p>
      {status && <p role={status.error ? 'alert' : 'status'} className={status.error ? 'voicelab-warn' : undefined}>{status.text}</p>}
      {recordedAt && <div className="voicelab-take">
        <span>이 문장의 마지막 녹음</span>
        <audio controls preload="metadata" src={takeUrl(number, recordedAt)}/>
      </div>}
    </article>

    {lastTake && lastTake.number !== number && <div className="voicelab-take voicelab-previous">
      <span>방금 녹음한 #{lastTake.number}</span>
      <audio controls preload="metadata" src={takeUrl(lastTake.number, lastTake.version)}/>
      <button type="button" disabled={recording} onClick={() => setCurrent(lastTake.number - 1)}>다시 녹음하러 가기</button>
    </div>}
  </section>;
}

function SongGuide() {
  return <details className="voicelab-guide" open>
    <summary>노래 녹음 안내</summary>
    <p>
      부르고 싶은 노래를 직접 녹음해서 WAV 파일로 올려 주세요. 목표는 <strong>{songGoal}곡</strong>이며,
      올린 노래는 현태로이드가 노래하는 법을 배우는 학습 데이터가 됩니다. 곡 선택은 자유지만 아래 내용을 지켜 주세요.
    </p>
    <ul>
      <li><strong>목소리만 녹음하세요.</strong> 반주는 헤드폰으로만 듣고, 스피커 소리가 마이크에 들어가지 않게 해 주세요.</li>
      <li><strong>효과 없이 원본 그대로.</strong> 리버브, 딜레이, 오토튠, 컴프레서, EQ를 걸지 않은 드라이 녹음이어야 합니다.</li>
      <li><strong>음정에 자신 있는 곡</strong>을 골라 주세요. 모델은 틀린 음정도 그대로 배웁니다.</li>
      <li><strong>음역을 고르게.</strong> 낮은 곡, 높은 곡, 빠른 곡, 느린 곡을 섞어 주세요.</li>
      <li><strong>한국어 곡 위주로.</strong> 외국어 곡은 몇 곡 정도만 괜찮습니다. 랩이나 샤우팅이 대부분인 곡은 피해 주세요.</li>
      <li>조용한 방에서, 클리핑(소리 찢어짐) 없이 녹음해 주세요. 가장 큰 소리가 -6 ~ -3dB 정도면 적당합니다.</li>
      <li>형식은 <strong>WAV</strong>(44.1kHz 또는 48kHz, 24bit 권장, 모노 권장)이고 한 파일에 500MB까지 올릴 수 있습니다.</li>
      <li>곡 제목은 파일 이름에서 자동으로 정해지며, 올린 뒤에 바꿀 수 있습니다. 잘못 올린 파일은 교체하거나 삭제할 수 있습니다.</li>
    </ul>
  </details>;
}

function SongRow({ song, onChanged, onRemoved, onSessionExpired, onError }) {
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState(song.title);
  const [busy, setBusy] = useState('');
  const replaceInput = useRef(null);

  async function run(label, action) {
    setBusy(label);
    onError('');
    try {
      await action();
    } catch (failure) {
      if (failure.status === 401) onSessionExpired();
      else onError(`「${song.title}」: ${failure.message}`);
    } finally {
      setBusy('');
    }
  }

  const rename = event => {
    event.preventDefault();
    run('rename', async () => {
      const result = await fetchApi(`/voicelab/songs/${song.id}`, { method: 'PATCH', body: JSON.stringify({ title }) });
      onChanged(result.song);
      setEditing(false);
    });
  };

  const replace = file => {
    if (!file) return;
    if (!isWave(file)) return onError(`${file.name}: WAV 파일만 올릴 수 있습니다.`);
    run('replace', async () => {
      const result = await sendSong('PUT', `/voicelab/songs/${song.id}`, file, progress => setBusy(`replace:${Math.round(progress * 100)}`));
      onChanged(result.song);
    });
  };

  const remove = () => {
    if (!window.confirm(`「${song.title}」을(를) 삭제할까요? 되돌릴 수 없습니다.`)) return;
    run('delete', async () => {
      await fetchApi(`/voicelab/songs/${song.id}`, { method: 'DELETE' });
      onRemoved(song.id);
    });
  };

  return <tr>
    <td>
      {editing ? <form className="voicelab-rename" onSubmit={rename}>
        <input value={title} onChange={event => setTitle(event.target.value)} maxLength={100} required autoFocus/>
        <button type="submit" disabled={Boolean(busy)}>저장</button>
        <button type="button" onClick={() => { setTitle(song.title); setEditing(false); }}>취소</button>
      </form> : <>
        <strong>{song.title}</strong>
        <span className="voicelab-hint voicelab-meta">{song.fileName} · {duration(song.seconds)} · {song.sampleRate.toLocaleString()}Hz · {song.bits}bit{song.float ? ' float' : ''} · {song.channels === 1 ? '모노' : `${song.channels}채널`} · {megabytes(song.size)}</span>
      </>}
    </td>
    <td><audio controls preload="none" src={songUrl(song)}/></td>
    <td className="voicelab-row-actions">
      <a href={songUrl(song, true)} download>받기</a>
      <button type="button" disabled={Boolean(busy)} onClick={() => setEditing(true)}>이름 변경</button>
      <button type="button" disabled={Boolean(busy)} onClick={() => replaceInput.current.click()}>
        {busy.startsWith('replace') ? `교체 중 ${busy.split(':')[1] || 0}%` : '파일 교체'}
      </button>
      <button type="button" disabled={Boolean(busy)} onClick={remove}>{busy === 'delete' ? '삭제 중…' : '삭제'}</button>
      <input ref={replaceInput} type="file" accept=".wav,.wave,audio/wav" hidden onChange={event => { replace(event.target.files[0]); event.target.value = ''; }}/>
    </td>
  </tr>;
}

function SongTab({ songs, setSongs, onSessionExpired }) {
  const [queue, setQueue] = useState([]);
  const [dragging, setDragging] = useState(false);
  const [error, setError] = useState('');
  const picker = useRef(null);
  const running = useRef(false);
  const pending = useRef([]);
  const uploading = queue.some(item => item.status === 'waiting' || item.status === 'uploading');

  useEffect(() => {
    if (!uploading) return;
    const warn = event => event.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [uploading]);

  const update = (key, fields) => setQueue(items => items.map(item => item.key === key ? { ...item, ...fields } : item));

  async function drain() {
    if (running.current) return;
    running.current = true;
    while (pending.current.length) {
      const { key, file } = pending.current.shift();
      update(key, { status: 'uploading' });
      try {
        const { song } = await sendSong('POST', '/voicelab/songs', file, progress => update(key, { progress }));
        setSongs(list => [...list, song]);
        update(key, { status: 'done', progress: 1 });
      } catch (failure) {
        if (failure.status === 401) {
          pending.current = [];
          running.current = false;
          return onSessionExpired();
        }
        update(key, { status: 'error', message: failure.message });
      }
    }
    running.current = false;
  }

  function add(files) {
    const items = [...files].map(file => ({
      key: `${Date.now()}-${Math.random()}`, name: file.name, size: file.size, file, progress: 0,
      status: isWave(file) ? 'waiting' : 'error', message: isWave(file) ? '' : 'WAV 파일이 아닙니다.',
    }));
    setQueue(list => [...list.filter(item => item.status !== 'done'), ...items]);
    pending.current.push(...items.filter(item => item.status === 'waiting'));
    drain();
  }

  return <section className="voicelab-songs" aria-label="노래">
    <SongGuide/>
    <div
      className={`voicelab-drop${dragging ? ' is-dragging' : ''}`}
      onDragOver={event => { event.preventDefault(); setDragging(true); }}
      onDragLeave={() => setDragging(false)}
      onDrop={event => { event.preventDefault(); setDragging(false); add(event.dataTransfer.files); }}
    >
      <p>WAV 파일을 여기에 끌어다 놓으세요. 여러 개를 한 번에 올릴 수 있습니다.</p>
      <button type="button" onClick={() => picker.current.click()}>파일 선택</button>
      <input ref={picker} type="file" accept=".wav,.wave,audio/wav" multiple hidden onChange={event => { add(event.target.files); event.target.value = ''; }}/>
    </div>

    {queue.length > 0 && <ul className="voicelab-queue" aria-label="업로드 목록">
      {queue.map(item => <li key={item.key} className={item.status === 'error' ? 'voicelab-warn' : undefined}>
        <span>{item.name} ({megabytes(item.size)})</span>
        {item.status === 'error' ? <span>{item.message}</span>
          : item.status === 'done' ? <span>완료</span>
            : <progress max={1} value={item.status === 'waiting' ? 0 : item.progress}/>}
      </li>)}
    </ul>}
    {error && <p role="alert" className="voicelab-warn">{error}</p>}

    <h2 className="voicelab-subhead">올린 노래 <span>{songs.length} / {songGoal}곡</span></h2>
    {songs.length ? <div className="voicelab-table">
      <table>
        <thead><tr><th scope="col">곡</th><th scope="col">듣기</th><th scope="col">관리</th></tr></thead>
        <tbody>{songs.map(song => <SongRow
          key={song.id} song={song} onError={setError} onSessionExpired={onSessionExpired}
          onChanged={changed => setSongs(list => list.map(item => item.id === changed.id ? changed : item))}
          onRemoved={id => setSongs(list => list.filter(item => item.id !== id))}
        />)}</tbody>
      </table>
    </div> : <p className="voicelab-hint">아직 올린 노래가 없습니다.</p>}
  </section>;
}

function DownloadTab({ sentences, recordings, songs, onGoTo }) {
  const recordedCount = Object.keys(recordings).length;
  return <section className="voicelab-download" aria-label="다운로드">
    <div className="voicelab-download-head">
      <p>
        ZIP 안에는 문장 녹음 <code>wavs/001.wav…</code>와 <code>metadata.csv</code>(번호|문장),
        노래 <code>songs/*.wav</code>와 <code>songs.csv</code>가 들어갑니다. 노래 파일은 노래 탭에서 하나씩 받을 수도 있습니다.
      </p>
      {recordedCount || songs.length ? <a className="voicelab-button" href={apiUrl('/voicelab/archive')} download>전체 ZIP 다운로드</a>
        : <span className="voicelab-button is-disabled">전체 ZIP 다운로드</span>}
    </div>
    <div className="voicelab-table">
      <table>
        <thead><tr><th scope="col">번호</th><th scope="col">문장</th><th scope="col">녹음</th><th scope="col"></th></tr></thead>
        <tbody>{sentences.map((sentence, index) => {
          const number = index + 1;
          const version = recordings[number];
          return <tr key={number}>
            <th scope="row">{number}</th>
            <td>{sentence.text}<span className="voicelab-hint voicelab-meta">{sentence.source}</span></td>
            <td>{version ? <audio controls preload="none" src={takeUrl(number, version)}/> : <span className="voicelab-hint">미녹음</span>}</td>
            <td className="voicelab-row-actions">
              {version && <a href={takeUrl(number, version, true)} download>WAV</a>}
              <button type="button" onClick={() => onGoTo(index)}>{version ? '재녹음' : '녹음'}</button>
            </td>
          </tr>;
        })}</tbody>
      </table>
    </div>
  </section>;
}

export default function VoiceLabPage() {
  const [state, setState] = useState('checking');
  const [data, setData] = useState(null);
  const [tab, setTab] = useState('record');
  const [current, setCurrent] = useState(0);
  const [deviceId, setDeviceId] = useState('');
  const [channel, setChannel] = useState(0);
  const [input, setInput] = useState(null);
  const [opening, setOpening] = useState(false);
  const [inputError, setInputError] = useState('');
  const meterRef = useRef(null);
  const inputRef = useRef(null);

  useEffect(() => { document.title = appName; }, []);

  const load = useCallback(() => {
    setState('checking');
    fetchApi('/voicelab/state', { cache: 'no-store' })
      .then(result => {
        setData(result);
        const next = result.sentences.findIndex((_, index) => !result.recordings[index + 1]);
        setCurrent(next === -1 ? 0 : next);
        setState('ready');
      })
      .catch(error => setState(error.status === 401 ? 'gate' : 'error'));
  }, []);
  useEffect(load, [load]);

  const closeInput = useCallback(async () => {
    const previous = inputRef.current;
    inputRef.current = null;
    setInput(null);
    await previous?.close().catch(() => {});
  }, []);
  useEffect(() => () => { inputRef.current?.close().catch(() => {}); }, []);

  const expired = useCallback(() => { closeInput(); setState('gate'); }, [closeInput]);

  // 여러 사람이 같은 진행 상황을 공유하므로 주기적으로 다른 사람의 녹음·업로드를 반영한다.
  useEffect(() => {
    if (state !== 'ready') return;
    const sync = () => {
      if (document.hidden) return;
      fetchApi('/voicelab/state', { cache: 'no-store' })
        .then(result => setData(previous => ({ ...previous, recordings: result.recordings, songs: result.songs })))
        .catch(error => { if (error.status === 401) expired(); });
    };
    const timer = setInterval(sync, 15000);
    document.addEventListener('visibilitychange', sync);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', sync);
    };
  }, [state, expired]);

  async function connect() {
    setOpening(true);
    setInputError('');
    await closeInput();
    try {
      const opened = await openInput({
        deviceId,
        onLevel: peak => {
          if (!meterRef.current) return;
          meterRef.current.style.width = `${Math.min(100, Math.sqrt(peak) * 100)}%`;
          meterRef.current.classList.toggle('is-hot', peak >= 0.9);
        },
      });
      const usable = Math.min(channel, opened.channelCount - 1);
      opened.setChannel(usable);
      setChannel(usable);
      inputRef.current = opened;
      setInput(opened);
    } catch (error) {
      setInputError(error.name === 'NotAllowedError' ? '마이크 권한이 거부되었습니다. 브라우저 주소창에서 권한을 허용해 주세요.' : `입력 장치를 열지 못했습니다: ${error.message}`);
    } finally {
      setOpening(false);
    }
  }

  function chooseChannel(index) {
    setChannel(index);
    input?.setChannel(index);
  }

  const saved = useCallback((number, recordedAt) => {
    setData(previous => ({ ...previous, recordings: { ...previous.recordings, [number]: recordedAt } }));
  }, []);
  const setSongs = useCallback(change => setData(previous => ({ ...previous, songs: change(previous.songs) })), []);

  async function leave() {
    await closeInput();
    await fetchApi('/voicelab/session', { method: 'DELETE' }).catch(() => {});
    setData(null);
    setState('gate');
  }

  const total = data?.sentences.length || 0;
  const done = data ? Object.keys(data.recordings).length : 0;
  const percent = total ? Math.round((done / total) * 1000) / 10 : 0;
  const songCount = data?.songs.length || 0;
  const tabs = [['record', '문장 녹음'], ['songs', '노래'], ['download', '다운로드']];

  return <main className="voicelab">
    <header>
      <h1>{appName}</h1>
      {state === 'ready' && <button type="button" onClick={leave}>나가기</button>}
    </header>
    {state === 'checking' && <p role="status">불러오는 중…</p>}
    {state === 'error' && <p role="alert">서버에 연결하지 못했습니다. <button type="button" onClick={load}>다시 시도</button></p>}
    {state === 'gate' && <Gate onEnter={load}/>}
    {state === 'ready' && <>
      <div className="voicelab-tabs" role="tablist">
        {tabs.map(([key, label]) => <button key={key} type="button" role="tab" aria-selected={tab === key} onClick={() => setTab(key)}>{label}</button>)}
      </div>
      {tab === 'record' && <RecordTab
        sentences={data.sentences} recordings={data.recordings} current={current} setCurrent={setCurrent}
        onSaved={saved} input={input} meterRef={meterRef} onSessionExpired={expired}
        inputSettings={<>
          <InputSettings deviceId={deviceId} setDeviceId={setDeviceId} channel={channel} setChannel={chooseChannel} input={input} onOpen={connect} opening={opening}/>
          {inputError && <p role="alert" className="voicelab-warn">{inputError}</p>}
        </>}
      />}
      <div hidden={tab !== 'songs'}><SongTab songs={data.songs} setSongs={setSongs} onSessionExpired={expired}/></div>
      {tab === 'download' && <DownloadTab sentences={data.sentences} recordings={data.recordings} songs={data.songs} onGoTo={index => { setCurrent(index); setTab('record'); }}/>}
      <footer className="voicelab-progress">
        <span>전체 진행률 — 문장 {done} / {total} ({percent}%) · 노래 {songCount} / {songGoal}곡</span>
        <div role="progressbar" aria-label="문장 녹음 진행률" aria-valuemin={0} aria-valuemax={total} aria-valuenow={done}><span style={{ width: `${percent}%` }}/></div>
      </footer>
    </>}
  </main>;
}
