import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  AutoPickAnalyzer, AutoPickStore, analyzeImage, autoPickBursts, colorProxySize, colorSignature, primaryCaptures,
} from '../src/auto-pick.js';

function syntheticGray(width, height, { sharpFrom = 0 } = {}) {
  const pixels = new Uint8Array(width * height);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      // Checkerboard detail on the right part only; flat grey elsewhere.
      pixels[y * width + x] = x >= sharpFrom * width ? (((x >> 1) + (y >> 1)) % 2 ? 200 : 40) : 120;
    }
  }
  return pixels;
}

test('analyses sharpness of the face region, clipping, joints and person coverage', async () => {
  const workRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'lr-film-autopick-'));
  try {
    const analysis = await analyzeImage('synthetic.jpg', {
      workRoot,
      detect: async (_file, maskPath) => ({
        width: 1600, height: 1067,
        faces: [{ x: 0.6, y: 0.2, width: 0.15, height: 0.22, confidence: 0.97 }],
        bodies: [{ joints: { nose: { x: 0.67, y: 0.3, confidence: 0.9 } } }],
        personMaskPath: maskPath,
      }),
      gray: async (file, width, height) => {
        if (file.endsWith('-person.png')) {
          const mask = new Uint8Array(width * height);
          for (let y = 0; y < height; y += 1) for (let x = width / 2; x < width; x += 1) mask[y * width + x] = 255;
          return mask;
        }
        assert.deepEqual([width, height], [512, 341]);
        return syntheticGray(width, height, { sharpFrom: 0.5 });
      },
    });
    assert.equal(analysis.subject.kind, 'face');
    assert.ok(analysis.subject.sharpness > analysis.global.sharpness, 'face area is the detailed half');
    assert.equal(analysis.person.coverage, 0.5);
    assert.deepEqual(analysis.person.box, { x: 0.5, y: 0, width: 0.5, height: 1 });
    assert.match(analysis.global.pHash, /^[a-f0-9]{16}$/u);
    assert.equal(analysis.bodies[0].joints.nose.confidence, 0.9);
    assert.deepEqual(fs.readdirSync(workRoot), [], 'temporary mask removed');
  } finally {
    fs.rmSync(workRoot, { recursive: true, force: true });
  }
});

test('one photo per capture, RAW preferred, no videos', () => {
  const picked = primaryCaptures([
    { id: 'j1', captureGroupId: 'c1', mediaType: 'jpeg' }, { id: 'r1', captureGroupId: 'c1', mediaType: 'raw' },
    { id: 'v1', captureGroupId: 'c2', mediaType: 'video' }, { id: 'j3', captureGroupId: 'c3', mediaType: 'jpeg' },
  ]);
  assert.deepEqual(picked.map((photo) => photo.id), ['r1', 'j3']);
});

test('bursts split where consecutive frames stop looking alike', () => {
  const at = (second) => new Date(Date.UTC(2026, 10, 1, 10, 0, second)).toISOString();
  const photo = (id, second) => ({ id, captureGroupId: id, mediaType: 'raw', name: `${id}.ARW`, folder: 'shoot', cameraMake: 'Sony', cameraModel: 'ILCE-7CR', capturedAt: at(second), focalLength: 50 });
  const photos = [photo('a', 0), photo('b', 1), photo('c', 2), photo('d', 3)];
  const hashes = new Map([
    ['a', { global: { pHash: '0000000000000000' } }], ['b', { global: { pHash: '0000000000000001' } }],
    ['c', { global: { pHash: 'ffffffffffffffff' } }], ['d', { global: { pHash: 'fffffffffffffffe' } }],
  ]);
  assert.deepEqual(autoPickBursts(photos, hashes), [['a', 'b'], ['c', 'd']]);
});

test('the analyser does requested photos first, records failures, and stops when the Mac is busy', async () => {
  const store = new AutoPickStore();
  const items = ['n1', 'n2', 'n3', 'old'].map((id) => ({ id, captureGroupId: id, mediaType: 'raw', name: `${id}.ARW`, folder: id === 'old' ? '2020' : '2026' }));
  const catalog = {
    list: ({ offset = 0, limit }) => ({ photos: items.slice(offset, offset + limit), hasMore: offset + limit < items.length }),
    get: (id) => items.find((item) => item.id === id),
  };
  const order = [];
  let busy = false;
  const analyzer = new AutoPickAnalyzer({
    store, catalog, pauseMs: 0, batch: 2,
    canRun: async () => !busy,
    analyzeMedia: async (item) => {
      order.push(item.id);
      if (item.id === 'n2') throw new Error('decode failed');
      return { version: 1, global: { sharpness: 1 } };
    },
  });
  analyzer.prioritize(['old']);
  await analyzer.loop;
  assert.deepEqual(order, ['old', 'n1', 'n2', 'n3']);
  assert.deepEqual(store.count(), { analyzed: 4, failed: 1, colorPending: 3, eyesPending: 0 });
  assert.equal(store.getMany(['n2']).get('n2').error, 'decode failed');
  assert.equal(analyzer.libraryDone, true);

  busy = true;
  items.push({ id: 'new', captureGroupId: 'new', mediaType: 'raw', name: 'new.ARW', folder: '2026' });
  analyzer.rescan();
  await analyzer.loop;
  assert.equal(store.has('new'), false, 'waits while other work runs');
  busy = false;
  analyzer.kick();
  await analyzer.loop;
  assert.equal(store.has('new'), true);

  store.setEnabled(false);
  assert.equal(analyzer.kick(), false, 'switched off');
  store.close();
});

test('colour signature: clothing inside the person box under the face, background outside', () => {
  const [width, height] = colorProxySize(1600, 1067);
  assert.deepEqual([width, height], [64, 43]);
  const pixels = new Uint8Array(width * height * 3);
  const box = { x: 0.4, y: 0.1, width: 0.3, height: 0.9 };
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const nx = (x + 0.5) / width;
      const ny = (y + 0.5) / height;
      const inBox = nx >= box.x && nx <= box.x + box.width && ny >= box.y;
      // Red dress below the face, green park behind.
      const rgb = inBox ? (ny > 0.35 ? [200, 30, 30] : [220, 180, 160]) : [40, 150, 50];
      pixels.set(rgb, (y * width + x) * 3);
    }
  }
  const analysis = { faces: [{ x: 0.5, y: 0.12, width: 0.1, height: 0.15, confidence: 0.9 }], person: { coverage: 0.25, box } };
  const color = colorSignature(pixels, width, height, analysis);
  const top = (histogram) => histogram.indexOf(Math.max(...histogram));
  assert.equal(top(color.outfit), 0, 'red');
  assert.equal(top(color.scene), 4, 'green (120° is bin 4 of 30° bins)');
  assert.ok(Math.abs(color.scene.reduce((sum, value) => sum + value, 0) - 1) < 0.01);
  assert.equal(colorSignature(pixels, width, height, { faces: [], bodies: [] }).outfit, null, 'no person, no outfit');
});

test('photos analysed before colour existed get only the colour pass', async () => {
  const store = new AutoPickStore();
  store.save('old', { version: 1, global: { sharpness: 1 } });
  store.saveError('broken', 'decode failed');
  const items = [{ id: 'old', captureGroupId: 'old', mediaType: 'raw', name: 'old.ARW' }, { id: 'broken', captureGroupId: 'broken', mediaType: 'raw', name: 'b.ARW' }];
  const calls = [];
  const analyzer = new AutoPickAnalyzer({
    store, pauseMs: 0,
    catalog: { list: () => ({ photos: items, hasMore: false }), get: (id) => items.find((item) => item.id === id) },
    analyzeMedia: async (item) => { calls.push(`full:${item.id}`); return { version: 1 }; },
    analyzeColor: async (item, analysis) => {
      calls.push(`color:${item.id}:${analysis.global.sharpness}`);
      return { v: 1, scene: [1], outfit: null };
    },
  });
  analyzer.kick();
  await analyzer.loop;
  assert.deepEqual(calls, ['color:old:1'], 'no Vision re-run, failed photos left alone');
  assert.deepEqual(store.getMany(['old']).get('old').analysis, { version: 1, global: { sharpness: 1 }, color: { v: 1, scene: [1], outfit: null } });
  assert.equal(store.count().colorPending, 0);
  store.close();
});

test('faces analysed before head pose get one full pass; a failure is not retried', async () => {
  const store = new AutoPickStore();
  const face = { x: 0.4, y: 0.2, width: 0.1, height: 0.15, confidence: 0.9 };
  const color = { v: 1, scene: [1], outfit: null };
  store.save('faced', { version: 1, faces: [face], color });
  store.save('nobody', { version: 1, faces: [], color });
  store.save('broken', { version: 1, faces: [face], color });
  assert.equal(store.count().eyesPending, 2);
  const items = ['faced', 'nobody', 'broken'].map((id) => ({ id, captureGroupId: id, mediaType: 'raw', name: `${id}.ARW` }));
  const calls = [];
  const analyzer = new AutoPickAnalyzer({
    store, pauseMs: 0,
    catalog: { list: () => ({ photos: items, hasMore: false }), get: (id) => items.find((item) => item.id === id) },
    analyzeMedia: async (item) => {
      calls.push(item.id);
      if (item.id === 'broken') throw new Error('vision failed');
      return { version: 1, faces: [{ ...face, yaw: 4, pitch: 2, eyes: [{ dx: 0, dy: 0, open: 0.4 }] }], eyes: { v: 2, large: true }, color };
    },
    analyzeColor: async () => color,
  });
  analyzer.kick();
  await analyzer.loop;
  assert.deepEqual(calls, ['faced', 'broken'], 'photos without faces are left alone');
  assert.equal(store.getMany(['faced']).get('faced').analysis.faces[0].yaw, 4);
  assert.equal(store.getMany(['broken']).get('broken').analysis.eyes.error, 'vision failed');
  assert.equal(store.count().eyesPending, 0);
  store.close();
});

test('analysis keeps head pose and eyes from the Vision helper', async () => {
  const workRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'lr-film-autopick-eyes-'));
  try {
    const analysis = await analyzeImage('synthetic.jpg', {
      workRoot,
      detect: async () => ({
        width: 1600, height: 1067, bodies: [],
        faces: [{ x: 0.6, y: 0.2, width: 0.15, height: 0.22, confidence: 0.97, yaw: -11.123456, pitch: 5.8, roll: 1, eyes: [{ dx: 0.03, dy: -0.29, open: 0.66 }] }],
      }),
      gray: async (_file, width, height) => syntheticGray(width, height),
    });
    assert.equal(analysis.faces[0].yaw, -11.1235);
    assert.deepEqual(analysis.faces[0].eyes, [{ dx: 0.03, dy: -0.29, open: 0.66 }]);
    assert.deepEqual(analysis.eyes, { v: 2, large: false });
  } finally {
    fs.rmSync(workRoot, { recursive: true, force: true });
  }
});

test('the detector output keeps head pose and eyes through normalisation', async () => {
  const { normalizeFaces } = await import('../src/portrait-smoothing.js');
  const [face] = normalizeFaces([{ x: 0.1, y: 0.1, width: 0.2, height: 0.2, confidence: 0.9, yaw: -11.1, pitch: 5.8, roll: 0,
    eyes: [{ dx: 0.03, dy: -0.29, open: 0.66 }, { dx: 'x', dy: 0, open: 0 }] }]);
  assert.deepEqual(face, { x: 0.1, y: 0.1, width: 0.2, height: 0.2, confidence: 0.9, yaw: -11.1, pitch: 5.8, roll: 0,
    eyes: [{ dx: 0.03, dy: -0.29, open: 0.66 }] });
  assert.deepEqual(Object.keys(normalizeFaces([{ x: 0.1, y: 0.1, width: 0.2, height: 0.2, yaw: null }])[0]),
    ['x', 'y', 'width', 'height', 'confidence'], 'old detector output is unchanged');
});

test('faces are measured again on the larger image; photos without faces skip it', async () => {
  const workRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'lr-film-autopick-large-'));
  try {
    const calls = [];
    const face = { x: 0.6, y: 0.2, width: 0.15, height: 0.22, confidence: 0.97 };
    const detect = async (_file, maskPath, eyesPath = null) => {
      calls.push(eyesPath ? 'large' : 'small');
      return { width: 1600, height: 1067, bodies: [], faces: [{ ...face, yaw: eyesPath ? 3 : 20, eyes: [{ dx: 0, dy: -0.3, open: 0.33 }] }] };
    };
    const eyesImage = async (task) => task('/tmp/eyes-4000.jpg');
    const analysis = await analyzeImage('synthetic.jpg', { workRoot, detect, eyesImage, gray: async (_f, w, h) => syntheticGray(w, h) });
    assert.deepEqual(calls, ['small', 'large']);
    assert.equal(analysis.faces[0].yaw, 3, 'pose from the large image');
    assert.deepEqual(analysis.eyes, { v: 2, large: true });

    calls.length = 0;
    const empty = await analyzeImage('synthetic.jpg', {
      workRoot, eyesImage, gray: async (_f, w, h) => syntheticGray(w, h),
      detect: async (_file, _mask, eyesPath = null) => { calls.push(eyesPath ? 'large' : 'small'); return { width: 1600, height: 1067, bodies: [], faces: [] }; },
    });
    assert.deepEqual(calls, ['small'], 'no large image without a face');
    assert.deepEqual(empty.eyes, { v: 2, large: false });

    const failing = await analyzeImage('synthetic.jpg', {
      workRoot, detect, gray: async (_f, w, h) => syntheticGray(w, h),
      eyesImage: async () => { throw new Error('no JpgFromRaw'); },
    });
    assert.equal(failing.faces[0].yaw, 20, 'keeps the small-image measurement');
    assert.deepEqual(failing.eyes, { v: 2, large: false });
  } finally {
    fs.rmSync(workRoot, { recursive: true, force: true });
  }
});
