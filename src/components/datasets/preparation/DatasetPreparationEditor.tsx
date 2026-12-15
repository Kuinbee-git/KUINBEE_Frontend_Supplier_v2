"use client";

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import Link from "next/link";
import { CatalogueEntryPanel } from "@/components/catalogue/CatalogueEntryPanel";
import { supplierCatalogueApi } from "@/lib/api/catalogue-imports";
import {
  DATASET_UPLOAD_CHOICES,
  DATASET_ENQUIRY_NOTICE,
  DATASET_MODALITIES,
  DatasetPreparationMetadataSchema,
  type DatasetPreparationMetadata,
  type DatasetPreparationResponse,
} from "@kuinbee/dataset-preparation-contracts";
import { useComponentRequest } from "@/hooks/useComponentRequest";
import { useAuthStore } from "@/store/auth.store";
import {
  readPreparationSave,
  retainPreparationSave,
  clearPreparationSave,
  uncertainPreparationSave,
  type PreparationSaveOperation,
} from "@/lib/datasets/preparation-save-command";
import { usePreparationWorkflow } from "@/hooks/usePreparationWorkflow";
import type { DatasetEditBase } from "@/lib/api/dataset-workflow";
import {
  preparationApi,
  PreparationApiError,
} from "@/lib/api/dataset-preparations";
import {
  DashboardButton,
  DashboardCard,
  DashboardFormActions,
} from "@/components/dashboard";
import {
  DatasetPageHeader,
  DatasetWorkspace,
} from "@/components/datasets/workspace/DatasetWorkspace";
import { DATASET_TYPES } from "@/constants/dataset.constants";
import { PreparationCatalogPicker } from "./PreparationCatalogPicker";
import { PreparationCoverageFields } from "./PreparationCoverageFields";
import { PreparationDiscoveryFields } from "./PreparationDiscoveryFields";
import { PreparationReview } from "./PreparationReview";
import { PreparationFilesPanel } from "./PreparationFilesPanel";
import { PreparationManagedTables } from "./PreparationManagedTables";
import { datasetActionError } from "@/lib/datasets/dataset-action-error";
import {
  datasetPreparationStepForField,
  focusDatasetPreparationField,
} from "@/lib/datasets/dataset-readiness-navigation";
import { PreparationWorkflowPanel } from "./PreparationWorkflowPanel";
import { PreparationFrozenSubmission } from "./PreparationFrozenSubmission";
import { PreparationStepHelp } from "./PreparationStepHelp";
import {
  PreparationField,
  PreparationGrid,
  PreparationProfileFields,
  PreparationQuantities,
  PreparationSection,
  PreparationSelect,
  type PreparationUpdate,
} from "./PreparationFields";

const steps = ["Basics", "Files & contents", "Dataset details", "Review draft"];
const equal = (a: unknown, b: unknown) =>
  JSON.stringify(a) === JSON.stringify(b);
const subscribeHydration = () => () => {};
const browserReady = () => true;
const serverNotReady = () => false;
function changesBetween(
  before: DatasetPreparationMetadata,
  after: DatasetPreparationMetadata
) {
  return Object.fromEntries(
    Object.entries(after).filter(
      ([key, value]) =>
        !equal(before[key as keyof DatasetPreparationMetadata], value)
    )
  ) as Partial<DatasetPreparationMetadata>;
}
function reapplyLocal(
  before: unknown,
  local: unknown,
  latest: unknown
): unknown {
  if (equal(before, local)) return latest;
  if (local && typeof local === "object" && !Array.isArray(local)) {
    const base =
      before && typeof before === "object" && !Array.isArray(before)
        ? (before as Record<string, unknown>)
        : {};
    const next = local as Record<string, unknown>;
    const result =
      latest && typeof latest === "object" && !Array.isArray(latest)
        ? { ...(latest as Record<string, unknown>) }
        : {};
    for (const [key, value] of Object.entries(next))
      if (!equal(base[key], value))
        result[key] = reapplyLocal(base[key], value, result[key]);
    return result;
  }
  return local;
}
function metadataForSave(metadata: DatasetPreparationMetadata) {
  const profiles = metadata.profiles
    ? { ...metadata.profiles }
    : metadata.profiles;
  for (const key of ["audio", "text"] as const) {
    const profile = profiles?.[key];
    if (profile?.languages)
      profiles![key] = {
        ...profile,
        languages: profile.languages
          .map((language) => language.trim())
          .filter(Boolean),
      };
  }
  return DatasetPreparationMetadataSchema.parse({
    ...metadata,
    profiles,
    ...(metadata.tags !== undefined
      ? { tags: metadata.tags.map((value) => value.trim()).filter(Boolean) }
      : {}),
  });
}
type Pending = PreparationSaveOperation;

type EditorProps = {
  draftId?: string;
  onCreated?: (id: string) => void;
  onExit?: () => void;
};
export function DatasetPreparationEditor(props: EditorProps) {
  const actorId = useAuthStore((state) => state.user?.id);
  return (
    <PreparationEditor
      key={`${actorId}:${props.draftId ?? "new"}`}
      {...props}
      actorId={actorId}
    />
  );
}
function PreparationEditor({
  draftId,
  onCreated,
  onExit,
  actorId,
}: EditorProps & { actorId?: string }) {
  const hydrated = useSyncExternalStore(
    subscribeHydration,
    browserReady,
    serverNotReady
  );
  const [metadata, setMetadata] = useState<DatasetPreparationMetadata>({
    title: "",
  });
  const [saved, setSaved] = useState<DatasetPreparationResponse | null>(null);
  const [step, setStep] = useState(0);
  const [issueFocus, setIssueFocus] = useState<{ field: string } | null>(null);
  const editorRef = useRef<HTMLDivElement>(null);
  const [loading, setLoading] = useState(true);
  const [recoveryReady, setRecoveryReady] = useState(false);
  const [saving, setSaving] = useState(false);
  const [retryPending, setRetryPending] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [latest, setLatest] = useState<DatasetPreparationResponse | null>(null);
  const [replayBase, setReplayBase] =
    useState<DatasetPreparationMetadata | null>(null);
  const [error, setError] = useState("");
  const [filesWriting, setFilesWriting] = useState(false);
  const [filesUncertain, setFilesUncertain] = useState(false);
  const [fileInputsDirty, setFileInputsDirty] = useState(false);
  const [uploadsActive, setUploadsActive] = useState(false);
  const [editBase, setEditBase] = useState<DatasetEditBase | null>(null);
  const editBaseRef = useRef<DatasetEditBase | null>(null);
  const onWorkflowBase = useCallback(
    (base: DatasetEditBase, current: DatasetPreparationResponse) => {
      const previous = editBaseRef.current;
      const previousMetadata =
        previous?.context.preparationGeneration === current.generation
          ? previous.metadata
          : current.metadata;
      editBaseRef.current = base;
      setEditBase(base);
      setMetadata((input) =>
        DatasetPreparationMetadataSchema.parse(
          reapplyLocal(previousMetadata, input, base.metadata)
        )
      );
    },
    []
  );
  const onWorkflowSaved = useCallback(
    (current: DatasetPreparationResponse) => {
      const before = editBaseRef.current?.metadata ?? saved?.metadata;
      editBaseRef.current = null;
      setEditBase(null);
      setSaved(current);
      setMetadata((input) =>
        DatasetPreparationMetadataSchema.parse(
          reapplyLocal(before ?? input, input, current.metadata)
        )
      );
    },
    [saved]
  );
  const pauseActiveUpload = useRef<(() => void) | null>(null);
  const onUploadActivity = useCallback((value: boolean, pause?: () => void) => {
    pauseActiveUpload.current = value && pause ? pause : null;
    setUploadsActive(value);
  }, []);
  const onFilesMetadataChanged = useCallback(() => {
    setConflict(true);
    setReplayBase(null);
    setError(
      "Saved Dataset details changed while reading files. Your local answers are retained; review the latest saved draft before continuing."
    );
  }, []);
  const pending = useRef<Pending | null>(null);
  const recoveryBaseline = useRef<DatasetPreparationMetadata | null>(null);
  const busy = useRef(false);
  const errorRef = useRef<HTMLDivElement>(null);
  const update: PreparationUpdate = (change) =>
    setMetadata((previous) => change(previous));
  const baseline =
    editBase && editBase.context.preparationGeneration === saved?.generation
      ? editBase.metadata
      : saved?.metadata;
  const dirty = !saved
    ? Boolean(metadata.title || Object.keys(metadata).length > 1)
    : !equal(metadata, baseline);
  const workflow = usePreparationWorkflow({
    saved: saved?.legacyBaseFingerprint ? null : saved,
    metadataUnsettled: saving || retryPending || conflict,
    metadataDirty: dirty,
    filesUnsettled: filesWriting || filesUncertain,
    uploadsActive,
    onSaved: onWorkflowSaved,
    onBase: onWorkflowBase,
  });
  const invalidateWorkflow = workflow.invalidate;
  const onFilesWriting = useCallback(
    (value: boolean) => {
      if (value) invalidateWorkflow();
      setFilesWriting(value);
    },
    [invalidateWorkflow]
  );
  const onFilesUncertain = useCallback(
    (value: boolean) => {
      if (value) invalidateWorkflow();
      setFilesUncertain(value);
    },
    [invalidateWorkflow]
  );
  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      if (!actorId) throw Error("Sign in before opening or saving a draft.");
      const retained = readPreparationSave(actorId, draftId);
      if (retained) {
        pending.current = retained.operation;
        recoveryBaseline.current = retained.baseline;
        setRetryPending(true);
        setMetadata(retained.metadata);
      }
      setRecoveryReady(true);
      if (draftId) {
        const result = await preparationApi.get(draftId);
        if (useAuthStore.getState().user?.id !== actorId) return;
        setSaved(result);
        if (!retained) setMetadata(result.metadata);
      }
    } catch (failure) {
      setError(
        failure instanceof Error
          ? failure.message
          : "The saved draft could not be loaded."
      );
    } finally {
      setLoading(false);
    }
  }, [actorId, draftId]);
  useComponentRequest(load, [actorId, draftId]);
  useEffect(() => {
    if (
      !dirty &&
      !retryPending &&
      !filesUncertain &&
      !filesWriting &&
      !fileInputsDirty &&
      !uploadsActive &&
      !workflow.priceDirty &&
      !workflow.pending &&
      !workflow.writing
    )
      return;
    const guard = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    const guardLink = (event: MouseEvent) => {
      if (
        event.defaultPrevented ||
        event.ctrlKey ||
        event.metaKey ||
        event.shiftKey ||
        event.altKey
      )
        return;
      const link =
        event.target instanceof Element
          ? (event.target.closest("a[href]") as HTMLAnchorElement | null)
          : null;
      if (!link || link.target === "_blank") return;
      const target = new URL(link.href, window.location.href);
      if (
        target.pathname === window.location.pathname &&
        target.search === window.location.search
      )
        return;
      if (
        !window.confirm(
          uploadsActive
            ? "Leave this page and pause the active file transfer? Save any unsaved answers before leaving. You can reselect the original file to resume later."
            : "Leave without saving your current input?"
        )
      ) {
        event.preventDefault();
        event.stopPropagation();
      }
    };
    window.addEventListener("beforeunload", guard);
    document.addEventListener("click", guardLink, true);
    return () => {
      window.removeEventListener("beforeunload", guard);
      document.removeEventListener("click", guardLink, true);
    };
  }, [
    dirty,
    retryPending,
    filesUncertain,
    filesWriting,
    fileInputsDirty,
    uploadsActive,
    workflow.priceDirty,
    workflow.pending,
    workflow.writing,
  ]);
  useEffect(() => {
    if (error) errorRef.current?.focus();
  }, [error]);

  async function save(): Promise<DatasetPreparationResponse | null> {
    if (
      !hydrated ||
      !recoveryReady ||
      busy.current ||
      loading ||
      conflict ||
      filesWriting ||
      filesUncertain ||
      workflow.pending ||
      workflow.writing ||
      workflow.reconciliationRequired ||
      (draftId && saved?.id !== draftId)
    )
      return null;
    busy.current = true;
    setSaving(true);
    setError("");
    let persisted = false;
    try {
      if (!pending.current) {
        const normalized = metadataForSave(metadata);
        if (saved) {
          if (workflow.readOnly) {
            if (dirty)
              throw new Error(
                "This submitted proposal is read-only. Your local answers are retained."
              );
            return saved;
          }
          const currentBase =
            editBaseRef.current?.context.preparationGeneration ===
            saved.generation
              ? editBaseRef.current
              : null;
          const changes = changesBetween(
            currentBase?.metadata ?? saved.metadata,
            normalized
          );
          // Older saved preparations bind their existing identity through an
          // explicit Save, including a no-change title. Reads never create it.
          if (
            !Object.keys(changes).length &&
            (workflow.unbound || saved.legacyBaseFingerprint)
          )
            changes.title = normalized.title;
          if (!Object.keys(changes).length) {
            setMetadata(currentBase?.metadata ?? saved.metadata);
            return saved;
          }
          pending.current = {
            kind: "patch",
            id: saved.id,
            body: {
              requestId: crypto.randomUUID(),
              expectedGeneration: saved.generation,
              ...(saved.legacyBaseFingerprint
                ? { legacyBaseFingerprint: saved.legacyBaseFingerprint }
                : {}),
              ...(currentBase?.context.precondition
                ? { editContext: currentBase.context.precondition }
                : {}),
              changes,
            },
          };
        } else
          pending.current = {
            kind: "create",
            body: { requestId: crypto.randomUUID(), metadata: normalized },
          };
      }
      const operation = pending.current;
      if (!actorId || useAuthStore.getState().user?.id !== actorId)
        throw new PreparationApiError(
          "Sign in with the supplier account that started this save.",
          "SESSION_CHANGED",
          401
        );
      if (!retryPending) recoveryBaseline.current = saved?.metadata ?? null;
      retainPreparationSave(
        actorId,
        operation.kind === "patch" ? operation.id : undefined,
        operation,
        metadataForSave(metadata),
        recoveryBaseline.current
      );
      persisted = true;
      workflow.invalidate();
      const wasRetry = retryPending;
      const result =
        operation.kind === "create"
          ? await preparationApi.create(operation.body)
          : await preparationApi.patch(operation.id, operation.body);
      if (useAuthStore.getState().user?.id !== actorId)
        throw new PreparationApiError(
          "Your account changed while saving. Return with the original supplier account to confirm the saved request.",
          "SESSION_CHANGED",
          401
        );
      clearPreparationSave(
        actorId,
        operation.kind === "patch" ? operation.id : undefined,
        operation
      );
      pending.current = null;
      setRetryPending(false);
      setSaved(result);
      setMetadata(result.metadata);
      editBaseRef.current = null;
      setEditBase(null);
      if (operation.kind === "create") onCreated?.(result.id);
      if (wasRetry) {
        try {
          const current = await preparationApi.get(result.id);
          if (current.generation > result.generation) {
            setReplayBase(
              recoveryBaseline.current ?? saved?.metadata ?? { title: "" }
            );
            setLatest(current);
            setConflict(true);
            setError(
              "Your save was acknowledged, but a newer save also exists. Review the latest draft before continuing."
            );
            return null;
          }
        } catch {
          setError(
            "Your save was acknowledged. The current server version could not be refreshed; this screen shows your last acknowledgement."
          );
        }
      }
      return result;
    } catch (failure) {
      if (failure instanceof PreparationApiError) {
        if (failure.code === "DRAFT_CHANGED") {
          if (actorId && pending.current)
            clearPreparationSave(
              actorId,
              pending.current.kind === "patch" ? pending.current.id : undefined,
              pending.current
            );
          pending.current = null;
          setRetryPending(false);
          setReplayBase(null);
          setConflict(true);
        } else if (uncertainPreparationSave(failure))
          setRetryPending(Boolean(pending.current));
        else {
          if (actorId && pending.current)
            clearPreparationSave(
              actorId,
              pending.current.kind === "patch" ? pending.current.id : undefined,
              pending.current
            );
          pending.current = null;
          setRetryPending(false);
        }
        setError(datasetActionError(failure));
      } else {
        // A failure before dispatch has no retained command. A failure after
        // persistence keeps the original command and answers for exact replay.
        if (persisted) setRetryPending(true);
        else pending.current = null;
        const details =
          failure &&
          typeof failure === "object" &&
          "issues" in failure &&
          Array.isArray(failure.issues)
            ? (failure.issues[0] as {
                path?: (string | number)[];
                message?: string;
              })
            : null;
        const field = details?.path?.join(".");
        if (field) {
          setStep(datasetPreparationStepForField(field));
          setIssueFocus({ field });
        }
        setError(
          details
            ? `${details.path?.join(".")}: ${details.message}`
            : failure instanceof Error
              ? failure.message
              : "Some provided values need correction. Your input has been retained."
        );
      }
      return null;
    } finally {
      busy.current = false;
      setSaving(false);
    }
  }
  async function saveAll(): Promise<DatasetPreparationResponse | null> {
    const result = await save();
    if (!result) return null;
    if (
      result.metadata.uploadChoice !== "METADATA_ONLY" &&
      workflow.priceDirty &&
      !(await workflow.savePricing(result))
    )
      return null;
    return result;
  }
  async function reviewLatest() {
    if (!saved) return;
    setSaving(true);
    try {
      setLatest(await preparationApi.get(saved.id));
    } catch (failure) {
      setError(
        failure instanceof Error
          ? failure.message
          : "Latest saved draft could not be loaded."
      );
    } finally {
      setSaving(false);
    }
  }
  const unavailableExisting = Boolean(draftId && saved?.id !== draftId);
  const locked =
    !hydrated ||
    !recoveryReady ||
    loading ||
    saving ||
    retryPending ||
    unavailableExisting ||
    filesWriting ||
    workflow.writing ||
    workflow.reconciliationRequired ||
    Boolean(workflow.pending);
  const fieldsLocked = locked || workflow.readOnly;
  const metadataOnly = metadata.uploadChoice === "METADATA_ONLY";
  // Keep the existing field-to-step IDs stable when the file step is absent.
  const visibleSteps = metadataOnly ? [0, 2, 3] : [0, 1, 2, 3];
  const modeConflict =
    uploadsActive || fileInputsDirty || filesUncertain
      ? "Finish or cancel uploads and apply or discard unsaved file changes before choosing Metadata only."
      : workflow.priceDirty || workflow.priceConflict || workflow.price?.isPaid
        ? "Resolve your price in Review draft before choosing Metadata only."
        : metadata.fullCollectionOffer
          ? "This draft has an existing sample offer. Resolve that offer before choosing Metadata only."
          : null;
  const activeStep =
    workflow.readOnly || workflow.pending || workflow.reconciliationRequired
      ? 3
      : metadataOnly && step === 1
        ? 2
        : step;
  const position = visibleSteps.indexOf(activeStep);
  useEffect(() => {
    if (
      !issueFocus ||
      activeStep !== datasetPreparationStepForField(issueFocus.field)
    )
      return;
    const frame = requestAnimationFrame(() => {
      if (editorRef.current)
        focusDatasetPreparationField(editorRef.current, issueFocus.field);
      setIssueFocus(null);
    });
    return () => cancelAnimationFrame(frame);
  }, [activeStep, issueFocus]);
  const hasSample =
    metadata.uploadChoice === "SAMPLE_ONLY" ||
    metadata.uploadChoice === "FULL_AND_SAMPLE";
  const hasFull =
    metadata.uploadChoice === "FULL_ONLY" ||
    metadata.uploadChoice === "FULL_AND_SAMPLE";
  const setCommon = <K extends keyof DatasetPreparationMetadata>(
    key: K,
    value: DatasetPreparationMetadata[K]
  ) => update((previous) => ({ ...previous, [key]: value }));
  const sample = metadata.sample ?? {};
  const setSample = (
    key: keyof NonNullable<DatasetPreparationMetadata["sample"]>,
    value: string | null
  ) =>
    update((previous) => ({
      ...previous,
      sample: { ...(previous.sample ?? {}), [key]: value },
    }));
  const moveToField = (field?: string) => {
    if (locked || filesUncertain || workflow.readOnly) return;
    setStep(datasetPreparationStepForField(field));
    setIssueFocus({ field: field ?? "files" });
  };

  return (
    <DatasetWorkspace className="dataset-proposal-workspace max-w-[80rem]">
      <DatasetPageHeader
        title={
          workflow.readOnly
            ? "Submitted proposal"
            : draftId || saved
              ? "Edit draft proposal"
              : "Create proposal"
        }
        description={
          workflow.readOnly
            ? metadataOnly
              ? "View the submitted listing and its current review status."
              : "View the submitted contents and current review status. Pricing corrections follow their own review."
            : "Save a draft and complete it step by step. Saving does not submit it for review."
        }
        action={
          <div className="flex flex-wrap gap-3">
            <DashboardButton asChild variant="outline" size="compact">
              <Link href="/dashboard/datasets">Draft proposals</Link>
            </DashboardButton>
          </div>
        }
      />
      <DashboardCard
        ref={editorRef}
        className="dataset-preparation-panel overflow-hidden"
        data-proposal-panel="true"
      >
        <div
          role="status"
          aria-live="polite"
          data-preparation-status="true"
          data-saved-id={saved?.id}
          data-saved-generation={saved?.generation}
          className="border-b border-border px-4 py-3 text-sm sm:px-6"
        >
          {loading
            ? "Loading saved draft…"
            : saving
              ? "Saving draft…"
              : retryPending
                ? "Save not confirmed — retry required"
                : workflow.pending
                  ? "Proposal request not confirmed — retry required"
                  : dirty || workflow.priceDirty
                    ? "Unsaved changes"
                    : saved
                      ? workflow.readOnly
                        ? "Submitted proposal · content read-only"
                        : "Draft saved"
                      : "Not saved yet"}
          {saved && !loading && (
            <span className="ml-2 text-muted-foreground">
              Last saved {new Date(saved.updatedAt).toLocaleString()}
            </span>
          )}
          {filesUncertain && (
            <span className="ml-2 text-muted-foreground">
              Files need confirmation or refresh
            </span>
          )}
        </div>
        <PreparationStepHelp step={activeStep} metadataOnly={metadataOnly} />
        {saved?.legacyBaseFingerprint && (
          <p
            role="status"
            className="border-b border-border px-4 py-3 text-sm sm:px-6"
          >
            Continue your earlier draft here. Save once to use the updated
            review steps. Your Dataset number and existing details stay with
            this proposal.
          </p>
        )}
        {error && (
          <div
            ref={errorRef}
            tabIndex={-1}
            role="alert"
            className="m-4 space-y-3 rounded-lg border border-destructive p-4 text-sm sm:mx-6"
          >
            <p>{error}</p>
            {!saved && draftId && (
              <DashboardButton variant="outline" type="button" onClick={load}>
                Reload saved draft
              </DashboardButton>
            )}
            {retryPending && (
              <p>
                Your input is retained. Retry uses the same save request;
                editing is paused until its result is confirmed.
              </p>
            )}
            {conflict && (
              <>
                <p>
                  Another save changed this draft. Your local answers have been
                  kept.
                </p>
                <DashboardButton
                  variant="outline"
                  type="button"
                  disabled={saving}
                  onClick={reviewLatest}
                >
                  Review latest saved draft
                </DashboardButton>
              </>
            )}
          </div>
        )}
        {latest && saved && (
          <PreparationSection
            title="Resolve the changed draft"
            help="Choose explicitly. Using your changes may replace the same fields changed in the newer draft; fields you did not edit are retained."
          >
            <p>
              Latest saved title: <strong>{latest.metadata.title}</strong>
            </p>
            <div className="flex flex-wrap gap-3">
              <DashboardButton
                variant="outline"
                type="button"
                onClick={() => {
                  setMetadata(latest.metadata);
                  setSaved(latest);
                  setLatest(null);
                  setReplayBase(null);
                  setConflict(false);
                  setError("");
                }}
              >
                Use latest saved draft
              </DashboardButton>
              <DashboardButton
                variant="outline"
                type="button"
                onClick={() => {
                  setMetadata(
                    DatasetPreparationMetadataSchema.parse(
                      reapplyLocal(
                        replayBase ?? saved.metadata,
                        metadata,
                        latest.metadata
                      )
                    )
                  );
                  setSaved(latest);
                  setLatest(null);
                  setReplayBase(null);
                  setConflict(false);
                  setError("");
                }}
              >
                Reapply my changes to latest draft
              </DashboardButton>
            </div>
          </PreparationSection>
        )}
        <nav
          aria-label="Proposal creation steps"
          className={
            metadataOnly
              ? "grid grid-cols-1 gap-2 border-b border-border bg-muted/20 px-4 py-4 sm:grid-cols-3 sm:px-6"
              : "grid grid-cols-2 gap-2 border-b border-border bg-muted/20 px-4 py-4 sm:grid-cols-4 sm:px-6"
          }
        >
          {visibleSteps.map((index, number) => (
            <DashboardButton
              variant={activeStep === index ? "default" : "outline"}
              type="button"
              key={index}
              aria-current={activeStep === index ? "step" : undefined}
              className="h-auto min-h-10 whitespace-normal px-3 py-2 text-left"
              disabled={
                locked || filesUncertain || (workflow.readOnly && index !== 3)
              }
              onClick={() => setStep(index)}
            >
              {number + 1}. {steps[index]}
            </DashboardButton>
          ))}
        </nav>
        {workflow.readOnly && (
          <div
            className="border-b border-border px-4 py-3 text-sm sm:px-6"
            role="status"
          >
            This proposal is submitted. Open Review draft to see the submitted
            details.
          </div>
        )}
        {editBase?.metadataSource === "FROZEN_BASE" && !workflow.readOnly && (
          <div
            className="border-b border-border px-4 py-3 text-sm sm:px-6"
            role="status"
          >
            Corrections start from the exact{" "}
            {editBase.context.precondition?.mode === "INITIALIZE" &&
            editBase.context.precondition.context === "APPROVED_REEDIT"
              ? "approved"
              : "reviewed"}{" "}
            proposal. Your first change creates the correction draft; viewing it
            does not change saved files or access.
          </div>
        )}
        {!metadataOnly && workflow.managed && saved && (
          <div
            className="min-w-0 px-4 py-4 sm:px-6"
            hidden={activeStep !== 1 && !filesUncertain && !fileInputsDirty}
          >
            <PreparationManagedTables
              key={saved.id}
              saved={saved}
              base={editBase}
              active={activeStep === 1}
              blocked={fieldsLocked || conflict}
              metadataDirty={dirty}
              onWritingChange={onFilesWriting}
              onUncertainChange={onFilesUncertain}
              onDirtyChange={setFileInputsDirty}
              onAccepted={async () => {
                const current = await preparationApi.get(saved.id);
                onWorkflowSaved(current);
                if (!(await workflow.refresh(current)))
                  throw new Error(
                    "The table change was saved, but the current edit context could not be loaded. Refresh the saved table context before continuing."
                  );
              }}
            />
          </div>
        )}
        {activeStep === 0 && saved && !workflow.managed && (
          <CatalogueEntryPanel
            api={supplierCatalogueApi}
            draftId={saved.id}
            generation={saved.generation}
            disabled={fieldsLocked || dirty}
            onSaved={async () => {
              const current = await preparationApi.get(saved.id);
              onWorkflowSaved(current);
              await workflow.refresh(current);
            }}
          />
        )}
        <fieldset
          disabled={fieldsLocked}
          data-dataset-step={activeStep}
          className="min-w-0 space-y-8 p-5 sm:p-6"
          hidden={activeStep === 3}
        >
          <legend className="sr-only">{steps[activeStep]}</legend>
          {activeStep === 0 && (
            <PreparationGrid>
              <PreparationSection
                title="Basics"
                className="lg:col-span-7"
                help="Start with a title. You can save now and complete the remaining information step by step."
              >
                <PreparationField
                  field="title"
                  label="Dataset title"
                  multiline={false}
                  maxLength={200}
                  value={metadata.title}
                  onChange={(value) => setCommon("title", value ?? "")}
                  disabled={workflow.managed}
                />
                <fieldset
                  data-dataset-field="uploadChoice"
                  className="space-y-3"
                  disabled={workflow.managed}
                >
                  <legend className="mb-2 text-sm font-medium">
                    How would you like to list your dataset?
                  </legend>
                  {DATASET_UPLOAD_CHOICES.map((choice) => (
                    <label
                      key={choice.value}
                      data-selected={metadata.uploadChoice === choice.value}
                      className="preparation-choice flex cursor-pointer items-start gap-3 rounded-lg border border-transparent p-3"
                    >
                      <input
                        type="radio"
                        className="mt-1 shrink-0 accent-[var(--dashboard-indicator)]"
                        name="upload-choice"
                        value={choice.value}
                        checked={metadata.uploadChoice === choice.value}
                        disabled={
                          choice.value === "METADATA_ONLY" &&
                          Boolean(modeConflict)
                        }
                        onChange={() => setCommon("uploadChoice", choice.value)}
                      />
                      <span>
                        <span className="block font-medium">
                          {choice.label}
                        </span>
                        <span className="block text-xs text-muted-foreground">
                          {choice.help}
                          {choice.value === "METADATA_ONLY" && modeConflict && (
                            <span className="mt-1 block font-medium text-foreground">
                              {modeConflict}
                            </span>
                          )}
                        </span>
                      </span>
                    </label>
                  ))}
                </fieldset>{" "}
                <div className="border-t border-border pt-5">
                  <fieldset
                    data-dataset-field="modalities"
                    className="space-y-2"
                  >
                    <legend className="mb-2 text-sm font-medium">
                      Main types of data
                    </legend>
                    <p className="text-xs text-muted-foreground">
                      Choose one or more. Category and encoding are separate;
                      changing types keeps your earlier answers.
                    </p>
                    <div className="grid gap-3 sm:grid-cols-2">
                      {DATASET_MODALITIES.map((modality) => (
                        <label
                          key={modality.value}
                          data-selected={
                            metadata.modalities?.includes(modality.value) ??
                            false
                          }
                          className="preparation-choice flex items-start gap-2 rounded-lg border border-transparent p-3"
                        >
                          <input
                            type="checkbox"
                            className="mt-1 shrink-0 accent-[var(--dashboard-indicator)]"
                            checked={
                              metadata.modalities?.includes(modality.value) ??
                              false
                            }
                            onChange={(event) =>
                              update((previous) => ({
                                ...previous,
                                modalities: event.target.checked
                                  ? [
                                      ...(previous.modalities ?? []),
                                      modality.value,
                                    ]
                                  : (previous.modalities ?? []).filter(
                                      (value) => value !== modality.value
                                    ),
                              }))
                            }
                          />
                          <span>
                            <span className="block text-sm font-medium">
                              {modality.label}
                            </span>
                            <span className="block text-xs text-muted-foreground">
                              {modality.help}
                            </span>
                          </span>
                        </label>
                      ))}
                    </div>
                  </fieldset>{" "}
                </div>
                <div className="border-t border-border pt-5">
                  <fieldset data-dataset-field="contexts" className="space-y-2">
                    <legend className="text-sm font-medium">
                      Additional context (optional)
                    </legend>
                    <p className="text-xs text-muted-foreground">
                      These options add questions in Dataset details. Leave both
                      unchecked when neither applies to your collection.
                    </p>
                    {(
                      [
                        ["HEALTHCARE", "Healthcare content"],
                        ["EGOCENTRIC", "Egocentric / first-person capture"],
                      ] as const
                    ).map(([value, label]) => (
                      <label key={value} className="flex items-center gap-2">
                        <input
                          type="checkbox"
                          className="shrink-0 accent-[var(--dashboard-indicator)]"
                          checked={metadata.contexts?.includes(value) ?? false}
                          onChange={(event) =>
                            update((previous) => ({
                              ...previous,
                              contexts: event.target.checked
                                ? [...(previous.contexts ?? []), value]
                                : (previous.contexts ?? []).filter(
                                    (item) => item !== value
                                  ),
                            }))
                          }
                        />
                        {label}
                      </label>
                    ))}
                  </fieldset>
                  <p className="text-sm text-muted-foreground">
                    Healthcare describes the domain across tables, images, audio
                    and other data. Egocentric describes a first-person capture
                    perspective. Select either when it applies to this
                    collection.
                  </p>{" "}
                </div>
              </PreparationSection>
              <PreparationSection
                title={
                  metadataOnly
                    ? "Category & source"
                    : "Category, source & license"
                }
                className="lg:col-span-5"
                help={
                  metadataOnly
                    ? "Describe the subject and source of your collection."
                    : "Describe the subject and source of your collection, then record its stated license."
                }
              >
                <div className="grid gap-6">
                  <PreparationCatalogPicker
                    field="primaryCategoryId"
                    kind="categories"
                    value={metadata.primaryCategoryId}
                    onChange={(value) =>
                      update((previous) => ({
                        ...previous,
                        primaryCategoryId: value,
                        ...(value &&
                        previous.secondaryCategoryIds?.includes(value)
                          ? {
                              secondaryCategoryIds:
                                previous.secondaryCategoryIds.filter(
                                  (id) => id !== value
                                ),
                            }
                          : {}),
                      }))
                    }
                    disabled={fieldsLocked || workflow.managed}
                  />
                  <PreparationCatalogPicker
                    field="sourceId"
                    kind="sources"
                    value={metadata.sourceId}
                    onChange={(value) => setCommon("sourceId", value)}
                    disabled={fieldsLocked || workflow.managed}
                  />
                </div>
                {metadataOnly ? (
                  <div className="space-y-1 rounded-lg border border-border bg-muted/20 p-4 text-sm">
                    <p className="font-medium">Pricing by enquiry</p>
                    <p className="text-muted-foreground">
                      Buyers can contact Kuinbee about your collection.{" "}
                      {DATASET_ENQUIRY_NOTICE}
                    </p>
                  </div>
                ) : (
                  <PreparationField
                    field="license"
                    label="Dataset license"
                    multiline={false}
                    maxLength={1000}
                    value={metadata.license}
                    onChange={(value) => setCommon("license", value)}
                    help="Enter the supplier's stated standard license or existing license text. Agreements and negotiation stay outside Kuinbee; no license is selected for you."
                    disabled={workflow.managed}
                  />
                )}
              </PreparationSection>
            </PreparationGrid>
          )}
          {!metadataOnly && (
            <div
              data-dataset-field="files"
              hidden={activeStep !== 1}
              className="min-w-0 space-y-4"
            >
              {!workflow.managed && (
                <PreparationFilesPanel
                  saved={saved?.legacyBaseFingerprint ? null : saved}
                  active={activeStep === 1}
                  metadataDirty={dirty}
                  metadataBlocked={fieldsLocked || conflict || workflow.managed}
                  metadataUnsettled={
                    saving ||
                    retryPending ||
                    workflow.writing ||
                    Boolean(workflow.pending)
                  }
                  onUncertainChange={onFilesUncertain}
                  onWritingChange={onFilesWriting}
                  onMetadataChanged={onFilesMetadataChanged}
                  onActivityChange={onUploadActivity}
                  onInputsDirtyChange={setFileInputsDirty}
                />
              )}
              <PreparationGrid>
                {hasFull && (
                  <PreparationQuantities
                    field="fullMeasurements"
                    metadata={metadata}
                    onUpdate={update}
                    label="Full dataset size"
                    help="Optional. Describe only the full material you plan to upload. These are your figures, separate from storage usage."
                  />
                )}
                {hasSample && (
                  <PreparationQuantities
                    field="sampleMeasurements"
                    metadata={metadata}
                    onUpdate={update}
                    label="Sample size"
                    help="Optional. Describe only your sample, for example 15 minutes of audio. These are your figures, separate from storage usage."
                  />
                )}
              </PreparationGrid>
            </div>
          )}
          {activeStep === 2 && (
            <PreparationGrid>
              <PreparationSection
                title="Dataset details"
                className="lg:col-span-8"
              >
                <PreparationField
                  field="collectionBoundary"
                  label="What collection does this Dataset cover?"
                  value={metadata.collectionBoundary}
                  onChange={(value) => setCommon("collectionBoundary", value)}
                  disabled={workflow.managed}
                  help="Full means complete for this honestly defined boundary, not everything you own."
                />
                {hasFull && (
                  <fieldset
                    data-dataset-field="fullCompleteness"
                    className="space-y-2"
                  >
                    <legend className="mb-2 text-sm font-medium">
                      Full collection boundary
                    </legend>
                    <label className="flex items-start gap-3 text-sm">
                      <input
                        type="checkbox"
                        className="mt-1 shrink-0 accent-[var(--dashboard-indicator)]"
                        checked={metadata.fullCompleteness === true}
                        disabled={workflow.managed}
                        onChange={(event) =>
                          setCommon("fullCompleteness", event.target.checked)
                        }
                      />
                      <span>
                        My planned full material will cover the collection
                        boundary I defined.
                        <span className="mt-1 block text-xs text-muted-foreground">
                          This is a supplier declaration. No received files or
                          verified completeness are implied.
                        </span>
                      </span>
                    </label>{" "}
                  </fieldset>
                )}
                <PreparationField
                  field="overview"
                  label="Short summary"
                  value={metadata.overview}
                  onChange={(value) => setCommon("overview", value)}
                />
                <PreparationField
                  field="description"
                  label="Detailed description"
                  value={metadata.description}
                  onChange={(value) => setCommon("description", value)}
                  help="Explain organization and interpretation, rather than repeating the summary."
                />
                <PreparationField
                  field="dataQuality"
                  label="Quality checks and known quality"
                  value={metadata.dataQuality}
                  onChange={(value) => setCommon("dataQuality", value)}
                  help="Not assessed is an honest answer. File checks do not prove research quality."
                />
              </PreparationSection>
              <PreparationQuantities
                field="collectionMeasurements"
                className="lg:col-span-4"
                metadata={metadata}
                onUpdate={update}
                label="Collection size"
                help="Describe the whole collection, including material represented by a sample. For example: 200 hours of audio. Add at least one quantity before Submit; Unknown is allowed."
              />
              <PreparationProfileFields metadata={metadata} onUpdate={update} />
              {hasSample && (
                <PreparationSection title="How the sample represents the collection">
                  <PreparationField
                    field="sample.selectionMethod"
                    label="How was the sample selected?"
                    value={sample.selectionMethod}
                    onChange={(value) => setSample("selectionMethod", value)}
                  />
                  <PreparationField
                    field="sample.coverage"
                    label="What does the sample cover?"
                    value={sample.coverage}
                    onChange={(value) => setSample("coverage", value)}
                    help="Explain what is known or unknown about representativeness."
                  />
                  <PreparationSelect
                    field="sample.omissions"
                    label="What is missing from the sample?"
                    value={sample.omissions}
                    onChange={(value) => setSample("omissions", value)}
                    options={[
                      ["DESCRIBED", "Describe omissions"],
                      ["NONE_KNOWN", "None known"],
                      ["UNKNOWN", "Unknown"],
                    ]}
                  />
                  {sample.omissions === "DESCRIBED" && (
                    <PreparationField
                      field="sample.omissionNotes"
                      label="Sample omissions"
                      value={sample.omissionNotes}
                      onChange={(value) => setSample("omissionNotes", value)}
                    />
                  )}
                  <PreparationSelect
                    field="sample.transformations"
                    label="How was the sample changed from its source?"
                    value={sample.transformations}
                    onChange={(value) => setSample("transformations", value)}
                    options={[
                      ["NONE_DECLARED", "No changes declared"],
                      ["DESCRIBED", "Describe changes"],
                      ["UNKNOWN", "Unknown"],
                    ]}
                  />
                  {sample.transformations === "DESCRIBED" && (
                    <PreparationField
                      field="sample.transformationNotes"
                      label="Sample preparation or changes"
                      value={sample.transformationNotes}
                      onChange={(value) =>
                        setSample("transformationNotes", value)
                      }
                    />
                  )}
                  <PreparationField
                    field="sample.relationshipNotes"
                    label="Relationship to full material"
                    value={sample.relationshipNotes}
                    onChange={(value) => setSample("relationshipNotes", value)}
                    help="Optional correspondence declaration; this does not grant full-file access."
                  />
                </PreparationSection>
              )}
              <div className="col-span-full">
                <PreparationGrid>
                  <PreparationSection
                    title="Optional enrichment"
                    className={hasFull ? "lg:col-span-8" : "lg:col-span-12"}
                  >
                    <PreparationDiscoveryFields
                      metadata={metadata}
                      onUpdate={update}
                      disabled={fieldsLocked}
                    />
                    <PreparationCoverageFields
                      metadata={metadata}
                      onUpdate={update}
                    />
                    <PreparationField
                      field="limitations"
                      label="Known limitations"
                      value={metadata.limitations}
                      onChange={(value) => setCommon("limitations", value)}
                    />
                    <PreparationField
                      field="collectionMethod"
                      label="Collection or preparation method"
                      value={metadata.collectionMethod}
                      onChange={(value) => setCommon("collectionMethod", value)}
                    />
                    <PreparationField
                      field="possibleUses"
                      label="Possible uses"
                      value={metadata.possibleUses}
                      onChange={(value) => setCommon("possibleUses", value)}
                    />
                    {metadata.modalities?.includes("TABULAR") && (
                      <PreparationSelect
                        field="superType"
                        label="Statistical study structure (if applicable)"
                        value={metadata.superType}
                        onChange={(value) =>
                          setCommon(
                            "superType",
                            value as DatasetPreparationMetadata["superType"]
                          )
                        }
                        options={DATASET_TYPES.map(
                          (type) => [type.value, type.label] as const
                        )}
                        help="Optional. Media suppliers do not need to invent a statistical type."
                        disabled={workflow.managed}
                      />
                    )}
                  </PreparationSection>
                </PreparationGrid>
              </div>
              {metadata.contexts?.includes("HEALTHCARE") && (
                <p className="col-span-full rounded-xl border border-border bg-muted/10 p-4 text-sm text-muted-foreground">
                  DICOM and other specialist formats require separate
                  qualification. Selecting healthcare context does not enable
                  their upload.
                </p>
              )}
            </PreparationGrid>
          )}
        </fieldset>
        <div
          data-dataset-step="3"
          hidden={activeStep !== 3}
          className="min-w-0 space-y-6 p-5 sm:p-6"
        >
          {workflow.readOnly && workflow.snapshot?.submission ? (
            <PreparationFrozenSubmission
              submission={workflow.snapshot.submission}
              active={activeStep === 3}
              disabled={workflow.blocked}
              onRefresh={() => void workflow.refresh()}
            />
          ) : !workflow.readOnly && saved ? (
            <PreparationGrid>
              <PreparationReview
                correctionBase={editBase?.metadataSource === "FROZEN_BASE"}
                metadata={
                  editBase?.metadataSource === "FROZEN_BASE"
                    ? editBase.metadata
                    : saved.metadata
                }
              />
            </PreparationGrid>
          ) : null}
          <PreparationWorkflowPanel
            metadataOnly={metadataOnly}
            workflow={workflow}
            saved={saved}
            metadataDirty={dirty}
            uploadsActive={uploadsActive}
            filesUnapplied={fileInputsDirty}
            onSave={workflow.readOnly ? () => workflow.savePricing() : saveAll}
            onRetry={async () => {
              setStep(3);
              return workflow.retry();
            }}
            onIssue={moveToField}
          />
        </div>
        <DashboardFormActions
          className="bg-muted/20 px-4 sm:px-6"
          status={`Step ${position + 1} of ${visibleSteps.length} · Saving never submits.`}
        >
          <DashboardButton
            type="button"
            disabled={
              !hydrated ||
              loading ||
              saving ||
              conflict ||
              unavailableExisting ||
              filesWriting ||
              filesUncertain ||
              workflow.writing ||
              workflow.reconciliationRequired ||
              Boolean(workflow.pending)
            }
            onClick={() => void saveAll()}
          >
            {saving ? "Saving…" : retryPending ? "Retry save" : "Save draft"}
          </DashboardButton>
          <DashboardButton
            variant="outline"
            type="button"
            disabled={locked || conflict || filesUncertain}
            onClick={async () => {
              if (await saveAll()) setStep(visibleSteps[position + 1] ?? 3);
            }}
          >
            Save and {activeStep === 3 ? "stay on review" : "continue"}
          </DashboardButton>
          <DashboardButton
            variant="outline"
            type="button"
            disabled={locked || conflict || filesUncertain}
            onClick={async () => {
              if (await saveAll()) {
                if (
                  fileInputsDirty &&
                  !window.confirm(
                    "Your draft answers are saved, but file organization input has not been applied. Leave and discard that input?"
                  )
                )
                  return;
                if (
                  uploadsActive &&
                  !window.confirm(
                    "Your draft is saved. Leave this page and pause the active file transfer? You can reselect the original file to resume later."
                  )
                )
                  return;
                onExit?.();
              }
            }}
          >
            Save and exit
          </DashboardButton>
          {uploadsActive && (locked || conflict) && (
            <DashboardButton
              type="button"
              variant="outline"
              onClick={() => pauseActiveUpload.current?.()}
            >
              Pause active upload
            </DashboardButton>
          )}
        </DashboardFormActions>
      </DashboardCard>
    </DatasetWorkspace>
  );
}
