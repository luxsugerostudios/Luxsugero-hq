import { useState } from "react";
import { formatFolderLines, parseFolderLines } from "../../../orchestrator/core/proof.ts";
import { useHqContext } from "../../lib/hq";
import { BRAND_IDS } from "../../lib/types";

/** Admin-only: which Drive folder the proof step opens for each brand and person. */
export function ProofFolders() {
  const hq = useHqContext();
  const [draft, setDraft] = useState<string | null>(null);
  const [errors, setErrors] = useState<string[]>([]);
  const [saved, setSaved] = useState(false);
  if (!hq.isAdmin) return null;
  const current = formatFolderLines(hq.proofFolders);
  const count = current ? current.split("\n").length : 0;
  return (
    <details className="proof-folders">
      <summary>Proof folders ({count})</summary>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          const result = parseFolderLines(draft ?? current, [...BRAND_IDS]);
          setErrors(result.errors);
          if (result.errors.length) return;
          void hq
            .saveProofFolders(result.map)
            .then(() => {
              setDraft(null);
              setSaved(true);
              window.setTimeout(() => setSaved(false), 2500);
            })
            .catch(() => undefined);
        }}
      >
        <label>
          One folder per line: brand/person, a space, then the Drive folder link
          <textarea rows={8} spellCheck={false} value={draft ?? current} onChange={(event) => setDraft(event.target.value)} />
        </label>
        <p className="meta">Brands: {BRAND_IDS.join(", ")}, company. Use * for a brand's shared folder. A brand with no line uses the company folder.</p>
        {errors.map((text) => <p key={text} className="att-error" role="alert">{text}</p>)}
        <div className="row">
          <button type="submit" className="primary" disabled={draft === null || draft === current}>Save folders</button>
          {saved ? <span className="saved" role="status">Saved</span> : null}
        </div>
      </form>
    </details>
  );
}
