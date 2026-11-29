# Report PDF fonts

IBM Plex Sans Arabic (SIL Open Font License 1.1, `OFL.txt`), the same family the web uses
(`docs/design/design-guidelines.md`). Copied unchanged from `@fontsource/ibm-plex-sans-arabic@5.3.0`
(`files/*-normal.woff`): the Arabic subset (Arabic letters, presentation forms B, Arabic-Indic digits)
and the Latin subset (punctuation, Western digits), weights 400 and 600.

The API decodes WOFF 1.0 in-process (zlib) and embeds the TrueType tables in the PDF
(`src/report/pdf/`). Nothing is fetched at render time (contract 0.14.0-draft).
