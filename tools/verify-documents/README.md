# Verify connected document updates

From the ECHO root on a Mac, point the verification command at the ADMS source checkout.

```sh
npm run verify:documents -- --adms ../ADMS --doctor
npm run verify:documents -- --adms ../ADMS
```

The default is a sibling directory named `ADMS`. Set `ECHO_ADMS_ROOT` to use another checkout. The command uses the ADMS checkout’s `.venv` if present. Otherwise activate a Python environment with the ADMS requirements first. Install ECHO dependencies with `npm ci` and `npm ci --prefix product/echo-desktop`. Xcode must have an iPhone 16 simulator runtime available.

The command builds ECHO, runs focused tests and creates a new private home and a separate workbook for each client. A local test account supplies the source note. The ADMS service listens on a temporary loopback port. The Field sign-in fixture needs port 45710, so run this separately from the full Field simulator suite.

| Check | Passing evidence |
|---|---|
| Desktop preview | Enter a delivery in the Home bar. ECHO shows one missing roller. Editing damaged to one changes usable to two and needed to eight. The workbook bytes stay unchanged until approval. Electron does not open a browser. |
| Verified save | ADMS reopens the workbook and finds a single matching delivery. Opening the note again shows the receipt with no approval button and no further change to the file. The ADMS tests cover Markdown and CSV corrections, expired or replaced drafts, private access and uncertain writes. |
| Field capture | The simulator holds to talk in **Only me** with scripted speech. The real Authority review handler relays one open and one approval to Desktop. Field shows three usable and seven needed. Reopening the workbook independently confirms those counts. |
| Field correction | Type a private delivery, preview it, and increase Damaged once. The approved result has two usable and eight needed. The earlier preview cannot be approved. |
| Uncertain speech | A second simulator run supplies “Slip 701CP03R 210 listed for counted 30 damaged”. The form has no approval action. Confirming the suggested counts produces a new ADMS preview. The relay sees open, correct, then approve. Reopening shows slip 701, part CP03 / R-210, four listed, three counted, zero damaged, three usable and five needed. |

The command prints the evidence folder. It contains the Desktop report and screenshots, three Field Xcode result bundles and four JSON files with the reopened workbook rows and balances. It removes the sample workbooks and test simulator on exit. A failed stage exits nonzero.

These tests use local fixtures for sign-in, speech, note storage and model replies. They exercise real ADMS reads and writes without testing a physical microphone, a deployed Authority or live files.
