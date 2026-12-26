// Match complete words and phrases once. A pronunciation is never interpreted
// as a regular expression or fed through the dictionary a second time.
export function pronounce(input:string,dictionary='') {
  const pairs = new Map<string,string>();
  for (const raw of dictionary.normalize('NFC').split('\n')) {
    if (!raw.trim()) continue;
    const [name,spoken,extra] = raw.split('=').map(value => value.trim());
    if (!name || !spoken || extra !== undefined || name.length > 50 || spoken.length > 100 || pairs.size >= 60 || pairs.has(name)) {
      throw Error('أدخل حتى ٦٠ سطرًا فريدًا بالصيغة «الاسم = طريقة النطق».');
    }
    pairs.set(name,spoken);
  }
  if (!pairs.size) return input;
  const alternatives = Array.from(pairs.keys()).sort((a,b) => b.length-a.length)
    .map(s => s.replace(/[.*+?^$()|[\]\\]/g,'\\$&')).join('|');
  const words = new RegExp('(?<![\\p{L}\\p{N}\\p{M}])(?:'+alternatives+')(?![\\p{L}\\p{N}\\p{M}])','gu');
  const result = input.normalize('NFC').replace(words,matched => pairs.get(matched)!);
  if (result.length > 12000) throw Error('اختصر نص النطق أو مدخلات القاموس.');
  return result;
}

export function arabicVoices(voices:SpeechSynthesisVoice[]) {
  return voices.filter(voice => voice.localService === true && /^ar(?:[-_]|$)/i.test(voice.lang));
}
