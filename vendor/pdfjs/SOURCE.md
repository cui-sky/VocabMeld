The unmodified PDF.js legacy browser module, its worker, CMaps and standard
fonts are from Mozilla's [pdfjs-dist 6.5.438](https://registry.npmjs.org/pdfjs-dist/-/pdfjs-dist-6.5.438.tgz).
They are shipped with the extension so that a local PDF can be parsed offline
without a build step. `pdf.min.mjs` and `pdf.worker.min.mjs` come from
`legacy/build/` in the package. The accompanying licenses are included in
this directory, `cmaps/` and `standard_fonts/`.
