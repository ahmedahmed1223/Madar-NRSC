import libraryUrl from 'pdfjs-dist/build/pdf.min.mjs?url';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';

// Only extract the text layer. Never render annotations, execute document
// actions, follow links, request a password or send the document off-device.
export async function pdfPages(file:File, signal:AbortSignal) {
  if (file.size > 5_000_000) throw Error('حد ملف PDF خمسة ميغابايت.');
  const data = new Uint8Array(await file.arrayBuffer());
  if (!new TextDecoder().decode(data.slice(0,5)).startsWith('%PDF-')) throw Error('ملف PDF غير صالح.');
  signal.throwIfAborted();
  // Keep both PDF modules out of the daily offline shell. Load the matching,
  // self-hosted pair only when an employee actually selects a PDF.
  const { getDocument, GlobalWorkerOptions, PermissionFlag }: typeof import('pdfjs-dist') =
    await import(/* @vite-ignore */ libraryUrl);
  signal.throwIfAborted();
  GlobalWorkerOptions.workerSrc = workerUrl;
  const task = getDocument({data,disableRange:true,disableStream:true,disableAutoFetch:true,
    useWorkerFetch:false,useWasm:false,useSystemFonts:false,disableFontFace:true,enableXfa:false,
    stopAtErrors:true,maxImageSize:0,isImageDecoderSupported:false,verbosity:0});
  let stopped:Promise<void> | undefined;
  const stop = () => { stopped ??= task.destroy().catch(() => {}); };
  const timeout = window.setTimeout(stop,20_000);
  signal.addEventListener('abort',stop,{once:true});
  try {
    const doc = await task.promise;
    const permissions = await doc.getPermissions();
    if (permissions && !permissions.has(PermissionFlag.COPY)) throw Error();
    if (doc.numPages > 20) throw new RangeError('اختر ملف PDF حتى ٢٠ صفحة.');
    const pages:string[] = [];
    for (let i=1;i<=doc.numPages;i++) {
      signal.throwIfAborted();
      const page = await doc.getPage(i);
      try {
        const stream = page.streamTextContent().getReader();
        let text = '';
        while (true) {
          const part = await stream.read();
          if (part.done) break;
          for (const token of part.value.items) {
            if ('str' in token) text += token.str + (token.hasEOL ? '\n' : ' ');
            if (text.length > 20_000) {
              await stream.cancel();
              throw new RangeError('نص الصفحة طويل. اختر مقتطفًا أقصر.');
            }
          }
        }
        pages.push(text.trim());
      } finally { page.cleanup(); }
    }
    return pages;
  } catch (err) {
    if (err instanceof RangeError && /^[\u0600-\u06ff]/.test(err.message)) throw err;
    throw Error('تعذّر استخراج النص. اختر ملف PDF صالحًا يجيز النسخ ودون كلمة مرور.');
  } finally {
    window.clearTimeout(timeout);
    signal.removeEventListener('abort',stop);
    stop();
    await stopped;
  }
}
