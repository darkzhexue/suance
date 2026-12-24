import { fileURLToPath } from 'node:url'
import { parentPort, workerData } from 'node:worker_threads'
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs'
const job = getDocument({
  data: new Uint8Array(workerData),
  cMapUrl: fileURLToPath(new URL('../node_modules/pdfjs-dist/cmaps/', import.meta.url)).replaceAll(
    '\\',
    '/',
  ),
  cMapPacked: true,
  isEvalSupported: false,
  useSystemFonts: false,
  disableFontFace: true,
  verbosity: 0,
})
const doc = await job.promise,
  chunks = []
for (let i = 1; i <= Math.min(doc.numPages, 100); i++) {
  const page = await doc.getPage(i),
    content = await page.getTextContent()
  const t = content.items
    .map((x) => x.str)
    .join(' ')
    .replace(/\s+/g, ' ')
    .slice(0, 15000)
  for (let j = 0; j < t.length; j += 700)
    chunks.push({ label: 'PDF 第 ' + i + ' 页', text: t.slice(j, j + 800) })
  page.cleanup()
}
await job.destroy()
parentPort.postMessage(chunks)
