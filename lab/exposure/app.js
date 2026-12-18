/*
 * Exposure — look at a painting through a hole. What you watch, burns.
 *
 * How it works:
 *   src    original pixels at working resolution (max 1200px side)
 *   burn   Float32Array, accumulated exposure per pixel (0..1), only raised inside the hole
 *   work   offscreen canvas holding the processed picture
 *   view   visible canvas: either a circular clip of `work`, or all of `work` when finished
 *
 * The processed look is computed from src + burn, never accumulated in place:
 *   burn 0.00-0.18  overexpose: colours lift and bleach towards warm paper white
 *   burn 0.14-0.62  decay: pixels drift along a smooth flow field (2D displacement)
 *   burn 0.42-1.00  burn out: ember fringe turns to textured char, with a few ash flecks
 *
 * Live rendering only touches the hole's bounding box. After the timer ends, the
 * description is collected and the full burned frame is revealed once.
 * Fast pointer movement blurs the hole view so the picture can't be scanned by shaking.
 */
(() => {
  'use strict';

  const MAX_DIM = 1200;
  const BASE_RATE = 0.18; // full burn per second at centre of hole at 1x speed
  const TAU = Math.PI * 2;

  const stage = document.getElementById('stage');
  const view = document.getElementById('view');
  const vctx = view.getContext('2d');

  const startBtn = document.getElementById('startBtn');
  const resetBtn = document.getElementById('resetBtn');
  const urlInput = document.getElementById('imageUrl');
  const loadBtn = document.getElementById('loadBtn');
  const randomBtn = document.getElementById('randomBtn');
  const message = document.getElementById('message');
  const timeLimitInput = document.getElementById('timeLimit');
  const timeLimitOut = document.getElementById('timeLimitOut');
  const timerOut = document.getElementById('timer');
  const popup = document.getElementById('popup');
  const description = document.getElementById('description');
  const confirmBtn = document.getElementById('confirmBtn');
  const descriptionBox = document.getElementById('descriptionBox');
  const descriptionOut = document.getElementById('descriptionOut');
  const holeInput = document.getElementById('hole');
  const holeOut = document.getElementById('holeOut');
  const speedInput = document.getElementById('speed');
  const speedOut = document.getElementById('speedOut');
  const blurThresholdInput = document.getElementById('blurThreshold');
  const blurThresholdOut = document.getElementById('blurThresholdOut');
  const blurAmountInput = document.getElementById('blurAmount');
  const blurAmountOut = document.getElementById('blurAmountOut');

  // Offscreen canvases: source (original) and work (processed pixels).
  const source = document.createElement('canvas');
  const sctx = source.getContext('2d', { willReadFrequently: true });
  const work = document.createElement('canvas');
  const wctx = work.getContext('2d');

  // Image state
  let W = 0;
  let H = 0;
  let N = 0;
  let src = null;       // Uint8ClampedArray RGBA
  let burn = null;      // Float32Array
  let grain = null;     // Float32Array 0..1, per-pixel noise for char/ash
  let dxField = null;   // Float32Array, smooth displacement field x
  let dyField = null;   // Float32Array, smooth displacement field y
  let fullImg = null;   // ImageData W x H, staging buffer for rendering

  // Interaction state
  let holePct = Number(holeInput.value) / 100;
  let speed = Number(speedInput.value);
  let blurThreshold = Number(blurThresholdInput.value);
  let blurAmount = Number(blurAmountInput.value);
  let timeLimit = Number(timeLimitInput.value);
  let timeLeft = timeLimit;
  let phase = 'idle';   // idle | scanning | describing | revealed
  let px = 0;           // pointer in image coordinates
  let py = 0;
  let lastX = 0;        // pointer in canvas display pixels
  let lastY = 0;
  let lastMove = 0;     // performance.now() of last move
  let pointerSpeed = 0; // smoothed display px/s
  let motionBlur = 0;   // current blur radius in image pixels
  let inside = false;   // pointer is over the canvas (hole visible)
  let loading = false;
  let viewDirty = true;
  let loadToken = 0;

  // ---------- small helpers ----------

  function smoothstep(a, b, x) {
    let t = (x - a) / (b - a);
    t = t <= 0 ? 0 : t >= 1 ? 1 : t;
    return t * t * (3 - 2 * t);
  }

  function holeRadius() {
    return Math.min(W, H) * holePct;
  }

  function setMessage(text) {
    message.textContent = text;
  }

  function updateTimerText() {
    if (phase === 'scanning') {
      timerOut.textContent = Math.max(0, timeLeft).toFixed(1) + ' s left';
    } else if (phase === 'describing') {
      timerOut.textContent = 'Time up';
    } else if (phase === 'revealed') {
      timerOut.textContent = 'Revealed';
    } else {
      timerOut.textContent = timeLimit + ' s';
    }
  }

  function updateUI() {
    startBtn.disabled = loading || !W || phase !== 'idle';
    resetBtn.disabled = loading || !W;
    timeLimitInput.disabled = loading || phase !== 'idle';
    updateTimerText();
  }

  function setBusy(busy) {
    loading = busy;
    loadBtn.disabled = busy;
    randomBtn.disabled = busy;
    loadBtn.textContent = busy ? '…' : 'Load';
    updateUI();
  }

  // ---------- image loading ----------

  function loadImage(url) {
    const trimmed = url.trim();
    if (!trimmed || loading) return;

    const token = ++loadToken;
    setBusy(true);

    const img = new Image();
    img.crossOrigin = 'anonymous';

    img.onload = () => {
      if (token !== loadToken) return;
      try {
        setupImage(img);
        setBusy(false);
        setMessage('');
      } catch (err) {
        setBusy(false);
        setMessage('Couldn’t read image (cross-origin?).');
      }
    };

    img.onerror = () => {
      if (token !== loadToken) return;
      setBusy(false);
      setMessage('Couldn’t load image.');
    };

    img.src = trimmed;
  }

  // ---------- random painting (Wikimedia Commons) ----------

  async function fetchJson(url) {
    const res = await fetch(url);
    if (!res.ok) throw new Error('HTTP ' + res.status);
    return res.json();
  }

  async function fetchRandomPainting() {
    if (loading) return;

    setBusy(true);
    setMessage('Finding a painting…');

    try {
      // Pick a random starting point in Category:Paintings, then a random file.
      const prefix = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'[Math.floor(Math.random() * 36)];
      const listParams = new URLSearchParams({
        action: 'query',
        list: 'categorymembers',
        cmtitle: 'Category:Paintings',
        cmtype: 'file',
        cmlimit: '500',
        cmstartsortkeyprefix: prefix,
        format: 'json',
        formatversion: '2',
        origin: '*'
      });
      const list = await fetchJson('https://commons.wikimedia.org/w/api.php?' + listParams);
      const members = list.query?.categorymembers || [];
      if (!members.length) throw new Error('No files found');

      const title = members[Math.floor(Math.random() * members.length)].title;
      const infoParams = new URLSearchParams({
        action: 'query',
        titles: title,
        prop: 'imageinfo',
        iiprop: 'url',
        iiurlwidth: '1600',
        format: 'json',
        formatversion: '2',
        origin: '*'
      });
      const info = await fetchJson('https://commons.wikimedia.org/w/api.php?' + infoParams);
      const image = info.query?.pages?.[0]?.imageinfo?.[0];
      const url = image && (image.thumburl || image.url);
      if (!url) throw new Error('No image URL');

      urlInput.value = url;
      setMessage('');
      setBusy(false);
      loadImage(url);
    } catch (err) {
      setBusy(false);
      setMessage('Couldn’t fetch a random painting.');
    }
  }

  function setupImage(img) {
    const scale = Math.min(1, MAX_DIM / Math.max(img.naturalWidth, img.naturalHeight));
    const w = Math.max(2, Math.round(img.naturalWidth * scale));
    const h = Math.max(2, Math.round(img.naturalHeight * scale));

    // Draw to a temporary canvas and read pixels. Throws if the image taints the canvas.
    source.width = w;
    source.height = h;
    sctx.drawImage(img, 0, 0, w, h);
    const base = sctx.getImageData(0, 0, w, h);

    W = w;
    H = h;
    N = W * H;
    src = base.data;

    work.width = W;
    work.height = H;
    view.width = W;
    view.height = H;
    fullImg = wctx.createImageData(W, H);

    burn = new Float32Array(N);
    grain = new Float32Array(N);
    dxField = new Float32Array(N);
    dyField = new Float32Array(N);

    buildFields();
    buildGrain();

    fitCanvas();
    resetExposure();
  }

  function buildGrain() {
    // Deterministic per-pixel noise, so the same image size chars the same way.
    let seed = (0x9e3779b9 ^ Math.imul(W, 73856093) ^ Math.imul(H, 19349663)) >>> 0;
    for (let i = 0; i < N; i++) {
      seed = (seed + 0x6d2b79f5) >>> 0;
      let t = seed;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      grain[i] = ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    }
  }

  function buildFields() {
    // Two smooth, wavy direction fields. Used for the gradual "melting" displacement.
    const minDim = Math.min(W, H);
    for (let y = 0; y < H; y++) {
      const v = y / minDim;
      const row = y * W;
      for (let x = 0; x < W; x++) {
        const u = x / minDim;
        const fx =
          Math.sin(v * 8.2 + 1.1 + 1.7 * Math.sin(u * 5.4 + 0.4)) +
          0.5 * Math.sin(v * 19.0 - u * 13.0 + 2.2);
        const fy =
          Math.cos(u * 7.6 + 0.3 + 1.5 * Math.cos(v * 6.2 - 0.7)) +
          0.5 * Math.sin(u * 17.0 + v * 15.0 + 4.1);
        dxField[row + x] = fx / 1.5;
        dyField[row + x] = fy / 1.5;
      }
    }
  }

  // ---------- exposure accumulation ----------

  // Add burn inside the hole for this frame. Returns dirty bounding box or null.
  function expose(dt) {
    const R = holeRadius();
    const R2 = R * R;
    const ix0 = Math.max(0, Math.floor(px - R));
    const ix1 = Math.min(W - 1, Math.ceil(px + R));
    const iy0 = Math.max(0, Math.floor(py - R));
    const iy1 = Math.min(H - 1, Math.ceil(py + R));
    if (ix0 > ix1 || iy0 > iy1) return null;

    const inc = dt * speed * BASE_RATE;
    if (inc <= 0) return null;

    let changed = false;

    for (let y = iy0; y <= iy1; y++) {
      const dy = y + 0.5 - py;
      const row = y * W;
      for (let x = ix0; x <= ix1; x++) {
        const dx = x + 0.5 - px;
        const d2 = dx * dx + dy * dy;
        if (d2 >= R2) continue;

        const i = row + x;
        const b = burn[i];
        if (b >= 1) continue;

        // Full strength in the middle, tapering softly to zero at the rim.
        const q = Math.sqrt(d2) / R;
        const fall = 1 - smoothstep(0.4, 1.0, q);
        const nb = b + inc * fall;
        burn[i] = nb > 1 ? 1 : nb;
        changed = true;
      }
    }

    return changed ? [ix0, iy0, ix1, iy1] : null;
  }

  // ---------- pixel rendering ----------

  // Render src + burn for the rectangle [x0..x1, y0..y1] into fullImg.data.
  function renderInto(x0, y0, x1, y1) {
    const data = fullImg.data;
    const warpMax = Math.min(W, H) * 0.044;
    const bArr = burn;
    const sArr = src;
    const gArr = grain;
    const fxArr = dxField;
    const fyArr = dyField;

    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const di = y * W + x;
        const bHere = bArr[di];
        const gv = gArr[di];

        let r0, g0, bl0, bEx;

        if (bHere > 0.001) {
          // Decay: push the sample position along the flow field as burn rises.
          const wt = smoothstep(0.14, 0.62, bHere);
          let sx = x + fxArr[di] * warpMax * wt;
          let sy = y + fyArr[di] * warpMax * wt;

          if (sx < 0) sx = 0;
          else if (sx > W - 1) sx = W - 1;
          if (sy < 0) sy = 0;
          else if (sy > H - 1) sy = H - 1;

          const ix = sx | 0;
          const iy = sy | 0;
          const ix1s = ix < W - 1 ? ix + 1 : ix;
          const iy1s = iy < H - 1 ? iy + 1 : iy;
          const tx = sx - ix;
          const ty = sy - iy;

          const p00 = iy * W + ix;
          const p10 = iy * W + ix1s;
          const p01 = iy1s * W + ix;
          const p11 = iy1s * W + ix1s;

          const w00 = (1 - tx) * (1 - ty);
          const w10 = tx * (1 - ty);
          const w01 = (1 - tx) * ty;
          const w11 = tx * ty;

          const q00 = p00 * 4;
          const q10 = p10 * 4;
          const q01 = p01 * 4;
          const q11 = p11 * 4;

          r0 = sArr[q00] * w00 + sArr[q10] * w10 + sArr[q01] * w01 + sArr[q11] * w11;
          g0 = sArr[q00 + 1] * w00 + sArr[q10 + 1] * w10 + sArr[q01 + 1] * w01 + sArr[q11 + 1] * w11;
          bl0 = sArr[q00 + 2] * w00 + sArr[q10 + 2] * w10 + sArr[q01 + 2] * w01 + sArr[q11 + 2] * w11;

          // Sample burn at the displaced position too, so the burn pattern drifts with the colour.
          bEx = bArr[p00] * w00 + bArr[p10] * w10 + bArr[p01] * w01 + bArr[p11] * w11;
        } else {
          const q = di * 4;
          r0 = sArr[q];
          g0 = sArr[q + 1];
          bl0 = sArr[q + 2];
          bEx = bHere;
        }

        // 1) Overexposure: lift channels towards a warm paper white.
        //    A quick sweep leaves visible light; resting still then pushes on to char.
        const k = smoothstep(0, 0.18, bEx) * 0.97;
        let r = r0 + (262 - r0) * k;
        let g = g0 + (240 - g0) * k;
        let bl = bl0 + (206 - bl0) * k;

        // 2) Burn out: ember fringe, then sooty char.
        const ch = smoothstep(0.42, 0.95, bEx + (gv - 0.5) * 0.16);
        if (ch > 0) {
          const ember = 4 * ch * (1 - ch);
          const en = ember * (0.35 + 0.65 * smoothstep(0.2, 0.8, gv));
          const ash = smoothstep(0.93, 1.0, gv) * smoothstep(0.72, 1.0, bEx);

          const charR = 8 + 15 * gv;
          const charG = 6 + 8 * gv;
          const charB = 5 + 6 * gv;

          r = r * (1 - ch) + charR * ch + en * 230 + ash * 70;
          g = g * (1 - ch) + charG * ch + en * 86 + ash * 66;
          bl = bl * (1 - ch) + charB * ch + en * 23 + ash * 60;
        }

        const oi = di * 4;
        data[oi] = r;
        data[oi + 1] = g;
        data[oi + 2] = bl;
        data[oi + 3] = 255;
      }
    }
  }

  // ---------- stage drawing ----------

  function drawStage() {
    if (!W) return;

    vctx.clearRect(0, 0, W, H);

    if (phase === 'revealed') {
      vctx.drawImage(work, 0, 0);
      return;
    }

    vctx.fillStyle = '#070605';
    vctx.fillRect(0, 0, W, H);

    if (!inside) return;

    const R = holeRadius();
    const cx = px;
    const cy = py;

    // The cutout: show only what is inside the circle.
    vctx.save();
    vctx.beginPath();
    vctx.arc(cx, cy, R, 0, TAU);
    vctx.clip();
    if (motionBlur > 0.05) vctx.filter = `blur(${motionBlur}px)`;
    vctx.drawImage(work, 0, 0);
    vctx.filter = 'none';

    // Soft tunnel-vision falloff at the rim.
    const fade = vctx.createRadialGradient(cx, cy, R * 0.68, cx, cy, R);
    fade.addColorStop(0, 'rgba(7, 6, 5, 0)');
    fade.addColorStop(0.68, 'rgba(7, 6, 5, 0.2)');
    fade.addColorStop(0.92, 'rgba(7, 6, 5, 0.74)');
    fade.addColorStop(1, 'rgba(7, 6, 5, 1)');
    vctx.fillStyle = fade;
    vctx.fillRect(cx - R, cy - R, R * 2, R * 2);
    vctx.restore();

    // Warm rim so the aperture feels like glass/light, not a plain crop.
    vctx.save();
    vctx.beginPath();
    vctx.arc(cx, cy, R * 0.992, 0, TAU);
    vctx.strokeStyle = 'rgba(245, 205, 150, 0.42)';
    vctx.lineWidth = Math.max(1.25, R * 0.011);
    vctx.shadowColor = 'rgba(240, 150, 60, 0.45)';
    vctx.shadowBlur = Math.max(8, R * 0.22);
    vctx.stroke();
    vctx.restore();
  }

  // ---------- layout ----------

  function fitCanvas() {
    if (!W) return;
    const pad = 16;
    const availW = Math.max(40, stage.clientWidth - pad * 2);
    const availH = Math.max(40, stage.clientHeight - pad * 2);
    const scale = Math.min(availW / W, availH / H);
    view.style.width = Math.max(1, Math.round(W * scale)) + 'px';
    view.style.height = Math.max(1, Math.round(H * scale)) + 'px';
  }

  // ---------- state changes ----------

  function resetExposure() {
    if (!W) return;
    burn.fill(0);
    // Put the untouched picture back on the work canvas.
    wctx.clearRect(0, 0, W, H);
    wctx.drawImage(source, 0, 0);
    phase = 'idle';
    inside = false;
    px = W / 2;
    py = H / 2;
    pointerSpeed = 0;
    motionBlur = 0;
    lastMove = 0;
    timeLeft = timeLimit;
    popup.hidden = true;
    description.value = '';
    confirmBtn.disabled = true;
    descriptionBox.hidden = true;
    descriptionOut.textContent = '';
    view.classList.remove('is-finished');
    viewDirty = true;
    updateUI();
  }

  function startRound() {
    if (!W || loading || phase !== 'idle') return;
    resetExposure();
    phase = 'scanning';
    timeLeft = timeLimit;
    updateUI();
  }

  function endScanning() {
    if (phase !== 'scanning') return;
    phase = 'describing';
    inside = false;
    pointerSpeed = 0;
    motionBlur = 0;
    lastMove = 0;
    popup.hidden = false;
    description.value = '';
    confirmBtn.disabled = true;
    description.focus();
    viewDirty = true;
    updateUI();
  }

  function confirmDescription() {
    if (phase !== 'describing') return;
    const text = description.value.trim();
    if (!text) return;

    descriptionOut.textContent = text;
    descriptionBox.hidden = false;
    popup.hidden = true;
    phase = 'revealed';
    view.classList.add('is-finished');
    renderInto(0, 0, W - 1, H - 1);
    wctx.putImageData(fullImg, 0, 0);
    viewDirty = true;
    updateUI();
  }

  // ---------- pointer handling ----------

  function updatePointer(e) {
    if (!W || phase !== 'scanning' || loading) return;
    const rect = view.getBoundingClientRect();
    if (!rect.width || !rect.height) return;

    const nx = e.clientX - rect.left;
    const ny = e.clientY - rect.top;
    const now = performance.now();

    if (lastMove) {
      const dt = (now - lastMove) / 1000;
      if (dt > 0.001 && dt < 0.25) {
        const inst = Math.hypot(nx - lastX, ny - lastY) / dt;
        pointerSpeed += (inst - pointerSpeed) * 0.3;
      }
    }
    lastX = nx;
    lastY = ny;
    lastMove = now;

    px = Math.min(W, Math.max(0, nx * (W / rect.width)));
    py = Math.min(H, Math.max(0, ny * (H / rect.height)));
    inside = true;
    viewDirty = true;
  }

  view.addEventListener('pointerenter', updatePointer);
  view.addEventListener('pointermove', updatePointer);
  view.addEventListener('pointerleave', () => {
    if (!inside) return;
    inside = false;
    pointerSpeed = 0;
    motionBlur = 0;
    lastMove = 0;
    viewDirty = true;
  });

  // ---------- control events ----------

  startBtn.addEventListener('click', startRound);
  resetBtn.addEventListener('click', resetExposure);
  confirmBtn.addEventListener('click', confirmDescription);

  description.addEventListener('input', () => {
    confirmBtn.disabled = !description.value.trim();
  });

  description.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      confirmDescription();
    }
  });

  loadBtn.addEventListener('click', () => loadImage(urlInput.value));
  randomBtn.addEventListener('click', fetchRandomPainting);
  urlInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      loadImage(urlInput.value);
    }
  });

  timeLimitInput.addEventListener('input', () => {
    timeLimit = Number(timeLimitInput.value);
    timeLimitOut.textContent = timeLimit + ' s';
    if (phase === 'idle') {
      timeLeft = timeLimit;
      updateTimerText();
    }
  });

  holeInput.addEventListener('input', () => {
    holePct = Number(holeInput.value) / 100;
    holeOut.textContent = holeInput.value + '%';
    viewDirty = true;
  });

  speedInput.addEventListener('input', () => {
    speed = Number(speedInput.value);
    speedOut.textContent = speed.toFixed(1) + '×';
  });

  blurThresholdInput.addEventListener('input', () => {
    blurThreshold = Number(blurThresholdInput.value);
    blurThresholdOut.textContent = blurThreshold + ' px/s';
  });

  blurAmountInput.addEventListener('input', () => {
    blurAmount = Number(blurAmountInput.value);
    blurAmountOut.textContent = blurAmount + ' px';
  });

  window.addEventListener('resize', fitCanvas);

  // ---------- main loop ----------

  let lastTime = performance.now();

  function frame(now) {
    const dt = Math.min(0.05, Math.max(0, (now - lastTime) / 1000));
    lastTime = now;

    if (phase === 'scanning') {
      timeLeft -= dt;
      if (timeLeft <= 0) {
        timeLeft = 0;
        endScanning();
      } else {
        updateTimerText();
      }
    }

    if (W && phase === 'scanning' && inside && !loading) {
      // Speed decays while the pointer rests, so the blur fades back out.
      if (now - lastMove > 80) pointerSpeed *= Math.exp(-dt * 8);

      const ramp = Math.max(300, blurThreshold * 1.5);
      const fade = smoothstep(blurThreshold, blurThreshold + ramp, pointerSpeed);
      const targetBlur = blurAmount * fade;
      if (Math.abs(targetBlur - motionBlur) > 0.02) viewDirty = true;
      motionBlur += (targetBlur - motionBlur) * Math.min(1, dt * 14);

      const box = expose(dt);
      if (box) {
        renderInto(box[0], box[1], box[2], box[3]);
        wctx.putImageData(fullImg, 0, 0, box[0], box[1], box[2] - box[0] + 1, box[3] - box[1] + 1);
        viewDirty = true;
      }
    }

    if (viewDirty) {
      drawStage();
      viewDirty = false;
    }

    requestAnimationFrame(frame);
  }

  // ---------- start ----------

  setBusy(false);
  requestAnimationFrame(frame);
  fetchRandomPainting();
})();
