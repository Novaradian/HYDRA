// Entry of lib/hydra-pdf.js: pdf.js with its worker run on the page itself (no separate worker file, so it works from
// file:// and inside HYDRA.exe). Built by build.mjs; loaded by pdfread.ts only when a PDF is imported.
// @ts-ignore
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
// @ts-ignore
import * as worker from 'pdfjs-dist/legacy/build/pdf.worker.mjs';
(globalThis as any).pdfjsWorker = worker;
(globalThis as any).HYDRA_PDFJS = pdfjs;
