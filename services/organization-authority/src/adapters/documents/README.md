# Document text extraction

`extractDocument` turns an uploaded file's bytes into text chunks and a status.
It runs no model, opens no network connection and never changes the original,
which is stored separately and kept when extraction fails.

- **Supported:** UTF-8 text and Markdown, the text layer of a PDF, and ordinary
  Word `.docx` files. There is no OCR, so a scanned or blank document reports
  `no_text`. Legacy `.doc` files are unsupported.
- **Status:** `partial` means some text was left out, and the message says why.
  The other failures name their cause, such as `encrypted`, `malformed`,
  `limit_exceeded` or `timed_out` (`ExtractionStatus`).
- **Anchors:** each chunk names the PDF page or the paragraph it starts at. A
  paragraph number counts extracted paragraphs, not places on a printed page.
  Search matches text inside one chunk, never a phrase that crosses two.
- **Untrusted input:** each job runs in its own worker with a time and memory
  bound, and one job runs at a time. The V8 heap bound is not a hard limit on
  process memory. PDF scripts and document actions never run. The Word check
  refuses macros, XML entity declarations, unsafe paths and archives that
  expand past their bound.
- **Access:** the caller checks its lease and custody policy before it stores a
  result. A shared document continues processing after its contributor leaves. A
  private document needs the contributor's exact membership tenure.

The limits and the parser versions are in
[`document-extraction-types.ts`](document-extraction-types.ts).
