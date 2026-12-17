// MS-50G+ (guitar) settings for the shared scripts in site/ (see site/ms-60b/pedal.js).
const PEDAL = {
  id: 'ms50g',
  name: 'Zoom MS-50G+',
  amp: 'Amp',
  tested: false,
  targetMask: 0x00040000, // PTCF target bit confirmed in two firmware 1.40 exports
  targetEvidence: 'hardware-export',
  // "OFF – 100" ranges show OFF, 0, 1 … 100 and are stored as 0, 1, 2 … 101 (see zptc.js; read on MS1959 DRIVE).
  offRangeFromZero: true,
  // Observations on the pedal's display, firmware 1.40: slot 100 (TEST A, 2026-12-16 and 2026-12-17) and slot 37 (Yellow,
  // 2026-12-17; its MIX 31 and REPEAT 30 also matched). Other values and the full model remain under test.
  hardwareTest: {
    firmware: '1.40', midiModel: 35, memories: 100,
    displayed: {
      COMPRESSOR: { SENSE: 6, ATTCK: 'FAST', TONE: 5, VOL: 50 },
      'MS1959 DRIVE': { IN1: 30, IN2: 70, VOL: 60, BASS: 40, MID: 55, TREBLE: 65, PRESENCE: 45 },
      'EP DRIVE': { GAIN: 53, BASS: -6, TREBLE: 5, VOL: 37 },
      'UK 30A DRIVE': { GAIN: 30, VOL: 56, BASS: 69, TREBLE: 25 },
      '1176 LIMITER': { INPUT: 35, RATIO: '4:1', REL: 20, OUTPUT: 35 },
      // TIME 350 only: Yellow showed 620 for a stored value read as 602, so the TIME scale is still open.
      DELAY: { TIME: 350, MODE: 'LONG', REPEAT: 30, MIX: 25 }
    },
    // Ranges written "OFF – N" whose stored values were checked against the display (IN1 and IN2: OFF, 0, 1 at the bottom).
    verifiedOffRange: { 'MS1959 DRIVE': ['IN1', 'IN2'] }
  },
  maxEffects: 6,
  fxListUrl: 'https://zoomcorp.com/media/documents/E_MS-50Gplus_EffectsList.pdf',
  manualUrl: 'https://zoomcorp.com/manuals/ms-50gplus-en/',
  fwSourceUrl: 'https://github.com/mungewell/zoom-zt2/blob/master/zoom_fx_ms-plus/ms-50gp/effects_sort.txt'
};
