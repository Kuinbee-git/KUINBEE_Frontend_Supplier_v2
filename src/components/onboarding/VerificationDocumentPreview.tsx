"use client";

import { useEffect, useRef, useState } from "react";
import Image from "next/image";
import { loadVerificationPreview } from "@/lib/api/supplier-onboarding";
import { DashboardButton } from "@/components/dashboard/ui/dashboard-button";

export function VerificationDocumentPreview({ documentId, close }: { documentId: string; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [page, setPage] = useState(1);
  const [pages, setPages] = useState(1);
  const [image, setImage] = useState("");
  const [error, setError] = useState("");

  useEffect(() => { dialog.current?.showModal(); }, []);
  useEffect(() => {
    const controller = new AbortController();
    let url = "";
    loadVerificationPreview(documentId, page, controller.signal)
      .then(result => {
        if (controller.signal.aborted) return;
        url = URL.createObjectURL(result.image);
        setImage(url);
        setPages(result.pages);
      })
      .catch(e => {
        if (!controller.signal.aborted) setError(e instanceof Error ? e.message : "The preview is unavailable.");
      });
    return () => { controller.abort(); if (url) URL.revokeObjectURL(url); };
  }, [documentId, page]);

  function changePage(next: number) {
    setImage("");
    setError("");
    setPage(next);
  }

  return (
    <dialog ref={dialog} onClose={close} aria-label="Verification document"
      className="m-auto max-h-[90dvh] w-[min(92vw,56rem)] space-y-4 overflow-auto rounded-xl border bg-background p-4 text-foreground backdrop:bg-black/65">
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-lg font-semibold">Verification document</h2>
        <DashboardButton type="button" onClick={close}>Close</DashboardButton>
      </div>
      {error && <p role="alert">{error}</p>}
      {image ? (
        <Image unoptimized src={image} width={1600} height={1600}
          alt={`Verification document page ${page}`} className="mx-auto h-auto max-w-full rounded border" />
      ) : !error && <p role="status">Preparing page…</p>}
      {pages > 1 && (
        <div className="flex items-center justify-between gap-3">
          <DashboardButton type="button" disabled={page <= 1 || (!image && !error)} onClick={() => changePage(page - 1)}>Previous</DashboardButton>
          <span>Page {page} of {pages}</span>
          <DashboardButton type="button" disabled={page >= pages || (!image && !error)} onClick={() => changePage(page + 1)}>Next</DashboardButton>
        </div>
      )}
    </dialog>
  );
}
