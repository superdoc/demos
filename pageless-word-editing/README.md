# Pageless Word editing

Open a synthetic statement of work in SuperDoc Web Layout. In the Term and Termination section, tap the inserted text. Open Reply and type a short message. The first close returns to the thread. The second close returns to the passage. Reopen the thread to post another reply or make a tracked-change decision. Export the DOCX and reopen it in Word.

**Upload** opens a local DOCX in the editor. The download icon saves the active DOCX and Reset restores the sample. Demo events are paused while a local document is open.

```sh
npm ci
npm run build
python3 -m http.server 8746 --directory dist
```

Open http://localhost:8746/. The static build uses the releases in the npm lockfile and the supplied public DOCX. The standalone build includes no analytics transport. The gallery release assembles this static output and adds its existing isolated measurement adapter.

[Live demo](https://demos.superdoc.dev/pageless-word-editing/) · [Web Layout setup](https://docs.superdoc.dev/editor/built-in-ui/responsive-layout/#reflow-document-content)
