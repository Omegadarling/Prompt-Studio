import test from 'node:test';
import assert from 'node:assert/strict';
import { PROJECT_FILE_TYPE, PROJECT_SCHEMA_VERSION, MAX_PROJECT_BYTES, parseProject, validateProject } from '../projects.mjs';

function fixture() {
  return {
    type: PROJECT_FILE_TYPE, schemaVersion: PROJECT_SCHEMA_VERSION, appVersion: '1.7.0', name: 'Fern scene',
    fields: {
      rewriteInstructions: '  Add a slow camera push-in.\nKeep the ending.  ',
      prompt: '  A robot waters a fern.\nThen it smiles.  ', mode: 't2v', duration: '', outputFormat: 'h3', frameUse: 'layout', targetModel: 'pixverse', timing: 'natural',
      secondsPerChunk: '9.125', chunkCount: '', creativity: 'fluff', audio: 'silent', music: 'none',
      exactText: 'Ready.\n Keep spaces. ', assetNewType: 'video',
    },
    previousH3Mode: 'l2v',
    assets: [
      { id: 'asset-9', type: 'picture', description: '  Opening pose.\nKeep the fern. ', frame: { start: '2.5', cut: true } },
      { id: 'asset-12', type: 'video', description: '' },
    ],
    characterVoices: [
      { id: 'character-4', name: 'Mira', presetId: 'nora', description: '  Custom warm voice.  ' },
      { id: 'character-7', name: '', presetId: '', description: '' },
    ],
    review: { required: true, changes: ['Picture 2 → Picture 1'] },
    result: {
      duration: null, timing: null, creativity: null,
      output: '[chunk 1]\n  Edited script.\n', sharedContinuity: '  Keep shared wording.\n',
      outputFormat: 'storyboard', mode: 'reference', storyboardSettings: { secondsPerChunk: 9.125, chunkCount: 6 },
      report: '  Original report.\n', formats: { model: 'seedance', edits: [{ model: 'happywan', texts: [' My own wording.\n', ''] }] },
      frames: [{ id: 'asset-9', start: 0, cut: false, description: 'Opening.' }, { id: 'asset-30', start: 4.125, cut: true, description: '' }], frameUse: 'exact',
    },
    media: [{
      assetId: 'asset-9', name: 'Fern picture.png', mimeType: 'image/png', lastModified: 12345,
      data: Buffer.from([0, 1, 2, 253, 254, 255]).toString('base64'), proposal: 'Possible replacement.',
      warnings: 'Review against the picture.', error: false, status: 'Description ready.', edited: true,
    }],
    suggestions: {
      assets: [{ type: 'audio', description: 'Quiet water.' }, { type: 'picture', description: '' }],
      mode: 'reference', base: '[["asset-9","picture"],["asset-12","video"]]',
    },
  };
}

test('project round trip retains inactive cards, incomplete drafts, separate outputs and exact whitespace', () => {
  const raw = fixture();
  const restored = parseProject('\uFEFF' + JSON.stringify(raw, null, 2));
  assert.deepEqual(restored, raw);
  assert.equal(restored.fields.duration, '');
  assert.equal(restored.fields.chunkCount, '');
  assert.equal(restored.result.outputFormat, 'storyboard');
  assert.equal(restored.fields.outputFormat, 'h3');
  assert.deepEqual(Buffer.from(restored.media[0].data, 'base64'), Buffer.from([0, 1, 2, 253, 254, 255]));
});

test('Literal project drafts preserve exact source and inactive rewrite instructions on export and import', () => {
  const raw = fixture();
  raw.fields.creativity = 'literal';
  raw.fields.prompt = '  First action.\r\n\r\nSecond action.\t  ';
  raw.result.creativity = 'faithful';
  const restored = parseProject(JSON.stringify(raw));
  assert.deepEqual(restored.fields, raw.fields);
  assert.equal(restored.result.creativity, 'faithful', 'A prior generated result retains its own mode');
  assert.deepEqual(parseProject(JSON.stringify(restored)), restored);
});

test('saved result creativity round trips independently of the next generation mode', () => {
  for (const creativity of ['literal', 'faithful', 'enrich', 'fluff', null]) {
    const raw = fixture();
    raw.result.creativity = creativity;
    raw.fields.creativity = creativity === 'literal' ? 'fluff' : 'literal';
    const restored = parseProject(JSON.stringify(raw));
    assert.equal(restored.result.creativity, creativity);
    assert.equal(restored.fields.creativity, raw.fields.creativity);
    assert.equal(restored.result.output, raw.result.output);
    assert.equal(restored.schemaVersion, 1);
  }
  const legacy = fixture();
  legacy.fields.creativity = 'literal';
  delete legacy.result.creativity;
  const restored = parseProject(JSON.stringify(legacy));
  assert.equal(restored.result.creativity, null, 'Legacy output must not inherit the new draft mode');
  const { creativity, ...oldResult } = restored.result;
  assert.deepEqual(oldResult, legacy.result);
});

test('saved result creativity rejects unknown modes and invalid types', () => {
  for (const creativity of ['', 'Literal', ' literal ', 'automatic', 0, false, {}, []]) {
    const raw = fixture();
    raw.result.creativity = creativity;
    assert.throws(() => validateProject(raw), /saved creative freedom/);
  }
});

test('validation produces detached known fields and drops connection secrets, URLs and extra metadata', () => {
  const raw = fixture();
  raw.connection = { apiKey: 'DO_NOT_EXPORT', url: 'http://private.invalid' };
  raw.fields.provider = 'secret-provider';
  raw.assets[0].url = 'https://untrusted.invalid';
  raw.media[0].url = 'javascript:alert(1)';
  raw.characterVoices[0].unknown = true;
  const clean = validateProject(raw);
  assert.equal(JSON.stringify(clean).includes('DO_NOT_EXPORT'), false);
  assert.equal(JSON.stringify(clean).includes('untrusted'), false);
  assert.equal(JSON.stringify(clean).includes('javascript:'), false);
  clean.assets[0].description = 'Edited after open';
  clean.fields.prompt = 'Another scene';
  assert.notEqual(clean.assets[0].description, raw.assets[0].description);
  assert.notEqual(clean.fields.prompt, raw.fields.prompt);
});

test('draft persistence permits aggregate card and voice text above generation limits', () => {
  const raw = fixture();
  raw.media = [];
  raw.assets = Array.from({ length: 24 }, (_, i) => ({ id: 'asset-' + i, type: 'picture', description: 'x'.repeat(6000) }));
  raw.characterVoices = Array.from({ length: 16 }, (_, i) => ({ id: 'character-' + i, name: '', presetId: '', description: 'x'.repeat(1000) }));
  assert.equal(validateProject(raw).assets.length, 24);
  assert.equal(validateProject(raw).characterVoices.length, 16);
});

test('parser rejects malformed, unrelated, unsupported and incomplete project files clearly', () => {
  assert.throws(() => parseProject('{'), /not a readable Prompt Studio project/);
  assert.throws(() => parseProject('null'), /invalid project document/);
  assert.throws(() => parseProject('[]'), /invalid project document/);
  assert.throws(() => parseProject('{"type":"another-app"}'), /Choose a Prompt Studio/);
  const future = fixture(); future.schemaVersion = 2;
  assert.throws(() => parseProject(JSON.stringify(future)), /unsupported file version/);
  const missing = fixture(); delete missing.result;
  assert.throws(() => validateProject(missing), /invalid saved result/);
});

test('project validation rejects bad field types, enumerations, IDs and bounds without normalization', () => {
  const cases = [
    [raw => { raw.fields.mode = 'prototype'; }, /generation mode/],
    [raw => { raw.fields.duration = 5; }, /duration/],
    [raw => { raw.fields.duration = 'five'; }, /duration/],
    [raw => { raw.fields.prompt = 'x'.repeat(16001); }, /brief/],
    [raw => { raw.name = 'x'.repeat(121); }, /project name/],
    [raw => { raw.assets[1].id = raw.assets[0].id; }, /duplicate reference/],
    [raw => { raw.assets[0].id = '../x'; }, /reference card identifiers/],
    [raw => { raw.characterVoices[1].id = raw.characterVoices[0].id; }, /duplicate character/],
    [raw => { raw.characterVoices[0].presetId = 'not-a-preset'; }, /voice preset/],
    [raw => { raw.review.required = 'true'; }, /review flag/],
    [raw => { raw.result.storyboardSettings.chunkCount = 2.5; }, /storyboard settings/],
    [raw => { raw.result.storyboardSettings.secondsPerChunk = Infinity; }, /storyboard settings/],
    [raw => { raw.suggestions.assets[0].type = 'iframe'; }, /suggested asset type/],
    [raw => { raw.result.output = '\u0000'; }, /output draft/],
  ];
  for (const [change, expected] of cases) {
    const raw = fixture(); change(raw);
    assert.throws(() => validateProject(raw), expected);
  }
});

test('media must belong to a unique existing card and use a compatible safe MIME type', () => {
  for (const [change, expected] of [
    [raw => { raw.media[0].assetId = 'absent'; }, /without a matching reference/],
    [raw => { raw.media.push({ ...raw.media[0] }); }, /duplicate media/],
    [raw => { raw.media[0].mimeType = 'image/svg+xml'; }, /unsupported media/],
    [raw => { raw.media[0].mimeType = 'video/mp4'; }, /does not match/],
    [raw => { raw.media[0].mimeType = 'text/html'; }, /unsupported media/],
    [raw => { raw.media[0].lastModified = -1; }, /file dates/],
  ]) {
    const raw = fixture(); change(raw);
    assert.throws(() => validateProject(raw), expected);
  }
  const video = fixture();
  video.media[0].assetId = 'asset-12'; video.media[0].mimeType = 'video/x-matroska';
  assert.equal(validateProject(video).media[0].mimeType, 'video/x-matroska');
});

test('damaged and noncanonical base64 cannot become a partially restored attachment', () => {
  for (const data of ['', '====', 'AA=', 'A A=', 'AA=A', 'data:image/png;base64,AA==', 'AB==', 'AAB=']) {
    const raw = fixture(); raw.media[0].data = data;
    assert.throws(() => validateProject(raw), /media/);
  }
  for (const data of ['AA==', 'AAA=', 'AAAA']) {
    const raw = fixture(); raw.media[0].data = data;
    assert.equal(validateProject(raw).media[0].data, data);
  }
});

test('an oversized attachment is rejected before decoding', () => {
  const raw = fixture();
  raw.media[0].data = 'A'.repeat(Math.ceil((10 * 1024 * 1024 + 4) / 3) * 4);
  assert.throws(() => validateProject(raw), /oversized media/);
});

test('video attachments above 24 MiB round trip within the total project budget while audio stays bounded', () => {
  const raw = fixture();
  raw.media[0].assetId = 'asset-12';
  raw.media[0].mimeType = 'video/mp4';
  raw.media[0].data = 'A'.repeat(4 * Math.ceil(25 * 1024 * 1024 / 3));
  const restored = parseProject(JSON.stringify(raw));
  assert.equal(restored.media[0].data.length, raw.media[0].data.length);
  assert.equal(restored.media[0].data, raw.media[0].data);
  raw.assets[1].type = 'audio';
  raw.media[0].mimeType = 'audio/wav';
  assert.throws(() => validateProject(raw), /audio under 24 MiB/);
});

test('project file byte bound is enforced before parsing JSON', () => {
  assert.equal(MAX_PROJECT_BYTES, 128 * 1024 * 1024);
  assert.throws(() => parseProject(' '.repeat(MAX_PROJECT_BYTES + 1)), /under 128 MiB/);
  // A multibyte file can exceed the byte budget even below the JS string limit.
  assert.throws(() => parseProject('é'.repeat(MAX_PROJECT_BYTES / 2 + 1)), /under 128 MiB/);
});


test('legacy project files default missing rewrite instructions without changing the schema version', () => {
  const oldProject = fixture();
  delete oldProject.fields.rewriteInstructions;
  const restored = parseProject(JSON.stringify(oldProject));
  assert.equal(restored.schemaVersion, 1);
  assert.equal(restored.fields.rewriteInstructions, '');
  const { rewriteInstructions, ...legacyFields } = restored.fields;
  assert.deepEqual(legacyFields, oldProject.fields);
});

test('storyboard frames are checked, and projects without them still open', () => {
  const old = fixture(); delete old.fields.frameUse; delete old.assets[0].frame; delete old.result.frames; delete old.result.frameUse;
  const restored = parseProject(JSON.stringify(old)); assert.equal(restored.fields.frameUse, 'exact'); assert.equal(restored.result.frames, null); assert.equal('frame' in restored.assets[0], false);
  const frames = fixture(); frames.fields.mode = 'frames'; frames.previousH3Mode = 'frames'; assert.equal(validateProject(frames).fields.mode, 'frames');
  const bad = change => { const raw = fixture(); change(raw); assert.throws(() => validateProject(raw), /storyboard/i); };
  bad(raw => { raw.assets[1].frame = { start: '', cut: false }; }); bad(raw => { raw.assets[0].frame.start = 'soon'; }); bad(raw => { raw.assets[0].frame.cut = 'yes'; }); bad(raw => { raw.assets[0].frame = null; });
  bad(raw => { raw.fields.frameUse = 'trace'; }); bad(raw => { raw.result.frames[1].start = 0; }); bad(raw => { raw.result.frames[0].id = '<b>'; }); bad(raw => { raw.result.frames = 'x'; });
});

test('projects from before the other video models open as what they were', () => {
  for (const outputFormat of ['h3', 'storyboard']) {
    const raw = fixture(); raw.fields.outputFormat = outputFormat; delete raw.fields.targetModel; delete raw.result.formats;
    const restored = parseProject(JSON.stringify(raw));
    assert.equal(restored.fields.targetModel, outputFormat); assert.deepEqual(restored.result.formats, { model: 'h3', edits: [] });
  }
});

test('unknown video models and malformed edited versions are refused', () => {
  const bad = change => { const raw = fixture(); change(raw); assert.throws(() => validateProject(raw), /video model|model version|edited/i); };
  bad(raw => { raw.fields.targetModel = 'sora'; }); bad(raw => { raw.result.formats.model = 'storyboard'; }); bad(raw => { raw.result.formats.edits[0].model = 'sora'; });
  bad(raw => { raw.result.formats.edits.push(raw.result.formats.edits[0]); }); bad(raw => { raw.result.formats.edits[0].texts = 'text'; }); bad(raw => { raw.result.formats.edits[0].texts = ['x'.repeat(100001)]; });
});

test('saved rewrite instructions retain exact text and reject invalid types and excess length', () => {
  const raw = fixture();
  assert.equal(validateProject(raw).fields.rewriteInstructions, raw.fields.rewriteInstructions);
  raw.fields.rewriteInstructions = 'x'.repeat(6000);
  assert.equal(validateProject(raw).fields.rewriteInstructions.length, 6000);
  for (const value of [null, 7, {}, [], 'x'.repeat(6001), 'bad\0text']) {
    raw.fields.rewriteInstructions = value;
    assert.throws(() => validateProject(raw), /rewrite instructions/);
  }
});

test('saved output duration stays independent of next draft settings and older projects remain readable', () => {
  const raw = fixture();
  raw.result.duration = 5;
  raw.fields.duration = '12';
  const restored = parseProject(JSON.stringify(raw));
  assert.equal(restored.result.duration, 5);
  assert.equal(restored.fields.duration, '12');
  delete raw.result.duration;
  assert.equal(validateProject(raw).result.duration, null);
  for (const invalid of ['5', 0, -1, Infinity, NaN, 601, {}, []]) {
    raw.result.duration = invalid;
    assert.throws(() => validateProject(raw), /saved output duration/);
  }
});

test('saved output timing roundtrips independently of the next draft timing', () => {
  for (const timing of ['natural', 'cued', null]) {
    const raw = fixture();
    raw.result.timing = timing;
    raw.fields.timing = timing === 'natural' ? 'cued' : 'natural';
    const restored = parseProject(JSON.stringify(raw));
    assert.equal(restored.result.timing, timing);
    assert.equal(restored.fields.timing, raw.fields.timing);
    assert.equal(restored.schemaVersion, 1);
  }
});

test('legacy projects leave saved output timing unknown without borrowing the next draft timing', () => {
  const raw = fixture();
  delete raw.result.timing;
  const restored = parseProject(JSON.stringify(raw));
  assert.equal(restored.schemaVersion, 1);
  assert.equal(restored.result.timing, null);
  assert.equal(restored.fields.timing, 'natural');
  const { timing, ...legacyResult } = restored.result;
  assert.deepEqual(legacyResult, raw.result);
});

test('saved output timing rejects unsupported values and invalid types', () => {
  for (const timing of ['', 'automatic', 'Natural', ' cued ', 0, false, {}, []]) {
    const raw = fixture();
    raw.result.timing = timing;
    assert.throws(() => validateProject(raw), /saved output timing/);
  }
});
