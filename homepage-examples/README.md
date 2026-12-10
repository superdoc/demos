# Website examples

These are the runnable projects behind SuperDoc's website editor and Build this panels. Each project includes a public DOCX and pins the SDK it was tested with. Run the commands in the project's README from that directory.

| Example | What to verify |
| --- | --- |
| [Custom review queue](./homepage-review-custom) | Reveal a Word tracked change, decide it, and export the agreement with its original comment. |
| [Built-in review](./homepage-review-built-in) | Review suggestions and comments with the editor's built-in controls. |
| [Server review](./homepage-review-server) | Generate a proposed edit with your model adapter and leave it pending in a new DOCX. |
| [Template](./homepage-template) | Fill DOCX fields from application data and export the editable agreement. |
| [Large agreement](./homepage-1000pages) | Open and edit the 1,000-page sample with virtualized pagination. |
| [Tables and columns](./homepage-tables-columns) | Edit a Word table in a document that also has multi-column sections. |
| [International text](./homepage-i18n) | Edit mixed-direction text and inspect the exported document. |
| [Formatting](./homepage-formatting) | Check styles, numbering and other Word formatting through an edit and export. |
| [Browser editor](./homepage-editor) | Load and export a Word file with the editor and toolbar. |
| [Fonts](./homepage-fonts) | Supply a web font while keeping the DOCX's logical font name. |

The projects in this directory are covered by the accompanying AGPL license, carried forward from the source examples. The listed sample files are the same public inputs used by the website. The browser projects run locally. The server example requires your chosen OpenAI model and API key.

The demos repository runs a load check for every project in CI. The browser checks wait for SuperDoc to open the sample documents. The server check opens its sample with the local SDK and needs no model or API key. The scheduled SuperDoc updater tracks the stable browser package and Node SDK versions independently and runs these checks before pushing a version bump.
