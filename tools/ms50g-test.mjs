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
  const payload = ZPTC.forPedal(bytes);
  const usb = check(payload);
  assert.equal(usb._noBlank, true);
  assert.equal(flags(usb), 1 << amp);
  assert.deepEqual(usb.effects, file.effects);
  if (letter === 'A') {
    // SHA-256 of the physical pedal's slot 100 export, firmware 1.40, 2026-12-16.
    assert.equal(payload.length, 224);
    assert.equal(createHash('sha256').update(payload).digest('hex'),
      '6b67df0c8738e46437e1db3211cb9c05fa5698909a493b3f028729d3e0d10e7c');
    assert.equal(usb.effects[0].effect, 'COMPRESSOR');
    assert.deepEqual({ ...usb.effects[0].params }, { SENSE: 6, ATTCK: 'FAST', TONE: 5, VOL: 50 });
    assert.deepEqual(usb.effects[0].params, PEDAL.hardwareTest.displayed.COMPRESSOR);
    assert.deepEqual(Array.from(usb.effects[1].raw.slice(0, 2)), [30, 70]);
    assert.equal(usb.effects[2].effect, 'DELAY');
    assert.equal(usb.effects[2].params.MODE, 'LONG');
    assert.equal(PEDAL.hardwareTest.displayed.DELAY.MODE, 'LONG');
    assert.equal(usb.effects[2].params.TIME, 350);
  } else assert.equal(usb.effects.at(-1).effect, 'HALL REVERB');
}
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
    assert.equal(flags(patch), expected);
    const rebuilt = ZPTC.encode({ ...patch, _prm2Refresh: true });
    assert.equal(flags(check(rebuilt.file)), expected);
  }
}
assert.match(PATCHTEXT.format({ name: 'TEST', rightPositionRaw: 6, effects: [] }), /^R OUT POSITION: raw 6$/m);
console.log('MS-50G+ test downloads, USB layout, PRM2, TXE1 and R OUT OK. Local exports checked:', originals.length);
