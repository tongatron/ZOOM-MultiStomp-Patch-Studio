// Optional local validation: node tools/ms50g-test.mjs <one-preamp.zptc> <four-effects.zptc>
// Firmware 1.40 originals stay outside the repository.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { createHash } from 'node:crypto';

const source = ['ms-50g/pedal.js', 'ms-50g/effects-data.js', 'ms-50g/firmware-data.js', 'zptc.js', 'patch-text.js']
  .map(path => readFileSync(new URL('../site/' + path, import.meta.url), 'utf8')).join('\n;\n');
const { ZPTC, PATCHTEXT, PEDAL } = vm.runInNewContext(source + '\n;({ ZPTC, PATCHTEXT, PEDAL })');
const target = 0x00040000;
const flags = patch => Buffer.from(patch._prm2, 'hex')[20];
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const check = bytes => {
  const patch = ZPTC.decode(bytes);
  assert.equal(patch.targetMask, target);
  assert.ok(ZPTC.roundtrip(bytes), patch.name);
  return patch;
};
for (const [letter, count, amp] of [['A', 3, 2], ['C', 6, 3]]) {
  const bytes = readFileSync(new URL('../site/ms-50g/test-patches/TEST-' + letter + '.zptc', import.meta.url));
  const file = check(bytes);
  assert.equal(file.name, 'TEST ' + letter);
  assert.equal(file.effects.length, count);
  assert.equal(file.effects[amp - 1].effect, 'MS1959 DRIVE');
  assert.equal(flags(file), 1 << (amp + 1));
  // MS1959 DRIVE IN1 and IN2 are stored as the shown value + 1 (0 = OFF): firmware 1.40, 2026-12-17.
  const inputs = { A: [30, 70], C: [50, 50] }[letter];
  assert.deepEqual([file.effects[amp - 1].params.IN1, file.effects[amp - 1].params.IN2], inputs);
  assert.deepEqual(Array.from(file.effects[amp - 1].raw.slice(0, 2)), inputs.map(v => v + 1));
  const payload = ZPTC.forPedal(bytes);
  const usb = check(payload);
  assert.equal(usb._noBlank, true);
  assert.equal(flags(usb), 1 << amp);
  assert.deepEqual(usb.effects, file.effects);
  if (letter === 'A') {
    assert.equal(payload.length, 224);
    assert.equal(sha(payload), '80d096e1532fbb884182e80b633780038d17eedfd09993ea5186867449f02535');
    // 2026-12-16 write of the first TEST A: IN1 and IN2 stored as 30 and 70 showed 29 and 69 on the pedal (slot 100,
    // firmware 1.40); the payload matched the pedal's own export byte for byte.
    const firstRound = ZPTC.forPedal(ZPTC.encode({ ...file, empty: false, effects: file.effects.map(({ id, on, tail, effect, raw }) =>
      ({ id, on, tail, raw: effect === 'MS1959 DRIVE' ? [30, 70, ...Array.from(raw).slice(2)] : Array.from(raw) })) }).file);
    assert.equal(sha(firstRound), '6b67df0c8738e46437e1db3211cb9c05fa5698909a493b3f028729d3e0d10e7c');
    assert.deepEqual([ZPTC.decode(firstRound).effects[1].params.IN1, ZPTC.decode(firstRound).effects[1].params.IN2], [29, 69]);
    // 2026-12-17: IN1 and IN2 set to 30 and 70 on the pedal, saved to slot 100 and exported again. It stores what we
    // send, except PRM2 bytes 10 and 11: the entry selected for editing (now 1, MS1959 DRIVE) and a byte set by the edit.
    const exported = readFileSync(new URL('./fixtures/ms50g-slot100-test-a-in-30-70.zptc', import.meta.url));
    assert.equal(exported.length, payload.length);
    const prm2 = Buffer.from(payload).indexOf('PRM2') + 8;
    assert.deepEqual([...exported].flatMap((b, i) => b === payload[i] ? [] : [i - prm2]), [10, 11]);
    assert.deepEqual(ZPTC.decode(exported).effects, usb.effects);
    assert.equal(usb.effects[0].effect, 'COMPRESSOR');
    assert.deepEqual({ ...usb.effects[0].params }, { SENSE: 6, ATTCK: 'FAST', TONE: 5, VOL: 50 });
    assert.deepEqual(usb.effects[0].params, PEDAL.hardwareTest.displayed.COMPRESSOR);
    assert.deepEqual(Array.from(usb.effects[1].raw.slice(0, 2)), [31, 71]);
    assert.deepEqual(usb.effects[1].params, PEDAL.hardwareTest.displayed['MS1959 DRIVE']);
    assert.equal(usb.effects[2].effect, 'DELAY');
    assert.equal(usb.effects[2].params.MODE, 'LONG');
    assert.equal(PEDAL.hardwareTest.displayed.DELAY.MODE, 'LONG');
    assert.equal(usb.effects[2].params.TIME, 350);
  } else assert.equal(usb.effects.at(-1).effect, 'HALL REVERB');
}
// "OFF – 100" is OFF, 0, 1 … 100 and is stored as 0, 1, 2 … 101: the lowest steps of MS1959 DRIVE IN1 were OFF, 0, 1 on the
// pedal and the stored 31 and 71 showed as 30 and 70 (firmware 1.40, 2026-12-17). Other amps are the same by analogy only.
const off = ZPTC.codec('OFF – 100', 'IN1', 'MS1959 DRIVE');
assert.deepEqual([0, 1, 2, 31, 101].map(v => off.decode(v)), ['OFF', 0, 1, 30, 100]);
assert.deepEqual(['OFF', 0, 1, 30, 100].map(v => off.encode(v)), [0, 1, 2, 31, 101]);
assert.equal(off.verified, true);
assert.equal(ZPTC.codec('OFF – 100', 'IN1', 'MS45OS DRIVE').verified, false);
assert.equal(ZPTC.codec('OFF, 0 – 100', 'GAIN1', 'ANY').encode(0), 1);
// DELAY TIME: 1 ms steps up to 600 ms, then 10 ms steps (SHORT 1 … 600 and LONG 600 … 4000 on the pedal, 2026-12-18). Stored
// 349, 499 and 601 were shown as 350, 500 and 620 ms; Yellow's 620 had been read as 602 with a plain +1 rule.
const time = ZPTC.codec('1 – 4000', 'TIME', 'DELAY');
assert.deepEqual([0, 349, 499, 599, 600, 601, 639, 939].map(v => time.decode(v)), [1, 350, 500, 600, 610, 620, 1000, 4000]);
assert.deepEqual([1, 350, 500, 600, 610, 620, 1000, 4000].map(v => time.encode(v)), [0, 349, 499, 599, 600, 601, 639, 939]);
assert.deepEqual([0, 605, 614, 3999, 4000].map(v => time.snap(v)), [1, 610, 610, 4000, 4000]);
assert.throws(() => time.encode(4001));
assert.equal(time.verified, true);
// The other delays were not measured: they keep the plain rule (and so does the MS-60B+ DELAY, further down)
assert.equal(ZPTC.codec('1 – 4000', 'TIME', 'ANALOG DELAY').encode(1000), 999);
assert.equal(ZPTC.codec('1 – 4000', 'TIME', 'ANALOG DELAY').snap, undefined);
// The MS-60B+ keeps its mapping: SUN CB DIST "OFF – 100" has not been read on a pedal.
const ms60 = vm.runInNewContext(['ms-60b/pedal.js', 'ms-60b/effects-data.js', 'ms-60b/firmware-data.js', 'zptc.js']
  .map(path => readFileSync(new URL('../site/' + path, import.meta.url), 'utf8')).join('\n;\n') + '\n;({ ZPTC })').ZPTC;
const dist = ms60.codec('OFF – 100', 'DIST', 'SUN CB');
assert.deepEqual([0, 1, 100].map(v => dist.decode(v)), ['OFF', 1, 100]);
assert.deepEqual(['OFF', 1, 100].map(v => dist.encode(v)), [0, 1, 100]);
assert.equal(dist.verified, false);
assert.equal(ms60.codec('1 – 4000', 'TIME', 'DELAY').encode(1000), 999);
assert.equal(ms60.codec('1 – 4000', 'TIME', 'DELAY').snap, undefined);
const originals = process.argv.slice(2);
assert.ok(originals.length === 0 || originals.length === 2, 'Supply both original exports or neither');
for (const [i, chain] of [['REDLOOM DRIVE'], ['EP DRIVE', 'DELAY', 'UK 30A DRIVE', '1176 LIMITER']].entries()) {
  const raw = [6, 0][i];
  const expected = [2, 8][i];
  const spec = { name: 'REFERENCE', _noBlank: true, description: 'ABCD', rightPositionRaw: raw, effects: chain.map(effect => ({ effect })) };
  const generated = Buffer.from(ZPTC.encode(spec).file);
  assert.equal(generated.readUInt32LE(generated.indexOf('TXE1') + 4), 4);
  assert.equal(flags(check(generated)), expected);
  if (originals.length) {
    const patch = check(readFileSync(originals[i]));
    assert.equal(patch.rightPositionRaw, raw);
    assert.deepEqual(Array.from(patch.effects, e => e.effect), chain);
    if (i === 1) assert.equal(patch.effects[1].params.TIME, 620); // Yellow's DELAY showed 620 ms on the pedal
    assert.equal(flags(patch), expected);
    const rebuilt = ZPTC.encode({ ...patch, _prm2Refresh: true });
    assert.equal(flags(check(rebuilt.file)), expected);
  }
}
assert.match(PATCHTEXT.format({ name: 'TEST', rightPositionRaw: 6, effects: [] }), /^R OUT POSITION: raw 6$/m);
console.log('MS-50G+ test downloads, USB layout, PRM2, TXE1 and R OUT OK. Local exports checked:', originals.length);
