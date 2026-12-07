importScripts('vendor/fflate.js');
self.onmessage = async ({data}) => {
  try {
    const entries = {'README.md': fflate.strToU8(data.readme)};
    for (const {path, blob} of data.files) {
      entries[path] = [new Uint8Array(await blob.arrayBuffer()), {level: 0}];
    }
    const zip = fflate.zipSync(entries, {level: 6});
    self.postMessage({blob: new Blob([zip], {type: 'application/zip'})});
  } catch { self.postMessage({error: 'Could not create the Markdown ZIP.'}); }
};
