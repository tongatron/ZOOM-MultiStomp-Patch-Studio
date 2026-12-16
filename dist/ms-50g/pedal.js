// MS-50G+ (guitar) settings for the shared scripts in site/ (see site/ms-60b/pedal.js).
const PEDAL = {
  id: 'ms50g',
  name: 'Zoom MS-50G+',
  amp: 'Amp',
  tested: false,
  targetMask: 0x00040000, // PTCF target bit confirmed in two firmware 1.40 exports
  targetEvidence: 'hardware-export',
  // Observations from TEST A only. Other values and the full model remain under test.
  hardwareTest: {
    firmware: '1.40', midiModel: 35, memories: 100,
    displayed: {
      COMPRESSOR: { SENSE: 6, ATTCK: 'FAST', TONE: 5, VOL: 50 },
      DELAY: { MODE: 'LONG' }
    }
  },
  maxEffects: 6,
  fxListUrl: 'https://zoomcorp.com/media/documents/E_MS-50Gplus_EffectsList.pdf',
  manualUrl: 'https://zoomcorp.com/manuals/ms-50gplus-en/',
  fwSourceUrl: 'https://github.com/mungewell/zoom-zt2/blob/master/zoom_fx_ms-plus/ms-50gp/effects_sort.txt'
};
