"use client";

/**
 * An upload link's public page: someone with no account sends files into a
 * project folder. They give their name (and, optionally, email), pick or drop
 * files, and each one uploads in parts straight to storage, the way the
 * app's own uploads do.
 */
import * as React from "react";
import { useParams } from "next/navigation";
import { CheckCircle2, CloudUpload, FileIcon, Loader2, XCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn, formatBytes } from "@/lib/utils";
import { uploadMimeFor } from "@/lib/upload-media-types";

const API_URL = process.env.NEXT_PUBLIC_API_URL || "http://localhost:8000";
const PARALLEL_PARTS = 3;

interface LinkInfo {
  title: string;
  message: string | null;
  project_name: string;
  folder_name: string | null;
  created_by_name: string | null;
}

interface Item {
  id: string;
  file: File;
  progress: number; // 0..1
  state: "waiting" | "uploading" | "done" | "failed";
  error?: string;
}

async function post<T>(token: string, path: string, body: unknown): Promise<T> {
  const res = await fetch(`${API_URL}/upload-links/public/${encodeURIComponent(token)}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    let detail = `Upload failed (${res.status})`;
    try {
      const j = await res.json();
      if (typeof j?.detail === "string") detail = j.detail;
    } catch {
      /* keep the status */
    }
    throw new Error(detail);
  }
  return res.status === 204 ? (undefined as T) : ((await res.json()) as T);
}

function putPart(url: string, chunk: Blob, onProgress: (sent: number) => void): Promise<string> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", url);
    xhr.upload.onprogress = (e) => onProgress(e.loaded);
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        const etag = xhr.getAllResponseHeaders().split("\r\n").find((l) => l.toLowerCase().startsWith("etag:"));
        resolve(etag ? etag.slice(5).trim() : "");
      } else reject(new Error(`Storage refused a part (${xhr.status})`));
    };
    xhr.onerror = () => reject(new Error("Connection lost"));
    xhr.send(chunk);
  });
}

async function uploadOne(
  token: string,
  file: File,
  sender: { name: string; email: string },
  onProgress: (fraction: number) => void,
): Promise<void> {
  const mime = uploadMimeFor(file.name, file.type);
  if (!mime) throw new Error("This kind of file can't be uploaded");
  const init = await post<{ upload_id: string; s3_key: string; asset_id: string; version_id: string; chunk_size_bytes: number }>(
    token,
    "/initiate",
    {
      original_filename: file.name,
      mime_type: mime,
      file_size_bytes: file.size,
      uploader_name: sender.name,
      uploader_email: sender.email || null,
    },
  );
  const size = init.chunk_size_bytes;
  const count = Math.max(1, Math.ceil(file.size / size));
  const sent = new Array<number>(count).fill(0);
  const parts: { PartNumber: number; ETag: string }[] = [];
  const report = () => onProgress(Math.min(0.99, sent.reduce((a, b) => a + b, 0) / file.size));

  let next = 0;
  const worker = async () => {
    while (next < count) {
      const i = next++;
      const chunk = file.slice(i * size, Math.min(file.size, (i + 1) * size));
      let attempt = 0;
      for (;;) {
        try {
          const { presigned_url } = await post<{ presigned_url: string }>(token, "/presign-part", {
            s3_key: init.s3_key,
            upload_id: init.upload_id,
            part_number: i + 1,
          });
          const etag = await putPart(presigned_url, chunk, (n) => {
            sent[i] = n;
            report();
          });
          sent[i] = chunk.size;
          report();
          parts.push({ PartNumber: i + 1, ETag: etag });
          break;
        } catch (err) {
          attempt += 1;
          sent[i] = 0;
          if (attempt >= 4) throw err;
          await new Promise((r) => setTimeout(r, 1000 * attempt));
        }
      }
    }
  };
  try {
    await Promise.all(Array.from({ length: Math.min(PARALLEL_PARTS, count) }, worker));
    parts.sort((a, b) => a.PartNumber - b.PartNumber);
    await post(token, "/complete", {
      s3_key: init.s3_key,
      upload_id: init.upload_id,
      asset_id: init.asset_id,
      version_id: init.version_id,
      parts,
    });
    onProgress(1);
  } catch (err) {
    post(token, "/abort", { s3_key: init.s3_key, upload_id: init.upload_id, version_id: init.version_id }).catch(() => {});
    throw err;
  }
}

export default function UploadLinkPage() {
  const { token } = useParams<{ token: string }>();
  const [info, setInfo] = React.useState<LinkInfo | null>(null);
  const [gone, setGone] = React.useState(false);
  const [name, setName] = React.useState("");
  const [email, setEmail] = React.useState("");
  const [items, setItems] = React.useState<Item[]>([]);
  const [running, setRunning] = React.useState(false);
  const [dragging, setDragging] = React.useState(false);
  const picker = React.useRef<HTMLInputElement>(null);

  React.useEffect(() => {
    fetch(`${API_URL}/upload-links/public/${encodeURIComponent(token)}`)
      .then(async (res) => {
        if (!res.ok) throw new Error();
        setInfo(await res.json());
        // Whoever left a name on a share link here before: fill it in.
        try {
          const saved = JSON.parse(localStorage.getItem("ff_guest_identity") ?? "null");
          if (saved?.name) setName((n) => n || saved.name);
          if (saved?.email) setEmail((e) => e || saved.email);
        } catch {
          /* nothing saved */
        }
      })
      .catch(() => setGone(true));
  }, [token]);

  const add = (files: FileList | File[]) => {
    const list = Array.from(files).filter((f) => f.size > 0);
    setItems((prev) => [
      ...prev,
      ...list.map((file) => ({ id: `${file.name}-${file.size}-${Math.random().toString(36).slice(2)}`, file, progress: 0, state: "waiting" as const })),
    ]);
  };

  const update = (id: string, patch: Partial<Item>) =>
    setItems((prev) => prev.map((it) => (it.id === id ? { ...it, ...patch } : it)));

  const start = async () => {
    if (!name.trim() || running) return;
    try {
      localStorage.setItem("ff_guest_identity", JSON.stringify({ name: name.trim(), email: email.trim() }));
    } catch {
      /* private mode */
    }
    setRunning(true);
    for (const it of items.filter((i) => i.state === "waiting" || i.state === "failed")) {
      update(it.id, { state: "uploading", progress: 0, error: undefined });
      try {
        await uploadOne(token, it.file, { name: name.trim(), email: email.trim() }, (p) => update(it.id, { progress: p }));
        update(it.id, { state: "done", progress: 1 });
      } catch (err) {
        update(it.id, { state: "failed", error: err instanceof Error ? err.message : "Upload failed" });
      }
    }
    setRunning(false);
  };

  // Leaving mid-upload loses the file in progress: say so.
  React.useEffect(() => {
    if (!running) return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [running]);

  if (gone) {
    return (
      <main className="flex min-h-dvh items-center justify-center bg-bg-primary p-6 text-center">
        <div className="space-y-2">
          <XCircle className="mx-auto h-8 w-8 text-text-tertiary" />
          <p className="text-sm text-text-primary">This upload link isn&apos;t active.</p>
          <p className="text-xs text-text-tertiary">Ask whoever sent it for a new one.</p>
        </div>
      </main>
    );
  }
  if (!info) {
    return (
      <main className="flex min-h-dvh items-center justify-center bg-bg-primary">
        <Loader2 className="h-5 w-5 animate-spin text-text-tertiary" />
      </main>
    );
  }

  const pending = items.filter((i) => i.state === "waiting" || i.state === "failed").length;
  const doneCount = items.filter((i) => i.state === "done").length;

  return (
    <main className="min-h-dvh bg-bg-primary px-4 py-10">
      <div className="mx-auto max-w-xl space-y-6">
        <header className="space-y-1">
          <p className="text-xs text-text-tertiary">
            {info.created_by_name ? `${info.created_by_name} · ` : ""}
            {info.project_name}
            {info.folder_name ? ` / ${info.folder_name}` : ""}
          </p>
          <h1 className="text-xl font-semibold text-text-primary">{info.title}</h1>
          {info.message && <p className="whitespace-pre-line pt-1 text-sm text-text-secondary">{info.message}</p>}
        </header>

        <div className="grid gap-3 sm:grid-cols-2">
          <label className="block space-y-1">
            <span className="text-xs text-text-secondary">Your name</span>
            <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Jamie Composer" disabled={running} />
          </label>
          <label className="block space-y-1">
            <span className="text-xs text-text-secondary">Email (optional)</span>
            <Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="jamie@studio.com" disabled={running} />
          </label>
        </div>

        <div
          role="button"
          tabIndex={0}
          onClick={() => picker.current?.click()}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") picker.current?.click();
          }}
          onDragOver={(e) => {
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragging(false);
            add(e.dataTransfer.files);
          }}
          className={cn(
            "flex cursor-pointer flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed px-6 py-10 text-center transition-colors",
            dragging ? "border-accent bg-accent/5" : "border-border hover:border-text-tertiary",
          )}
        >
          <CloudUpload className="h-8 w-8 text-text-tertiary" />
          <p className="text-sm text-text-primary">Drop files here, or click to choose</p>
          <p className="text-xs text-text-tertiary">Video, audio, images and PDFs</p>
          <input
            ref={picker}
            type="file"
            multiple
            className="hidden"
            onChange={(e) => {
              if (e.target.files) add(e.target.files);
              e.target.value = "";
            }}
          />
        </div>

        {items.length > 0 && (
          <ul className="divide-y divide-border rounded-xl border border-border">
            {items.map((it) => (
              <li key={it.id} className="flex items-center gap-3 px-3 py-2.5">
                <FileIcon className="h-4 w-4 shrink-0 text-text-tertiary" />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate text-sm text-text-primary">{it.file.name}</span>
                    <span className="shrink-0 text-[11px] text-text-tertiary">{formatBytes(it.file.size)}</span>
                  </div>
                  {it.state === "uploading" && (
                    <div className="mt-1.5 h-1 overflow-hidden rounded-full bg-bg-tertiary">
                      <div className="h-full rounded-full bg-accent transition-[width]" style={{ width: `${Math.round(it.progress * 100)}%` }} />
                    </div>
                  )}
                  {it.state === "failed" && <p className="mt-0.5 text-[11px] text-status-error">{it.error}</p>}
                </div>
                {it.state === "done" && <CheckCircle2 className="h-4 w-4 shrink-0 text-status-success" />}
                {it.state === "uploading" && (
                  <span className="shrink-0 font-mono text-[11px] text-text-secondary">{Math.round(it.progress * 100)}%</span>
                )}
                {(it.state === "waiting" || it.state === "failed") && !running && (
                  <button
                    type="button"
                    onClick={() => setItems((prev) => prev.filter((p) => p.id !== it.id))}
                    className="shrink-0 text-xs text-text-tertiary hover:text-text-primary"
                  >
                    Remove
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}

        <div className="flex items-center justify-between gap-3">
          <p className="text-xs text-text-tertiary">
            {doneCount > 0 && !running && pending === 0
              ? `Sent ${doneCount} file${doneCount === 1 ? "" : "s"}. Thank you!`
              : running
                ? "Keep this page open until it finishes."
                : ""}
          </p>
          <Button onClick={start} disabled={!name.trim() || pending === 0 || running}>
            {running ? "Sending…" : pending > 0 ? `Send ${pending} file${pending === 1 ? "" : "s"}` : "Send"}
          </Button>
        </div>
      </div>
    </main>
  );
}
