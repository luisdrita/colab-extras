import {snapdom} from './vendor/snapdom.mjs';
import {pdf} from './vendor/snapdom-pdf.mjs';

export async function makePDF(notebook, progress) {
  progress('Rendering PDF…');
  // A fixed text area keeps pagination independent of the notebook window size.
  notebook.style.cssText = 'width:180mm;max-width:none;min-height:0;margin:0;padding:0';
  notebook.getBoundingClientRect();
  await document.fonts.ready;
  const shot = await snapdom(notebook, {
    plugins: [pdf({forms: false})], fast: true, embedFonts: true, dpr: 2, scale: 1,
    backgroundColor: '#fff'
  });
  return shot.toPdf({
    page: 'a4', margin: 42, backgroundColor: '#fff', meta: {title: document.title},
    onProgress: ({done, total}) => { if (total) progress('Writing PDF · ' + done + ' of ' + total); }
  });
}
