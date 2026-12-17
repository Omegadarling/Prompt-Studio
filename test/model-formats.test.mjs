import test from 'node:test';
import assert from 'node:assert/strict';
import { formatForModel, videoModel, VIDEO_MODELS } from '../model-formats.mjs';

const h3 = (body, { sound = 'Quiet room tone.', music = 'N/A', before = '' } = {}) => `${before}integrated_multimodal_description:\n${body}\n\noverall_soundscape:\n${sound}\n\nnon_diegetic_music:\n${music}`;
const reference = (definitions, body, { retention = '', summary = 'A scene.', sound = 'Wind.', music = 'N/A' } = {}) => `subject_definitions:\n${definitions}\n\nsummary:\n[reference generation] ${summary}\n\nretention_analysis:\n${retention}\n\ndetailed_description:\n${body}\n\noverall_soundscape:\n${sound}\n\nnon_diegetic_music:\n${music}`;
const text = (id, script, options) => formatForModel(id, script, options).parts.map(part => part.text).join('\n=====\n');
const others = ['happywan', 'pixverse', 'seedance', 'magi'];
const picture = { type: 'picture', description: 'A reference.' };

const scene = h3('[Shot 1] Mira stands at a dark door in the rain. From 0 to 3 seconds, Mira knocks three times. From 1 to 2.5 seconds, Mira (S1) says with synchronized mouth movement, <d>[English] Hello? Is "anyone" in?</d> From 3 to 5 seconds, a light comes on. [Shot 2] At 00:05.000, the camera cuts inside. From 5 to 8 seconds, Captain Hale opens the door. At 9 seconds, a clock strikes. No subtitles. Keep the lamp lit.', { sound: 'Steady rain and distant thunder.', music: 'A quiet cello.' });

test('the script itself is returned untouched for MiniMax H3', () => {
  assert.deepEqual(formatForModel('h3', scene, { duration: 10 }).parts, [{ text: scene, start: 0, end: 10, seconds: 10 }]);
  assert.deepEqual(VIDEO_MODELS.map(model => model.id), ['h3', 'happywan', 'pixverse', 'seedance', 'magi']);
  assert.throws(() => formatForModel('sora', scene), /Choose one of the listed/); assert.throws(() => formatForModel('seedance', '  '), /Generate or paste/);
  assert.throws(() => formatForModel('seedance', 'overall_soundscape:\nWind.'), /main description is missing/);
});

test('HappyWan gets an overview, an overall setup and timed shots', () => {
  assert.equal(text('happywan', scene, { duration: 10 }), `A 10-second video in 2 connected shots.

Overall Setup
Directives: Ambience: {Steady rain and distant thunder}. Music: A quiet cello. All dialogue is in English. No subtitles.

Shot 1 (0:00–0:05): Mira stands at a dark door in the rain.
0–3s: Mira knocks three times. From 1 to 2.5s, Mira says, "Hello? Is 'anyone' in?"
3–5s: A light comes on.

Shot 2 (0:05–0:10): The camera cuts inside. Keep the lamp lit.
5–8s: Captain Hale opens the door.
8–9s: The shot holds on this moment.
9–10s: A clock strikes.`);
});

test('PixVerse gets a concept, timed beats, sound, then what to leave out', () => {
  assert.equal(text('pixverse', scene, { duration: 10 }), `A 10-second video in 2 connected shots.

Shot 1, 0–5 s: Mira stands at a dark door in the rain.
0–3 s: Mira knocks three times. [1–2.5s] Mira says in natural English: "Hello? Is 'anyone' in?"
3–5 s: A light comes on.
Shot 2, 5–10 s: The camera cuts inside. Keep the lamp lit.
5–8 s: Captain Hale opens the door.
8–9 s: The shot holds on this moment.
9–10 s: A clock strikes.

Sound: Steady rain and distant thunder. Music: A quiet cello.
No subtitles or captions.`);
});

test('Seedance gets whole seconds, lines that stay off the screen, and what holds throughout', () => {
  assert.equal(text('seedance', scene, { duration: 10 }), `A 10-second video in 2 connected shots.

Shot 1 (0s-5s): Mira stands at a dark door in the rain.
0s-3s: Mira knocks three times. At the 1-second mark, Mira’s line: "Hello? Is 'anyone' in?"
3s-5s: A light comes on.
Shot 2 (5s-10s): The camera cuts inside. Keep the lamp lit.
5s-8s: Captain Hale opens the door.
8s-9s: The shot holds on this moment.
9s-10s: A clock strikes.

Ambient sound: Steady rain and distant thunder. Music: A quiet cello. No subtitles.`);
});

test('Magi-2 gets plain prose: shots and cuts first, timed beats, then one Audio line', () => {
  const two = scene.replace('Captain Hale opens the door.', 'Captain Hale (S2) says, <d>[English] Who is it?</d>');
  assert.equal(text('magi', two, { duration: 10 }), `A 10-second video in 2 shots, with a hard cut at 5 seconds.

Shot 1, 0–5 s: Mira stands at a dark door in the rain.
0–3 s: Mira knocks three times. From 1 to 2.5 s, Mira says in English: "Hello? Is 'anyone' in?"
3–5 s: A light comes on.
Shot 2, 5–10 s: The camera cuts inside. Keep the lamp lit.
5–8 s: Captain Hale says in English: "Who is it?"
8–9 s: The shot holds on this moment.
9–10 s: A clock strikes.

Audio: Steady rain and distant thunder. Music: A quiet cello. Only one person speaks at a time. No subtitles.`);
  assert.equal(text('magi', h3('[Shot 1] A fox sleeps.', { sound: 'N/A' })), 'A 5-second video in one continuous shot with no cuts.\n\n0–5 s: A fox sleeps.\n\nNo music, no ambient sound, no voices.');
  assert.match(text('magi', h3('[Shot 1] A fox sleeps.', { sound: 'A crowd murmurs.' })), /Audio: A crowd murmurs\. No music\.$/);
  assert.match(text('magi', h3('[Shot 1] A fox sleeps.'), { duration: 8 }), /^An 8-second video/);
});

test('Magi-2 takes exact frames as frame images, apart from its references', () => {
  const both = h3('[Shot 1] A flower is closed. From 0 to 8 seconds, it opens into <Picture 2>.', { before: 'How the reference pictures align with the target video — Picture 1 (from Shot 1) aligns with the 0.00-second mark of the target video; Picture 2 (from Shot 1) aligns with the 8.00-second mark of the target video.\n\n' });
  const result = formatForModel('magi', both, { duration: 8, assets: [picture, picture] });
  assert.match(result.parts[0].text, /The video starts exactly on the supplied first frame\.\nIt ends exactly on the supplied last frame\.\n\nA flower is closed\.\n0–8 s: It opens into the last frame\./); assert.doesNotMatch(result.parts[0].text, /Image/);
  assert.equal(result.notes.at(-1), 'Give Picture 1 and Picture 2 to Magi-2 as its first and last frames, not as references.'); assert.deepEqual(result.warnings, []);
  assert.match(formatForModel('magi', both, { duration: 8, assets: [picture, picture, picture] }).warnings[0], /cannot take first or last frames and references in the same video\. Leave out the frames or Picture 3\./);
  assert.match(formatForModel('magi', scene, { duration: 10, assets: Array(11).fill(picture) }).warnings.join(' '), /takes up to 10 images, and this scene has 11/);
});

test('references become each model’s own tags, with who they are and what to take from them', () => {
  const script = reference('<Subject 1> is the courier robot identity from <Picture 1>; exclude that image\'s background and pose.\n<Subject 2> is the spacious station from <Picture 2>, featuring brass arches; exclude any people from that image.\n<Subject 3> is Hale. A tall man in a yellow coat. Reference sources: <Picture 3>, <Picture 4>. Speaking voice: A low, warm baritone.',
    'Soft 3D animation. [Shot 1] The <Subject 1> waits in <Subject 2>. From 0 to 4 seconds, <Subject 1> looks up. From 4 to 8 seconds, <Subject 3>, Hale (S1) (speaking voice: A low, warm baritone.) says gently, <d>[French] Bonjour.</d>',
    { retention: '<Subject 1> (appears in [Shot 1]): fully_preserved - kept.\n<Subject 2> (appears in [Shot 1]): partially_preserved - layout kept.\n<Subject 3> (appears in [Shot 1]): weak_reference - mood only.', summary: 'The target video places <Subject 1> in <Subject 2>.' });
  const options = { duration: 8, assets: [picture, picture, picture, picture] };
  const wan = text('happywan', script, options);
  for (const line of ['The video places the courier robot in the spacious station.', '- The courier robot. Use @Image1 for the courier robot, exactly as shown; ignore its background and pose.', '- The spacious station featuring brass arches. Use @Image2 for the main features of the spacious station; ignore any people.',
    '- Hale, a tall man in a yellow coat. Use @Image3 and @Image4 as loose inspiration for Hale. Voice: A low, warm baritone.', 'Aesthetics: Soft 3D animation.', 'All dialogue is in French.', 'The courier robot waits in the spacious station.', '4–8s: Hale says gently, "Bonjour."']) assert.ok(wan.includes(line), `${line}\n---\n${wan}`);
  const magi = text('magi', script, options); assert.match(magi, /The courier robot\. Use Image 1 for the courier robot, exactly as shown; ignore its background and pose\./); assert.match(magi, /Hale’s voice: A low, warm baritone\./); assert.match(magi, /4–8 s: Hale says gently in French: "Bonjour\."/);
  assert.equal(formatForModel('magi', script, options).notes.at(-1), 'Upload your references in this order: Image 1, Image 2, Image 3, Image 4.');
  const verse = text('pixverse', script, options); assert.match(verse, /Use @image1 for the courier robot/); assert.match(verse, /4–8 s: Hale says gently in natural French: "Bonjour\."/);
  const dance = text('seedance', script, options);
  assert.match(dance, /^@Image1 is the courier robot; keep this look exactly, and ignore its background and pose\.\n@Image2 is the spacious station featuring brass arches; keep the main features, and ignore any people\.\n@Image3 \(with @Image4\) is Hale, a tall man in a yellow coat; use it as loose inspiration\.\nHale’s voice: A low, warm baritone\./);
  assert.match(dance, /4s-8s: Hale’s line \(gently\): "Bonjour\."/);
  assert.deepEqual(formatForModel('seedance', script, options).notes.at(-1), 'Upload your references in this order: @Image1, @Image2, @Image3, @Image4.');
  assert.match(formatForModel('pixverse', script, { ...options, assets: [...options.assets, picture, { type: 'audio', description: 'A voice.' }] }).warnings[0], /never mentions Picture 5 and Audio 1, so this prompt does not use them/);
});

test('subjects are named from every way a script introduces them, and never share a name', () => {
  const named = definition => text('seedance', reference(definition, 'Style. [Shot 1] <Subject 1> waits. From 0 to 5 seconds, <Subject 1> turns.'), { duration: 5 }).split('\n').find(line => /0s-5s/.test(line));
  for (const [definition, expected] of [['<Subject 1> is Rook. A small red robot.', 'Rook'], ['<Subject 1> Mira: A small red robot.', 'Mira'], ['<Subject 1> is the small red robot from <Picture 1>.', 'The small red robot'], ['<Subject 1> is the person\'s identity from <Picture 1>; exclude that image\'s pose.', 'The person'],
    ['<Subject 1> is a weathered fisherman who wears a patched coat and has spent forty years at sea.', 'A weathered fisherman'], ['<Subject 1> is something described at very great length without ever once pausing for a name or a comma at all.', 'Subject 1']]) assert.equal(named(definition), `0s-5s: ${expected} waits. ${expected} turns.`, definition);
  const twins = text('happywan', reference('<Subject 1> is the robot from <Picture 1>.\n<Subject 2> is the robot from <Picture 2>.', 'Style. [Shot 1] <Subject 1> faces <Subject 2>.'), { duration: 5 });
  assert.match(twins, /The robot faces Subject 2\./);
});

test('first and last frames are stated as exact frames', () => {
  const opens = h3('[Shot 1] A boat floats. From 0 to 5 seconds, it drifts.', { before: 'For the target video, at 0.00 seconds into the target video, <Picture 1> (from [Shot 1]) is fully referenced.\n\n' });
  const both = h3('[Shot 1] A flower is closed. From 0 to 8 seconds, it opens.', { before: 'How the reference pictures align with the target video — Picture 1 (from Shot 1) aligns with the 0.00-second mark of the target video; Picture 2 (from Shot 1) aligns with the 8.00-second mark of the target video.\n\n' });
  const ends = h3('[Shot 1] A fox walks. From 0 to 5 seconds, it sits.', { before: 'How the reference pictures align with the target video — <Picture 1> (from [Shot 1]) aligns with the 5.00-second mark of the target video.\n\n' });
  assert.match(text('happywan', opens, { duration: 5 }), /Reference assets: Open on @Image1 as the exact first frame\.\n/);
  assert.match(text('pixverse', both, { duration: 8 }), /Open on @image1 as the exact first frame\.\nEnd on @image2 as the exact last frame\./);
  assert.match(text('seedance', ends, { duration: 5 }), /^End on @Image1 as the exact last frame\./); assert.doesNotMatch(text('seedance', ends, { duration: 5 }), /first frame/);
});

test('silence and music are always settled, because these models add sound on their own', () => {
  const quiet = h3('[Shot 1] A fox sleeps. No music is present.', { sound: 'N/A' });
  assert.match(text('happywan', quiet), /Directives: No ambient sound\. No background music\.$/m); assert.match(text('pixverse', quiet), /No music and no ambient sound\.$/); assert.match(text('seedance', quiet), /No BGM and no sound effects\.$/);
  const ambient = h3('[Shot 1] A fox sleeps.');
  assert.match(text('seedance', ambient), /Ambient sound: Quiet room tone\. No BGM; generate only environmental sounds and action sounds\.$/); assert.match(text('pixverse', ambient), /Sound: Quiet room tone\.\nNo music\.$/);
  assert.match(text('happywan', h3('[Shot 1] Mira waits. From 0 to 5 seconds, Mira (S1) says <d>[English] Go.</d> Show English subtitles at the bottom.')), /(?!.*No subtitles)/);
  assert.doesNotMatch(text('happywan', h3('[Shot 1] Mira waits. From 0 to 5 seconds, Mira (S1) says <d>[English] Go.</d> Show English subtitles at the bottom.')), /No subtitles/);
});

test('speech keeps its words, speaker and delivery, and names languages when they matter', () => {
  const say = (body, id) => text(id, h3(`[Shot 1] A room. ${body}`), { duration: 5 }).split('\n').find(line => /^0/.test(line)).replace(/^0\S*\s?s?:?\s(?:A room\. )?/, '');
  const two = 'From 0 to 2 seconds, Ana (S1) whispers, <d>[Spanish] Vamos.</d> From 2 to 5 seconds, Ben (S2) says with synchronized mouth movement, <d>[English] Now?</d>';
  assert.equal(say(two, 'happywan'), 'Ana whispers in Spanish, "Vamos."'); assert.equal(say(two, 'seedance'), 'Ana’s line (in Spanish, whispers): "Vamos."');
  assert.equal(say('From 0 to 5 seconds, Mira (S1) calm and clear, <d>[English] Ready.</d>.', 'pixverse'), 'Mira says, calm and clear, in natural English: "Ready."');
  assert.equal(say('From 0 to 5 seconds, the robot (S1) pauses and says, <d>[English] Grow <scenetrans>well.</d>', 'seedance'), 'The robot’s line (pauses): "Grow well."');
});

test('what holds for the whole shot is said once instead of being given a time', () => {
  const script = h3('[Shot 1] A boat floats. The boat drifts right. The camera tracks it throughout the shot. Preserve the paper texture. No people appear. No music plays.');
  assert.match(text('seedance', script), /0s-5s: A boat floats\. The boat drifts right\.\n\nThroughout: The camera tracks it throughout the shot\. Preserve the paper texture\. .*No people appear\.$/); assert.doesNotMatch(text('seedance', script), /No music plays/);
  assert.match(formatForModel('seedance', script).notes.join(' '), /no action times, so those here are estimates/);
});

const story = (count, beats) => Array.from({ length: count }, (_, i) => `[chunk ${i + 1}]\n${reference('<Subject 1> is Mira. A small red robot.', `Clay look. [Shot 1] <Subject 1>: Mira is in room ${i + 1}. ${beats(i)}`, { summary: `Part ${i + 1}.`, sound: i % 2 ? 'Wind.' : 'Rain.' })}`).join('\n\n');
const storyOptions = count => ({ outputFormat: 'storyboard', storyboard: { secondsPerChunk: 10, chunkCount: count }, shared: 'Mira is a small red robot. She lives in a lighthouse. Night.' });

test('storyboards become one continuous timeline on the whole video’s clock', () => {
  const script = story(2, i => `From ${i ? '0.917' : '0.000'} to 5.000 seconds, <Subject 1>: Mira walks. From 5.000 to 10.125 seconds, <Subject 1>: Mira waves.`), wan = formatForModel('happywan', script, storyOptions(2));
  assert.equal(wan.parts.length, 1); assert.equal(wan.parts[0].seconds, 19); assert.match(wan.notes[0], /Set the length to 19 s\. HappyWan makes whole seconds, and this script runs 19\.3\./);
  assert.match(wan.parts[0].text, /Setting & Environment: Mira lives in a lighthouse\. Night\./); assert.match(wan.parts[0].text, /Ambience: 0–10\.1s: \{Rain\}\. 10\.1–19s: \{Wind\}\./); assert.doesNotMatch(wan.parts[0].text, /Shot 2/);
  assert.match(wan.parts[0].text, /Shot 1 \(0:00–0:19\): Mira is in room 1\.\n0–5s: Mira walks\.\n5–10\.1s: Mira waves\.\n10\.1–14\.2s: Mira is in room 2\. Mira walks\.\n14\.2–19s: Mira waves\./);
});

test('a video too long for a model is written as several clips, split where the action allows', () => {
  const script = story(4, i => `From ${i ? '0.917' : '0.000'} to 5.000 seconds, <Subject 1>: Mira walks. From 5.000 to 10.125 seconds, <Subject 1>: Mira waves.`), dance = formatForModel('seedance', script, storyOptions(4));
  assert.deepEqual(dance.parts.map(part => [Number(part.start.toFixed(2)), Number(part.end.toFixed(2)), part.seconds]), [[0, 19.33, 19], [19.33, 37.75, 18]], 'it splits at a storyboard join');
  assert.match(dance.notes[0], /clips of up to 30 s, so this 37\.8 s video is written as 2 clips/);
  assert.match(dance.parts[1].text, /This clip continues directly from the one before it\. Part 3\. Part 4\./); assert.doesNotMatch(dance.parts[1].text, /Part 1|room 2/); assert.match(dance.parts[1].text, /^0s-4s: Mira is in room 3\. Mira walks\./m);
  assert.equal(formatForModel('pixverse', script, storyOptions(4)).parts.length, 1);
  const single = h3('[Shot 1] A room. From 0 to 20 seconds, it fills. From 20 to 45 seconds, it drains. From 45 to 60 seconds, it dries.');
  assert.deepEqual(formatForModel('seedance', single, { duration: 60 }).parts.map(part => part.start), [0, 30], 'with no gap to use it splits evenly'); assert.deepEqual(formatForModel('happywan', single, { duration: 60 }).parts.map(part => part.start), [0, 20]);
  assert.match(formatForModel('seedance', h3('[Shot 1] A fox sits. From 0 to 2 seconds, it turns.'), { duration: 2 }).warnings[0], /at least 4 s\. This script is 2 s/);
});

test('limits and timing problems are reported beside the prompt', () => {
  const long = h3(`[Shot 1] A room. From 0 to 5 seconds, ${'it fills with light and '.repeat(1100)}it stops.`);
  assert.match(formatForModel('pixverse', long).warnings[0], /characters, and PixVerse V7 reads only the first 20,000/);
  assert.match(formatForModel('seedance', h3('[Shot 1] A room. From 0 to 1 seconds, Mira (S1) says <d>[English] We should really leave before the tide comes in.</d>')).warnings[0], /One spoken line has too little time/);
  assert.match(formatForModel('happywan', h3('[Shot 1] A room. From 0 to 9 seconds, it fills.')).warnings[0], /timed outside their shot/);
  assert.match(formatForModel('pixverse', scene, { duration: 10, assets: Array(31).fill(picture) }).warnings.join(' '), /takes up to 30 images, and this scene has 31/);
});

test('whatever the script, nothing of H3 leaks through, no time is lost and every spoken word survives', () => {
  let seed = 7; const random = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; }, pick = list => list[Math.floor(random() * list.length)];
  const actions = ['<Subject 1>: Mira runs', '<Subject 1>, <Subject 2>: They climb the stairs', 'the door opens as <Subject 2> turns', 'it rains. No umbrellas appear', '<Subject 1>, Mira (S1) says softly, <d>[English] Line NUMBER, go!</d>', 'Hale (S2) calls out, <d>[French] Ligne NUMBER.</d>', 'a sign reads "EXIT at 3 seconds"'];
  for (let round = 0; round < Number(process.env.FORMAT_ROUNDS || 400); round++) {
    const duration = pick([4, 5, 9.5, 12, 29.4, 44, 60]), count = 1 + Math.floor(random() * 7), shots = 1 + Math.floor(random() * 3);
    let number = 0, body = 'Painted look. ';
    for (let s = 0; s < shots; s++) {
      const from = duration * s / shots, to = duration * (s + 1) / shots;
      body += `[Shot ${s + 1}] ${s ? `At 00:${(from % 60).toFixed(3).padStart(6, '0')}, ` : ''}A room. `;
      for (let i = 0; i < count; i++) {
        const a = from + (to - from) * random() * 0.9, b = a + Math.max(0.05, (to - a) * random()), action = pick(actions).replace('NUMBER', () => String(++number));
        body += `${pick([`From ${a.toFixed(3)} to ${b.toFixed(3)} seconds, `, `At ${a.toFixed(2)} seconds, `])}${action}. `;
      }
    }
    const script = reference('<Subject 1> is Mira. A small red robot. Reference sources: <Picture 1>.\n<Subject 2> is the keeper from <Picture 2>.', body);
    for (const id of others) {
      const result = formatForModel(id, script, { duration }), model = videoModel(id), whole = result.parts.map(part => part.text).join('\n'), where = `${id} round ${round}\n${script}\n→\n${whole}`;
      assert.doesNotMatch(whole, /<|>|\[Shot|\(S\d|\[chunk|undefined|NaN|\bnull\b|detailed_description|\.\.(?!\.)|\s,/, where);
      for (let line = 1; line <= number; line++) assert.equal(whole.match(new RegExp(`Lin?e? ?(?:gne )?${line}\\b|Ligne ${line}\\b`, 'g'))?.length, 1, `line ${line}: ${where}`);
      for (const part of result.parts) {
        assert.ok(Number.isInteger(part.seconds) && part.seconds >= model.min && part.seconds <= model.max, where);
        // Shots follow one another without a gap, and so do the timed lines inside each one.
        const clock = value => value.split(':').reduce((sum, piece) => sum * 60 + Number(piece), 0), shotLine = /^Shot \d+(?: \(|, )([\d:.]+)s?[–-]([\d:.]+)(?:s?\)| s):/, row = /^([\d.]+) ?s?[–-]([\d.]+) ?s:/;
        const groups = [];
        for (const line of part.text.split('\n')) {
          const head = line.match(shotLine), beat = line.match(row);
          if (head) groups.push({ range: [clock(head[1]), clock(head[2])], rows: [] });
          else if (beat) { if (!groups.length) groups.push({ range: [0, part.seconds], rows: [] }); groups.at(-1).rows.push([Number(beat[1]), Number(beat[2])]); }
        }
        const joined = (ranges, [from, to]) => { assert.equal(ranges[0][0], from, where); assert.equal(ranges.at(-1)[1], to, where); ranges.forEach(([a, b], i) => { assert.ok(b > a, where); if (i) assert.equal(a, ranges[i - 1][1], where); if (id === 'seedance') assert.ok(Number.isInteger(a) && Number.isInteger(b), where); }); };
        joined(groups.map(group => group.range), [0, part.seconds]);
        for (const group of groups) if (group.rows.length) joined(group.rows, group.range);
      }
    }
  }
});

const framed = `subject_definitions:
<Subject 1> is Rook. A small red robot. Reference sources: <Picture 4>.
<Picture 1> is the first frame of [Shot 1].
<Picture 2> is the first frame of [Shot 2].
<Picture 3> is a keyframe of [Shot 2], reached at 8.000 seconds.

summary:
[keyframe completion + reference generation] Rook wakes up alone.

retention_analysis:
<Subject 1> (appears in [Shot 1], [Shot 2]): fully_preserved - same design.
<Picture 1> (appears in [Shot 1]): fully_preserved - matched.
<Picture 2> (appears in [Shot 2]): fully_preserved - matched.
<Picture 3> (appears in [Shot 2]): fully_preserved - matched.

detailed_description:
Quiet stop-motion look.
[Shot 1] The shot begins from <Picture 1>. <Subject 1>: Rook lies on a bench.
From 0.500 to 3.500 seconds, <Subject 1>: Rook snores softly.
[Shot 2] At 00:04.000, the camera cuts to a shot that begins from <Picture 2>. <Subject 1>: A close-up of Rook.
From 4.000 to 6.000 seconds, <Subject 1>: Rook sits up.
At 8.000 seconds, the shot's keyframe corresponds to <Picture 3>.
From 8.500 to 11.000 seconds, <Subject 1>: Rook walks away.

overall_soundscape:
Distant hum.

non_diegetic_music:
N/A`;
const pictures = count => Array.from({ length: count }, () => ({ type: 'picture', description: '' }));

test('storyboard frames are introduced once and shown at their own times in every model', () => {
  for (const id of others) {
    const { parts: [{ text }], warnings } = formatForModel(id, framed, { outputFormat: 'h3', duration: 12, assets: pictures(4) }), at = number => id === 'magi' ? `Image ${number}` : id === 'pixverse' ? `@image${number}` : `@Image${number}`;
    assert.ok(text.includes(`${at(1)}, ${at(2)} and ${at(3)} are storyboard frames, in order. The video shows each one exactly where it is named below.`), id);
    assert.ok(text.includes(`The shot begins from ${at(1)}. Rook lies on a bench.`), id); assert.ok(text.includes(`The camera cuts to a shot that begins from ${at(2)}. A close-up of Rook.`), id);
    assert.match(text, new RegExp(`8(?:s-9s|–8\\.5 ?s): The shot passes through ${at(3)}\\.`), id); assert.doesNotMatch(text, /keyframe|\[Shot|<Picture|Rook: Rook/, id); assert.deepEqual(warnings, [], id);
  }
  const sketch = formatForModel('happywan', framed.replace(/^(<Picture (\d)>) is .*$/gm, (_, label, n) => `${label} is a storyboard reference for [Shot ${n === '1' ? 1 : 2}], defining its framing.`), { outputFormat: 'h3', duration: 12, assets: pictures(4) });
  assert.match(sketch.parts[0].text, /@Image1, @Image2 and @Image3 are storyboard frames, in order\. Follow their framing and subject placement, not their drawing style\./);
  const told = formatForModel('seedance', framed.replace('<Picture 1> is the first frame of [Shot 1].', '<Picture 1> is the first frame of [Shot 1], showing Rook asleep.'), { outputFormat: 'h3', duration: 12, assets: pictures(4) });
  assert.match(told.parts[0].text, /@Image1 is the first frame of shot 1, showing Rook asleep\./);
});

test('frames that ComfyUI wires up separately come first for the other models, and references move along', () => {
  const body = framed.split('\n').filter(line => !/^<Picture \d>|keyframe corresponds/.test(line)).join('\n').replace('<Picture 4>', '<Picture 1>').replace('[keyframe completion + reference generation]', '[reference generation]')
    .replace('The shot begins from <Picture 1>. ', '').replace('the camera cuts to a shot that begins from <Picture 2>. <Subject 1>: A close-up of Rook.', 'The view changes to the next composition.');
  const options = { outputFormat: 'storyboard', storyboard: { secondsPerChunk: 10, chunkCount: 1 }, shared: '', assets: pictures(5), frames: [{ start: 0 }, { start: 4, cut: true }, { start: 7 }, { start: 10.125 }] };
  const { parts: [{ text }], warnings } = formatForModel('seedance', `[chunk 1]\n${body.replace('From 8.500 to 11.000', 'From 8.500 to 9.500')}`, options);
  assert.match(text, /@Image5 is Rook, a small red robot/); assert.match(text, /@Image1, @Image2, @Image3 and @Image4 are storyboard frames/);
  assert.match(text, /The shot begins from @Image1\. Rook lies on a bench\./); assert.match(text, /The shot begins from @Image2\./); assert.match(text, /7s-9s: The shot passes through @Image3\./); assert.match(text, /[Tt]he shot ends on @Image4\./);
  assert.doesNotMatch(text, /next composition/); assert.deepEqual(warnings, []);
});
