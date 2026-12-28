import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { folderFor } from "../../../orchestrator/core/proof.ts";
import { useHqContext, type Proof } from "../../lib/hq";
import { cleanUrl, guessName } from "../../lib/links";
import { orgSeat } from "../../lib/orbit";
import type { Task } from "../../lib/types";

const DRIVE_HOME = "https://drive.google.com/drive/my-drive";

type Finish = {
  /**
   * Ask for proof, run `before` (other edits saved with it), then close the task.
   * Resolves true once it is saved, false if the person cancelled.
   */
  finish: (task: Task, before?: () => Promise<void>) => Promise<boolean>;
};

const ProofContext = createContext<Finish | null>(null);

export function useProof(): Finish {
  const value = useContext(ProofContext);
  if (!value) throw new Error("Proof context is missing");
  return value;
}

type Request = { task: Task; before?: () => Promise<void>; resolve: (done: boolean) => void };

/** Every "done" control in HQ goes through this, so no task closes without proof. */
export function ProofProvider({ children }: { children: ReactNode }) {
  const [request, setRequest] = useState<Request | null>(null);
  const finish = useCallback(
    (task: Task, before?: () => Promise<void>) =>
      new Promise<boolean>((resolve) => {
        setRequest((open) => {
          open?.resolve(false);
          return { task, before, resolve };
        });
      }),
    [],
  );
  const [value] = useState<Finish>(() => ({ finish }));
  return (
    <ProofContext.Provider value={value}>
      {children}
      {request ? (
        <ProofDialog
          key={request.task.id}
          request={request}
          onClose={(done) => {
            request.resolve(done);
            setRequest(null);
          }}
        />
      ) : null}
    </ProofContext.Provider>
  );
}

function ProofDialog({ request, onClose }: { request: Request; onClose: (done: boolean) => void }) {
  const hq = useHqContext();
  const { task, before } = request;
  const attached = hq.data.attachments.filter((item) => item.parentType === "task" && item.parentId === task.id);
  const [existing, setExisting] = useState("");
  const [url, setUrl] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const beforeDone = useRef(false);
  const folder = folderFor(hq.proofFolders, task.brand, task.ownerId);
  const owner = orgSeat(task.ownerId)?.name.split(" ")[0];
  const whose = !folder ? "Drive" : task.ownerId === hq.personId ? "my Drive folder" : owner ? `${owner}'s Drive folder` : "the Drive folder";

  useEffect(() => {
    input.current?.focus();
  }, []);

  useEffect(() => {
    // Capture, so Escape closes this step and not the task drawer under it.
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.stopImmediatePropagation();
      if (!saving) onClose(false);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose, saving]);

  async function save() {
    let proof: Proof;
    if (existing) proof = { attachmentId: existing };
    else {
      const clean = cleanUrl(url);
      if (!clean) {
        setError("Paste a full https link to the finished work.");
        input.current?.focus();
        return;
      }
      proof = { url: clean, name: `Proof: ${guessName(clean)}` };
    }
    setSaving(true);
    setError("");
    try {
      // On a retry, do not repeat edits that already went through.
      if (!beforeDone.current) await before?.();
      beforeDone.current = true;
      await hq.completeTask(task, proof);
      onClose(true);
    } catch (reason) {
      const denied = String((reason as { code?: string })?.code ?? "").includes("permission-denied");
      setError(denied ? "HQ was not allowed to save this. Publish the latest firestore.rules, then try again." : "This did not save. Check your connection and try again.");
      setSaving(false);
    }
  }

  return (
    <div className="modal-back proof-back" onClick={() => (saving ? undefined : onClose(false))}>
      <form
        className="form proof"
        role="dialog"
        aria-modal="true"
        aria-labelledby="proof-title"
        noValidate
        onClick={(event) => event.stopPropagation()}
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <h3 id="proof-title">Show the finished work</h3>
        <p className="proof-task">{task.title}</p>
        {attached.length ? (
          <label>
            Proof
            <select value={existing} onChange={(event) => setExisting(event.target.value)}>
              <option value="">Paste a new link</option>
              {attached.map((item) => <option key={item.id} value={item.id}>Use {item.name}</option>)}
            </select>
          </label>
        ) : null}
        {!existing ? (
          <label>
            Link to the work
            <input
              ref={input}
              type="url"
              inputMode="url"
              value={url}
              maxLength={800}
              aria-invalid={Boolean(error)}
              onChange={(event) => {
                setUrl(event.target.value);
                setError("");
              }}
              placeholder="Drive file, screenshot, post or page"
            />
          </label>
        ) : null}
        {error ? <p className="att-error" role="alert">{error}</p> : null}
        {!existing ? (
          <p className="meta">
            <a className="att-drive" href={folder ?? DRIVE_HOME} target="_blank" rel="noreferrer">Open {whose}</a> to upload, then copy the file's link. Only the team can see it.
          </p>
        ) : null}
        <div className="row">
          <button type="submit" className="primary" disabled={saving}>{saving ? "Saving…" : "Save and mark done"}</button>
          <button type="button" className="ghost" disabled={saving} onClick={() => onClose(false)}>Cancel</button>
        </div>
      </form>
    </div>
  );
}

/** The proof link on a finished task. */
export function ProofLink({ task }: { task: Task }) {
  const { data, isAdmin, isMember } = useHqContext();
  if (task.status !== "done" || !(isAdmin || isMember)) return null;
  const item = task.proofId ? data.attachments.find((row) => row.id === task.proofId) : undefined;
  if (!item) return <span className="proof-none">No proof filed</span>;
  return <a className="proof-link" href={item.url} target="_blank" rel="noreferrer">{item.name}</a>;
}
