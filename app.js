/* Photon Flicker Link - MIT (c) 2026 ipusiron. */
(function () {
  'use strict';
  const C = window.PhotonSpatial, M = window.PhotonMessages;
  const $ = id => document.getElementById(id);
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const stored = key => { try { return localStorage.getItem('photon-flicker-link.' + key); } catch (_) { return null; } };
  const save = (key, value) => { try { localStorage.setItem('photon-flicker-link.' + key, value); } catch (_) { /* Optional. */ } };
  const requestedLanguage = new URLSearchParams(location.search).get('lang');
  let language = [requestedLanguage, stored('language')].find(v => v === 'ja' || v === 'en') ||
    (navigator.language.startsWith('ja') ? 'ja' : 'en');
  /* theme-init.js has already set data-theme in <head> from the saved choice or the OS setting; start-up reads it back. */
  let theme = document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light';
  let busy = false, generation = 0, decoder = null, result = null, sync = null, environment = null;
  let currentRole = 'send', expected = '', status = 'idle', error = '', live = '';
  let trace = [], marks = [], txFrame = null, lastDraw = -Infinity, selectedRegion = PhotonCamera.region({ x: 0, y: 0, w: 1, h: 1 });
  let lessonLanguage = null, dragStart = null, dragRegion = null;
  let testingCamera = false, cameras = [], selectedCameraId = '', cameraCheck = null;
  let countdownValue = null, quality = null, blockProgress = null;
  let receiveProgress = null, retries = 0, retryReason = '';
  let capture = null, receiveTimer = null;
  let cameraListState = 'cameraListHint', cameraCheckState = 'cameraUnchecked', listGeneration = 0;
  const sampleCanvas = $('sample'), preview = $('preview'), graph = $('graph');
  const camera = PhotonCamera.create($('source'), sampleCanvas);
  const screen = PhotonScreen.create($('tx'), window, { spatial: true });
  const t = (key, values = {}) => (M[language][key] || M[language].failed).replace(/\{(\w+)\}/g, (_, name) => values[name] ?? '');
  const settings = () => C.config({ mode: 'mono', rate: Number($('rate').value), contrast: $('contrast').value });
  function setBusy(value) {
    busy = value;
    resetLivePacing();
    ['role', 'rate', 'contrast', 'text-input', 'video-input', 'expected', 'start'].forEach(id => { $(id).disabled = value; });
    $('stop').disabled = !value;
    $('start').disabled = value && !testingCamera;
    $('camera-test').disabled = value;
    $('camera-test-stop').disabled = !testingCamera;
  }
  // Live regions: assigning identical text still replaces the text node and can be announced again.
  function setLiveText(target, text) {
    if (target.textContent === text) return false;
    target.textContent = text;
    return true;
  }
  // While busy, status regions change at most every 1.5 s and the latest text is flushed afterwards.
  // The first text of a busy session (start) is written at once. Outside busy (stop, completion, error)
  // the final text is also written at once and pending intermediate text is dropped.
  const LIVE_GAP_MS = 1500, pacedLive = new Map();
  function resetLivePacing() {
    pacedLive.forEach(entry => { clearTimeout(entry.timer); entry.timer = null; entry.at = -Infinity; });
  }
  function announce(target, text, immediate) {
    let entry = pacedLive.get(target);
    if (!entry) pacedLive.set(target, entry = { at: -Infinity, timer: null, text });
    entry.text = text;
    clearTimeout(entry.timer); entry.timer = null;
    const wait = immediate ? 0 : entry.at + LIVE_GAP_MS - performance.now();
    if (wait <= 0 || target.textContent === text) {
      const written = setLiveText(target, text);
      if (written) entry.at = performance.now();
      return written;
    }
    entry.timer = setTimeout(() => {
      entry.timer = null;
      if (setLiveText(target, entry.text)) entry.at = performance.now();
    }, wait);
    return false;
  }
  // One span per character, so equal textContent means an identical painted result.
  function paintText(target, value) {
    if (target.textContent === value) return false;
    // Replace all characters in one mutation so a partial string is never exposed.
    target.replaceChildren(...Array.from(value, character => {
      const span = document.createElement('span');
      span.textContent = character;
      if (character === '?') span.className = 'uncertain';
      return span;
    }));
    return true;
  }
  function inputInfo() {
    try {
      const bytes = C.bytesOf($('text-input').value);
      $('byte-count').textContent = t('byteCount', { count: bytes.length });
      $('duration').textContent = t('seconds', { seconds: C.duration(bytes.length, settings()).toFixed(1) });
    } catch (e) { $('byte-count').textContent = t(e.message); $('duration').textContent = ''; }
  }
  function render() {
    document.documentElement.lang = language;
    document.documentElement.dataset.theme = theme;
    document.querySelectorAll('[data-i18n]').forEach(el => { el.textContent = t(el.dataset.i18n); });
    document.querySelectorAll('[data-label]').forEach(el => {
      el.setAttribute('aria-label', t(el.dataset.label));
      if (el.id === 'tx') el.removeAttribute('title');
      else el.title = t(el.dataset.label);
    });
    $('language').firstElementChild.textContent = language === 'ja' ? 'A' : '文';
    $('role-note').textContent = t($('role').value + 'Note');
    $('send-fields').hidden = $('role').value !== 'send';
    $('file-fields').hidden = $('role').value !== 'offline';
    $('transmitter').hidden = $('role').value !== 'send';
    $('receiver').hidden = $('role').value === 'send';
    $('camera-fields').hidden = $('role').value !== 'receive';
    if ($('role').value === 'receive') $('start').textContent = t('receiveStart');
    const settled = !busy;
    announce($('camera-list-note'), t(cameraListState, { count: cameras.length }), settled);
    announce($('camera-check'), t(cameraCheckState), settled);
    $('camera-details').textContent = cameraCheck ? t('cameraDetails', { name: cameraCheck.label || t('cameraDefault'),
      width: cameraCheck.width, height: cameraCheck.height, fps: cameraCheck.fps.toFixed(1) }) : '';
    announce($('status'), t(status), settled);
    setLiveText($('error'), error ? t(error) : '');
    $('graph-legend').textContent = t('monoLegend');
    setLiveText($('tx-countdown'), countdownValue === null ? '' : countdownValue ? ['①', '②', '③'][countdownValue - 1] : t('start'));
    $('preview-note').textContent = t(camera.active ? testingCamera ? 'testPreviewNote' : 'activePreviewNote' :
      $('role').value === 'offline' ? 'offlinePreviewNote' : 'receivePreviewNote');
    announce($('receive-status'), t(status), settled);
    renderReceiveState();
    $('receive-progress').textContent = receiveProgress ? t('receiveProgress', {
      count: receiveProgress.index + 1, total: receiveProgress.total ?? '?', retries }) :
      retries ? t('retryProgress', { retries, reason: t(retryReason) }) : '';
    setLiveText($('block-progress'), blockProgress ? t('blockProgress', blockProgress) : '');
    if (quality) {
      $('signal-health').textContent = t('signalHealth', { quality: (quality.quality * 100).toFixed(0),
        data: quality.data.toFixed(3), clock: quality.clock.toFixed(3) });
      $('signal-advice').textContent = t(!quality.found ? panelFailure() : quality.quality < C.CONFIDENCE ? 'panelWeak' : 'panelFound');
    }
    $('env-callback').textContent = environment?.callback ||
      ('requestVideoFrameCallback' in HTMLVideoElement.prototype ? 'rVFC' : 'rAF');
    if (environment) {
      $('env-fps').textContent = environment.fps.toFixed(1) + ' fps';
      $('env-resolution').textContent = environment.width + ' × ' + environment.height;
      const state = v => t(currentRole === 'offline' ? 'notApplicable' : v === 'failed' ? 'controlFailed' : v);
      $('env-exposure').textContent = state(environment.exposure);
      $('env-wb').textContent = state(environment.whiteBalance);
    }
    if (sync) $('env-clock').textContent = `${sync.period.toFixed(3)} s · ${sync.framesPerSymbol.toFixed(2)} frame/symbol`;
    paintText($('live'), live);
    if (result) {
      paintText($('result-text'), result.text);
      $('crc').textContent = t(result.crcOk ? 'ok' : 'fail');
      $('frame-check').textContent = t(result.endOk ? 'ok' : 'fail') + ' / ' + t(result.utf8Ok ? 'ok' : 'fail');
      $('confidence').textContent = result.confidence.toFixed(3);
      $('corrections').textContent = t('corrections', { bytes: result.correctedBytes, bits: result.correctedHeaderBits });
      const agreement = C.matchRate(expected, result.text, currentRole);
      $('agreement-field').hidden = agreement === null;
      $('agreement').textContent = agreement === null ? '—' : agreement.toFixed(1) + '% / ' + (100 - agreement).toFixed(1) + '%';
      $('diagnostics').textContent = t('symbolRow') + '\n' + result.decisions.map(d =>
        `${d.index} / ${d.time.toFixed(3)} / ${d.values[0] === null ? '?' : d.values[0]} / ${d.confidence.toFixed(3)}`).join('\n');
    }
    if (txFrame) {
      $('tx-progress').textContent = t(txFrame.kind) + ` · ${txFrame.index + 1} / ${txFrame.total}`;
      $('tx-remaining').textContent = busy || status === 'sent' ?
        t('remaining', { seconds: busy ? txFrame.remaining.toFixed(1) : '0.0' }) : '';
    }
    inputInfo();
    renderLessons();
  }
  function renderLessons() {
    if (lessonLanguage === language) return;
    const opened = Array.from($('lesson-content').children).map(d => d.open);
    lessonLanguage = language;
    $('lesson-content').replaceChildren();
    const lang = language === 'ja' ? 0 : 1;
    M.lessons.forEach((lesson, i) => {
      const details = document.createElement('details');
      details.open = !!opened[i];
      const summary = document.createElement('summary'); summary.textContent = `${i + 1}. ${lesson.title[lang]}`;
      const para = document.createElement('p'); para.textContent = lesson.text[lang];
      const wrap = document.createElement('div'); wrap.className = 'table-wrap';
      const table = document.createElement('table');
      const thead = document.createElement('thead'), tbody = document.createElement('tbody');
      const header = document.createElement('tr');
      lesson.headers[lang].split(' / ').forEach(text => {
        const cell = document.createElement('th'); cell.scope = 'col'; cell.textContent = text; header.append(cell);
      });
      thead.append(header);
      lesson.rows.forEach(row => {
        const tr = document.createElement('tr');
        row.slice(lang * 2, lang * 2 + 2).forEach((text, c) => {
          const cell = document.createElement(c === 0 ? 'th' : 'td');
          if (c === 0) cell.scope = 'row';
          cell.textContent = text; tr.append(cell);
        });
        tbody.append(tr);
      });
      table.append(thead, tbody); wrap.append(table);
      const sources = document.createElement('div'); sources.className = 'lesson-sources';
      lesson.sources.forEach(([text, href]) => {
        const a = document.createElement('a'); a.textContent = text; a.href = href;
        a.target = '_blank'; a.rel = 'noopener noreferrer'; sources.append(a);
      });
      details.append(summary, para, wrap, sources); $('lesson-content').append(details);
    });
  }
  function clearResult() {
    result = null; sync = null; live = ''; trace = []; marks = []; txFrame = null; environment = null; lastDraw = -Infinity;
    countdownValue = null; resetQuality();
    receiveProgress = null; retries = 0; retryReason = ''; blockProgress = null;
    capture = null;
    ['result-text', 'diagnostics', 'live', 'tx-progress', 'tx-remaining', 'sample-value', 'corrections', 'receive-progress', 'block-progress']
      .forEach(id => { setLiveText($(id), ''); });
    ['crc', 'frame-check', 'confidence', 'agreement', 'env-fps', 'env-resolution', 'env-clock', 'env-exposure', 'env-wb']
      .forEach(id => { $(id).textContent = '—'; });
    $('agreement-field').hidden = true;
    drawPreview(); drawGraph();
  }
  function stop(reason = 'stopped') {
    generation++;
    dragStart = null; dragRegion = null;
    clearInterval(receiveTimer); receiveTimer = null;
    testingCamera = false;
    cameraCheckState = cameraCheck ? 'cameraChecked' : 'cameraUnchecked';
    camera.stop(); screen.stop();
    if (capture && capture.stopReason === null) {
      capture.stopReason = reason;
      capture.state = diagnosticState(reason);
    }
    if (decoder) decoder.clear();
    decoder = null;
    countdownValue = null;
    setBusy(false);
    status = reason;
    drawPreview();
    drawGraph();
    render();
  }
  function received(event, finishReason = 'stopped') {
    if (capture) {
      const keys = ['type', 'code', 'index', 'time', 'period', 'framesPerSymbol', 'values', 'confidence', 'clockObserved',
        'total', 'blocks', 'attempts', 'crcOk', 'endOk', 'utf8Ok', 'valid', 'uncertain', 'correctedBytes', 'correctedHeaderBits'];
      if (event.type !== 'text' && capture.events.length < 3000) capture.events.push({
        sample: capture.samples.length, ...Object.fromEntries(keys.filter(k => k in event).map(k => [k, event[k]])) });
      else if (event.type !== 'text') capture.truncated = true;
    }
    if (event.type === 'sync') { sync = event; receiveProgress = null; status = 'decoding'; error = ''; }
    if (event.type === 'symbol') {
      marks.push(event); receiveProgress = event;
      if (sync && Number.isFinite(event.period)) {
        sync.period = event.period; sync.framesPerSymbol = event.period * (environment?.fps || 0);
      }
    }
    if (event.type === 'block') blockProgress = event;
    if (event.type === 'resync') {
      sync = null; marks = []; receiveProgress = null; retries = event.attempts;
      retryReason = event.code; status = 'resynchronizing';
    }
    if (event.type === 'text' && event.text !== live) { live = event.text; paintText($('live'), live); }
    if (event.type === 'error') { error = event.code; stop(finishReason); }
    if (event.type === 'result') { result = event; live = event.text; stop('complete'); drawGraph(); }
  }
  function cameraStopped(reason) {
    if (!busy) return;
    if (reason === 'stopped' || reason === 'failed') return;
    if (['videoEnded', 'timeout'].includes(reason)) {
      if (!testingCamera) decoder?.finish().forEach(event => received(event, reason === 'timeout' ? 'timeout' : 'stopped'));
    }
    else if (reason !== 'hidden') error = reason;
    if (busy) stop(reason === 'videoEnded' ? 'complete' : ['hidden', 'timeout'].includes(reason) ? reason : 'stopped');
  }
  async function start() {
    if (testingCamera) stop();
    if (busy) return;
    error = '';
    const cfg = settings();
    const role = $('role').value;
    let file;
    try {
      if (role === 'send') C.bytesOf($('text-input').value);
      if (role === 'offline') { file = $('video-input').files[0]; if (!file) throw new Error('selectFile'); }
    } catch (e) { error = e.message; render(); return; }
    if (role === 'send' && (cfg.rate > 2 || cfg.contrast === 'high' || reduced.matches)) {
      $('warning-dialog').showModal();
      return;
    }
    await begin(role, cfg, file);
  }
  async function begin(role, cfg, file) {
    if (busy) return;
    clearResult(); error = ''; currentRole = role; expected = $('expected').value;
    const ticket = ++generation;
    setBusy(true);
    status = role === 'send' ? 'preparing' : 'receiving';
    render();
    try {
      if (role === 'send') {
        screen.start($('text-input').value, cfg, frame => {
          txFrame = frame; status = 'sending'; if (frame.index > 0) countdownValue = null; render();
        }, reason => {
          if (ticket !== generation) return;
          if (reason === 'displayStalled') error = reason;
          stop(reason);
        }, { countdown: 3, onCountdown(value) { countdownValue = value; render(); } });
      } else {
        capture = { format: 'photon-flicker-link-diagnostic-v2', protocol: 3, role, mode: cfg.mode,
          samples: [], events: [], regions: [{ sample: 0, ...selectedRegion }], truncated: false, stopReason: null };
        decoder = C.createDecoder(cfg);
        receiveTimer = setInterval(renderReceiveState, 250);
        $('video-input').value = '';
        await camera.start({ spatial: true, file, deviceId: selectedCameraId, onStop: cameraStopped, onFrame(frame) {
          if (ticket !== generation) return;
          if (role === 'receive') { cameraCheck = frame.stats; cameraCheckState = 'cameraReceiving'; }
          environment = frame.stats;
          recordFrame(frame);
          updateQuality(frame);
          trace.push({ time: frame.time, rgb: frame.rgb });
          if (trace.length > 900) trace.shift();
          decoder.push(frame.time, frame.optical).forEach(event => received(event));
          if (ticket !== generation) return;
          if (frame.time - lastDraw >= (reduced.matches ? 1 : 0.09)) {
            lastDraw = frame.time; drawPreview(); drawGraph(); render();
          }
        } });
        if (ticket === generation && role === 'receive') rememberCamera();
      }
    } catch (e) {
      if (ticket !== generation) return;
      error = PhotonCamera.errorCode(e);
      stop('failed');
    }
  }
  function renderCameraOptions() {
    const select = $('camera-select');
    select.replaceChildren();
    const add = (value, label) => {
      const option = document.createElement('option'); option.value = value; option.textContent = label; select.append(option);
    };
    add('', t('cameraDefault'));
    cameras.forEach((device, i) => {
      if (device.deviceId) add(device.deviceId, device.label || t('cameraUnnamed', { number: i + 1 }));
    });
    if (selectedCameraId && !cameras.some(device => device.deviceId === selectedCameraId)) add(selectedCameraId, t('cameraMissing'));
    select.value = selectedCameraId;
  }
  async function refreshCameras() {
    const ticket = ++listGeneration;
    cameraListState = 'cameraListLoading'; $('camera-refresh').disabled = true; render();
    try {
      const found = await PhotonCamera.listCameras();
      if (ticket !== listGeneration) return;
      cameras = found; cameraListState = found.length ? 'cameraListCount' : 'cameraListEmpty';
    } catch (_) {
      if (ticket !== listGeneration) return;
      cameraListState = 'deviceListUnavailable';
    } finally {
      if (ticket === listGeneration) { $('camera-refresh').disabled = false; renderCameraOptions(); render(); }
    }
  }
  function rememberCamera() {
    if (!selectedCameraId && camera.info.deviceId) selectedCameraId = camera.info.deviceId;
    refreshCameras();
  }
  async function testCamera() {
    if (busy) return;
    currentRole = 'receive';
    const ticket = ++generation;
    testingCamera = true; cameraCheck = null; cameraCheckState = 'cameraOpening'; error = ''; resetQuality();
    setBusy(true); status = 'cameraOpening'; render();
    let paintedAt = -Infinity;
    try {
      await camera.start({ spatial: true, deviceId: selectedCameraId, onStop: cameraStopped, onFrame(frame) {
        if (ticket !== generation) return;
        cameraCheck = frame.stats; cameraCheckState = 'cameraTesting'; status = 'cameraTesting';
        environment = frame.stats; updateQuality(frame);
        if (frame.time - paintedAt >= (reduced.matches ? 1 : 0.09)) {
          paintedAt = frame.time; drawPreview(); render();
        }
      } });
      if (ticket === generation) rememberCamera();
    } catch (e) {
      if (ticket !== generation) return;
      error = PhotonCamera.errorCode(e); stop('failed'); cameraCheckState = 'cameraTestFailed'; render();
    }
  }
  function resetQuality() {
    quality = null;
    $('signal-health').textContent = ''; $('signal-advice').textContent = '';
  }
  function panelFailure() {
    return quality?.reason && Object.hasOwn(M[language], quality.reason) ? quality.reason : 'panelMissing';
  }
  function receiveStage() {
    if (!camera.active) {
      if (busy && currentRole !== 'send') return t('stageOpening');
      const stopped = capture?.stopReason || ['stopped', 'failed', 'hidden', 'timeout', 'complete'].includes(status);
      return t(stopped ? 'stageStopped' : 'stageReady', { reason: t(capture?.stopReason || status) });
    }
    let stage;
    if (!quality) stage = t('stageOpening');
    else if (!quality.found) {
      stage = t(panelFailure());
      if (Number.isInteger(quality.markerCount)) stage = t('stageMarkers', { count: quality.markerCount, stage });
    }
    else if (testingCamera) stage = t('stageTestPanel');
    else if ((quality.clockQuality ?? quality.quality) < C.CONFIDENCE || Math.abs(quality.clock) < C.MIN_SPAN) {
      stage = t('stageClock');
    } else if (blockProgress && blockProgress.blocks < blockProgress.total && Number.isFinite(receiveProgress?.total) &&
        receiveProgress?.index + 1 >= receiveProgress?.total) {
      stage = t('stageNextBlock', blockProgress);
    } else if (sync) {
      const values = { count: receiveProgress ? receiveProgress.index + 1 : 0, total: receiveProgress?.total ?? '?',
        blocks: blockProgress?.blocks ?? 0, blockTotal: blockProgress?.total ?? '?' };
      stage = t(receiveProgress ? 'stageBits' : 'stageHeader', values);
      if ((quality.dataQuality ?? quality.quality) < C.CONFIDENCE) stage += ' ' + t('stageDataErasure');
    } else stage = t('stagePreamble');
    return testingCamera ? t('stageCameraTest', { stage }) : stage;
  }
  function contrastSufficient(channel) {
    return camera.active && quality?.found && (quality[channel + 'Quality'] ?? quality.quality) >= C.CONFIDENCE &&
      Number.isFinite(quality[channel]) && Math.abs(quality[channel]) >= C.MIN_SPAN;
  }
  function renderReceiveFeedback(receiving) {
    const tracking = !!sync && !testingCamera, known = Number.isFinite(receiveProgress?.total);
    const count = tracking ? receiveProgress?.index + 1 || 0 : 0, total = tracking ? known ? receiveProgress.total : 16 : 1;
    const meter = $('receive-meter');
    meter.max = total; meter.value = count;
    const label = tracking ? t(known ? 'meterBlock' : 'meterHeader', { count, total }) :
      t(testingCamera ? 'meterTest' : receiving ? 'meterWaiting' : capture ? 'meterStopped' : 'meterReady');
    $('receive-meter-label').textContent = tracking && !receiving ? t('meterLast', { label }) : label;
    const estimating = receiving && tracking && known && count < total && contrastSufficient('clock') && Number.isFinite(sync.period);
    $('receive-estimate').hidden = !estimating;
    $('receive-estimate').textContent = estimating ? t('meterEstimate', { seconds: Math.ceil((total - count) * sync.period) }) : '';
    const panelState = !camera.active || !quality ? 'unmeasured' : quality.found ? 'found' : 'missing';
    $('signal-panel').dataset.state = panelState;
    $('signal-panel').textContent = t('signalState_' + panelState);
    for (const channel of ['data', 'clock']) {
      const state = panelState !== 'found' ? 'unmeasured' : contrastSufficient(channel) ? 'sufficient' : 'insufficient';
      $('signal-' + channel).dataset.state = state;
      $('signal-' + channel).textContent = t('signalState_' + state);
    }
    $('live-empty').hidden = live.length > 0;
    $('live-empty').textContent = t(testingCamera ? 'liveTestEmpty' : 'liveFirstWait');
    $('live-note').hidden = live.length === 0;
  }
  function renderReceiveState() {
    const receiving = busy && !testingCamera && currentRole !== 'send';
    const stats = camera.info;
    $('graph-state').textContent = receiving ? t('graphActive', {
      seconds: Math.ceil(stats.remainingSeconds ?? C.RECEIVE_SECONDS), frames: stats.frames ?? capture?.samples.length ?? 0 }) :
      testingCamera ? t('graphTestOnly') : trace.length ? t('graphStopped', { reason: t(capture?.stopReason || status) }) : t('graphReady');
    $('receive-again').hidden = busy || $('role').value !== 'receive' || !capture;
    $('diagnostic-save').disabled = !capture?.samples.length;
    $('receive-stage').textContent = receiveStage();
    $('live-note').textContent = t(testingCamera ? 'liveTestNote' : 'liveBlockNote');
    renderReceiveFeedback(receiving);
  }
  function recordFrame(frame) {
    if (!capture) return;
    // Retain optical differences and relative times only. No identifiers, filenames, pixels or entered text.
    const optical = frame.optical || { found: false, data: 0, clock: 0, quality: 0 };
    if (capture.samples.length < 18000) capture.samples.push([
      frame.time, optical.data, optical.clock, optical.dataQuality ?? optical.quality,
      optical.clockQuality ?? optical.quality, optical.found ? 1 : 0]);
    else capture.truncated = true;
    const keys = ['fps', 'frames', 'width', 'height', 'callback', 'exposure', 'whiteBalance', 'elapsedSeconds', 'remainingSeconds',
      'timeSource', 'frameCounter', 'droppedFrames'];
    capture.environment = Object.fromEntries(keys.filter(k => k in frame.stats).map(k => [k, frame.stats[k]]));
    capture.health = Object.fromEntries(['white', 'dark', 'clipped'].map(key => [key, frame.health[key]]));
  }
  function diagnosticState(state = status) {
    return { status: state, error, bits: receiveProgress?.index + 1 || 0, blocks: blockProgress?.blocks || 0, total: receiveProgress?.total ?? null, retries };
  }
  function saveDiagnostic() {
    if (!capture?.samples.length) return;
    const blob = new Blob([JSON.stringify({ ...capture, state: capture.state || diagnosticState() })], { type: 'application/json' });
    const url = URL.createObjectURL(blob), link = document.createElement('a');
    link.href = url; link.download = 'photon-flicker-link-diagnostic.json';
    document.body.append(link); link.click(); link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  function updateQuality(frame) {
    quality = frame.optical || { found: false, data: 0, clock: 0, quality: 0 };
  }
  // The marked preview is separate from the unmarked sampling canvas.
  function drawPreview() {
    const ctx = preview.getContext('2d');
    const css = getComputedStyle(document.documentElement);
    if (camera.active) { preview.width = sampleCanvas.width; preview.height = sampleCanvas.height; }
    ctx.clearRect(0, 0, preview.width, preview.height);
    if (camera.active && $('preview-enabled').checked) {
      ctx.drawImage(sampleCanvas, 0, 0, preview.width, preview.height);
      const { x, y, w, h } = dragRegion || selectedRegion;
      ctx.lineWidth = 5; ctx.strokeStyle = css.getPropertyValue('--roi-dark');
      ctx.strokeRect(x * preview.width, y * preview.height, w * preview.width, h * preview.height);
      ctx.lineWidth = 2; ctx.strokeStyle = css.getPropertyValue('--roi-light'); ctx.setLineDash([8, 5]);
      ctx.strokeRect(x * preview.width, y * preview.height, w * preview.width, h * preview.height);
      ctx.setLineDash([]);
      if (quality?.found && quality.rect) {
        const panel = quality.rect, corners = quality.outerGeometry;
        const polygon = Array.isArray(corners) && corners.length === 4 &&
          corners.every(point => Number.isFinite(point.x) && Number.isFinite(point.y));
        ctx.beginPath();
        if (polygon) {
          corners.forEach((point, i) => { if (i) ctx.lineTo(point.x, point.y); else ctx.moveTo(point.x, point.y); });
          ctx.closePath();
        } else ctx.rect(panel.x * preview.width, panel.y * preview.height, panel.w * preview.width, panel.h * preview.height);
        ctx.lineWidth = 5; ctx.strokeStyle = css.getPropertyValue('--roi-dark'); ctx.stroke();
        ctx.lineWidth = 3; ctx.strokeStyle = css.getPropertyValue('--accent'); ctx.stroke();
      }
      const size = 12 * preview.width / (preview.clientWidth || preview.width);
      for (const [cx, cy] of [[x, y], [x + w, y], [x, y + h], [x + w, y + h]]) {
        ctx.fillStyle = css.getPropertyValue('--roi-dark');
        ctx.fillRect(cx * preview.width - size / 2, cy * preview.height - size / 2, size, size);
        ctx.strokeStyle = css.getPropertyValue('--roi-light'); ctx.lineWidth = size / 6;
        ctx.strokeRect(cx * preview.width - size / 2, cy * preview.height - size / 2, size, size);
      }
    } else {
      const scale = preview.width / (preview.clientWidth || preview.width);
      ctx.fillStyle = css.getPropertyValue('--muted'); ctx.font = `${14 * scale}px system-ui`;
      ctx.textAlign = 'center';
      ctx.fillText(t(camera.active ? 'previewHidden' : 'emptyPreview'), preview.width / 2, preview.height / 2, preview.width - 32);
    }
  }
  function drawGraph() {
    const width = Math.max(240, graph.clientWidth), height = 240, dpr = window.devicePixelRatio || 1;
    graph.width = Math.round(width * dpr); graph.height = Math.round(height * dpr);
    const ctx = graph.getContext('2d'); ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const css = getComputedStyle(document.documentElement);
    const color = key => css.getPropertyValue(key).trim();
    const left = 36, right = width - 12, top = 18, bottom = height - 32;
    const end = trace.length ? trace.at(-1).time : 20, start = Math.max(0, end - 20);
    const x = time => left + (time - start) / Math.max(1, end - start) * (right - left);
    const y = value => bottom - C.clamp(value) * (bottom - top);
    ctx.font = '12px system-ui'; ctx.textAlign = 'right';
    for (const value of [0, 0.25, 0.5, 0.75, 1]) {
      ctx.strokeStyle = color('--line'); ctx.beginPath(); ctx.moveTo(left, y(value)); ctx.lineTo(right, y(value)); ctx.stroke();
      ctx.fillStyle = color('--muted'); ctx.fillText(String(value), left - 5, y(value) + 4);
    }
    ctx.textAlign = 'left'; ctx.fillText(start.toFixed(1) + ' s', left, height - 9);
    ctx.textAlign = 'right'; ctx.fillText(end.toFixed(1) + ' s', right, height - 9);
    ctx.save(); ctx.beginPath(); ctx.rect(left, top, right - left, bottom - top); ctx.clip();
    const channels = [0, 1, 2];
    const colors = ['--plot-ink', '--plot-secondary', '--plot-tertiary'];
    channels.forEach(c => {
      ctx.strokeStyle = color(colors[c]); ctx.lineWidth = 2; ctx.setLineDash([[], [10, 5], [2, 4]][c]);
      ctx.beginPath(); let first = true;
      trace.filter(s => s.time >= start).forEach(s => {
        const value = s.rgb[c];
        if (first) ctx.moveTo(x(s.time), y(value)); else ctx.lineTo(x(s.time), y(value));
        first = false;
      });
      ctx.stroke();
    });
    ctx.setLineDash([]); ctx.lineWidth = 1;
    for (const mark of marks.filter(m => m.time >= start)) {
      ctx.strokeStyle = color(mark.confidence < C.CONFIDENCE ? '--warning' : '--border');
      ctx.beginPath(); ctx.moveTo(x(mark.time), bottom - 12); ctx.lineTo(x(mark.time), bottom); ctx.stroke();
      if (mark.confidence < C.CONFIDENCE) {
        ctx.fillStyle = color('--warning'); ctx.textAlign = 'center'; ctx.fillText('?', x(mark.time), top + 12);
      }
    }
    ctx.restore();
    if (trace.length) {
      const values = trace.at(-1).rgb;
      $('sample-value').textContent = t('sampleValue', { data: (2 * values[0] - 1).toFixed(3),
        clock: (2 * values[1] - 1).toFixed(3), quality: values[2].toFixed(3) });
    }
  }
  function updateRegion() {
    dragStart = null; dragRegion = null;
    resetQuality();
    selectedRegion = camera.setRegion(Object.fromEntries(['x', 'y', 'w', 'h'].map(key => [key, Number($('roi-' + key).value) / 100])));
    Object.entries(selectedRegion).forEach(([key, value]) => { $('roi-' + key).value = Math.round(value * 100); });
    $('region-value').textContent = Object.entries(selectedRegion).map(([k, v]) => `${k}: ${(v * 100).toFixed(0)}%`).join(' · ');
    if (busy && currentRole !== 'send' && !testingCamera) {
      decoder?.clear(); decoder = C.createDecoder(settings()); sync = null; live = ''; trace = []; marks = [];
      receiveProgress = null; retries = 0; retryReason = ''; blockProgress = null; lastDraw = -Infinity;
      if (capture && capture.regions.length < 3000) capture.regions.push({ sample: capture.samples.length, ...selectedRegion });
      else if (capture) capture.truncated = true;
      status = 'receiving'; render();
    }
    drawGraph();
    drawPreview();
  }
  $('start').addEventListener('click', start);
  $('stop').addEventListener('click', () => stop());
  $('clear').addEventListener('click', () => { stop(); clearResult(); error = ''; status = 'idle'; render(); });
  $('receive-again').addEventListener('click', start);
  $('diagnostic-save').addEventListener('click', saveDiagnostic);
  ['role', 'rate', 'contrast'].forEach(id => $(id).addEventListener('change', () => {
    render(); drawGraph(); drawPreview();
    if (id === 'role' && $('role').value === 'receive') refreshCameras();
  }));
  $('camera-refresh').addEventListener('click', refreshCameras);
  $('camera-test').addEventListener('click', testCamera);
  $('camera-test-stop').addEventListener('click', () => stop());
  $('camera-select').addEventListener('change', () => {
    const choice = $('camera-select').value, wasTesting = testingCamera, resume = busy;
    if (busy) stop();
    selectedCameraId = choice; cameraCheck = null; cameraCheckState = 'cameraUnchecked'; error = ''; render();
    if (resume) { if (wasTesting) testCamera(); else begin('receive', settings()); }
  });
  navigator.mediaDevices?.addEventListener?.('devicechange', () => {
    if ($('role').value === 'receive' && !document.hidden) refreshCameras();
  });
  $('text-input').addEventListener('input', inputInfo);
  $('theme').addEventListener('click', () => {
    theme = theme === 'dark' ? 'light' : 'dark'; save('theme', theme); render(); drawGraph(); drawPreview();
  });
  $('language').addEventListener('click', () => {
    // A deliberate language switch must also update the paced status labels now.
    resetLivePacing();
    language = language === 'ja' ? 'en' : 'ja'; save('language', language); renderCameraOptions(); render(); drawPreview();
  });
  $('help').addEventListener('click', () => {
    const dialog = $('help-dialog');
    dialog.showModal();
    dialog.scrollTop = 0;
  });
  $('help-close').addEventListener('click', () => $('help-dialog').close());
  $('help-dialog').addEventListener('close', () => $('help').focus());
  $('warning-cancel').addEventListener('click', () => $('warning-dialog').close());
  $('warning-accept').addEventListener('click', () => { $('warning-dialog').close(); begin('send', settings()); });
  ['x', 'y', 'w', 'h'].forEach(key => $('roi-' + key).addEventListener('input', updateRegion));
  $('region-reset').addEventListener('click', () => {
    ['x', 'y', 'w', 'h'].forEach((key, i) => { $('roi-' + key).value = i < 2 ? 0 : 100; }); updateRegion();
  });
  $('preview-enabled').checked = !reduced.matches;
  $('preview-enabled').addEventListener('change', drawPreview);
  function pointerPosition(event) {
    const rect = preview.getBoundingClientRect();
    return { x: C.clamp((event.clientX - rect.left) / rect.width), y: C.clamp((event.clientY - rect.top) / rect.height) };
  }
  function regionGesture(point) {
    const { x, y, w, h } = selectedRegion, box = preview.getBoundingClientRect();
    const corners = [['nw', x, y], ['ne', x + w, y], ['sw', x, y + h], ['se', x + w, y + h]]
      .map(([mode, cx, cy]) => ({ mode, distance: Math.hypot((point.x - cx) * box.width, (point.y - cy) * box.height) }))
      .sort((a, b) => a.distance - b.distance);
    if (corners[0].distance <= 22) return corners[0].mode;
    return point.x >= x && point.x <= x + w && point.y >= y && point.y <= y + h ? 'move' : 'new';
  }
  function moveRegion(event) {
    if (!dragStart || event.pointerId !== dragStart.id) return;
    const point = pointerPosition(event), { origin, mode, region } = dragStart;
    const dx = point.x - origin.x, dy = point.y - origin.y;
    if (Math.hypot(dx * preview.clientWidth, dy * preview.clientHeight) < 3 && !dragStart.moved) return;
    dragStart.moved = true;
    if (mode === 'move') dragRegion = { ...region,
      x: C.clamp(region.x + dx, 0, 1 - region.w), y: C.clamp(region.y + dy, 0, 1 - region.h) };
    else if (mode === 'new') dragRegion = PhotonCamera.region({
      x: Math.min(origin.x, point.x), y: Math.min(origin.y, point.y), w: Math.abs(dx), h: Math.abs(dy) });
    else {
      const left = mode.includes('w') ? C.clamp(region.x + dx, 0, region.x + region.w - 0.1) : region.x;
      const top = mode.includes('n') ? C.clamp(region.y + dy, 0, region.y + region.h - 0.1) : region.y;
      const right = mode.includes('e') ? C.clamp(region.x + region.w + dx, region.x + 0.1, 1) : region.x + region.w;
      const bottom = mode.includes('s') ? C.clamp(region.y + region.h + dy, region.y + 0.1, 1) : region.y + region.h;
      dragRegion = { x: left, y: top, w: right - left, h: bottom - top };
    }
    drawPreview();
  }
  function startRegion(event) {
    if (event.button !== 0 || dragStart || !camera.active || !$('preview-enabled').checked) return;
    const origin = pointerPosition(event);
    dragStart = { origin, mode: regionGesture(origin), region: { ...selectedRegion }, id: event.pointerId, moved: false };
    dragRegion = { ...selectedRegion };
    if (event.pointerId !== undefined) preview.setPointerCapture(event.pointerId);
    event.preventDefault();
  }
  preview.addEventListener('pointerdown', startRegion);
  preview.addEventListener('pointermove', moveRegion);
  function finishRegion(event) {
    if (!dragStart || event.pointerId !== dragStart.id) return;
    moveRegion(event);
    const value = dragStart.moved ? dragRegion : null;
    dragStart = null; dragRegion = null;
    if (event.pointerId !== undefined && preview.hasPointerCapture(event.pointerId)) preview.releasePointerCapture(event.pointerId);
    if (value) {
      Object.entries(value).forEach(([key, v]) => { $('roi-' + key).value = Math.round(v * 100); }); updateRegion();
    } else drawPreview();
  }
  preview.addEventListener('pointerup', finishRegion);
  // Some touch-enabled browser contexts emit mouse events without their pointer counterparts.
  // A pointer gesture already in progress suppresses duplicate compatibility mouse events.
  preview.addEventListener('mousedown', startRegion);
  window.addEventListener('mousemove', event => { if (dragStart?.id === undefined) moveRegion(event); });
  window.addEventListener('mouseup', event => { if (dragStart?.id === undefined) finishRegion(event); });
  const cancelDrag = () => { dragStart = null; dragRegion = null; drawPreview(); };
  preview.addEventListener('pointercancel', cancelDrag);
  preview.addEventListener('lostpointercapture', () => { if (dragStart) cancelDrag(); });
  window.addEventListener('resize', () => { drawGraph(); drawPreview(); });
  document.addEventListener('visibilitychange', () => { if (document.hidden && busy) stop('hidden'); });
  window.addEventListener('pagehide', () => stop('stopped'));
  renderCameraOptions(); updateRegion(); render(); drawGraph(); drawPreview();
}());
