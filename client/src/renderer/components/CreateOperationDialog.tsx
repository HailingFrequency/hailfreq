import { useEffect, useState } from "react";
import type { MatrixClient } from "matrix-js-sdk";
import { useCreationAccess } from "./useCreationAccess";
import type { RegistrationServer } from "../matrix/registration";
import { Button } from "./Button";
import { startInstant } from "../matrix/operationTime";
import { OperationStart } from "./OperationCalendar";
import { Input } from "./Input";
import { createOperation } from "../matrix/operations";
import type { Operation } from "../matrix/operationTypes";
import { validateOperationForm } from "./operationFormHelpers";

interface CreateOperationDialogProps {
  server?: RegistrationServer;
  client: MatrixClient;
  open: boolean;
  onClose: () => void;
  onCreated: (operation: Operation) => void;
}

/**
 * Modal dialog for creating a new Operation (Hailfreq formal event).
 *
 * Follows the same overlay/form pattern as CreateNetDialog:
 * - Clicking the backdrop closes the dialog
 * - Submit is disabled while the request is in-flight
 * - Service errors are shown inline in user-friendly form (no stack traces)
 * - Field validation errors are shown per-field via the Input `error` prop
 */
export function CreateOperationDialog({
  client,
  server,
  open,
  onClose,
  onCreated,
}: CreateOperationDialogProps) {
  const restriction=useCreationAccess(server,open,"missions");
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [scheduledStart, setScheduledStart] = useState("");
  const [fieldErrors, setFieldErrors] = useState<string[]>([]);
  const [serviceError, setServiceError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [attendance, setAttendance] = useState(false);
  const [leadSetup, setLeadSetup] = useState(false);

  // Reset local state when the modal is opened/closed
  useEffect(() => {
    if (!open) {
      setName("");
      setAttendance(false);
      setLeadSetup(false);
      setDescription("");
      setScheduledStart("");
      setFieldErrors([]);
      setServiceError(null);
    }
  }, [open]);

  if (!open) return null;

  function getFieldError(pattern: RegExp): string | undefined {
    const match = fieldErrors.find((e) => pattern.test(e));
    return match;
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (busy || restriction) return;
    setServiceError(null);

    const validation = validateOperationForm({
      name,
      description,
      scheduledStart: scheduledStart.trim() !== "" ? scheduledStart : undefined,
    });

    if (!validation.ok) {
      setFieldErrors(validation.errors);
      return;
    }

    setFieldErrors([]);
    setBusy(true);

    try {
      const operation = await createOperation(
        client,
        name.trim(),
        description.trim(),
        scheduledStart.trim() !== "" ? new Date(scheduledStart).toISOString() : undefined,
        attendance,
        leadSetup,
      );
      onCreated(operation);
      onClose();
    } catch (err) {
      setServiceError(
        err instanceof Error ? err.message : "Failed to create operation. Please try again.",
      );
    } finally {
      setBusy(false);
    }
  }

  function handleClose() {
    if (!busy) onClose();
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50"
      onClick={handleClose}
    >
      <form
        onSubmit={handleSubmit}
        onClick={(e) => e.stopPropagation()}
        className="max-h-[94vh] w-[28rem] max-w-full overflow-y-auto rounded-lg border border-slate-800 bg-slate-900 p-6"
      >
        <h2 className="text-lg font-semibold text-brand-400">Create an operation</h2>
        {restriction ? <div className="mt-4 space-y-4"><p role="status" className="text-slate-200">{restriction}</p><Button type="button" variant="ghost" onClick={handleClose}>Cancel</Button></div> : <>
        <p className="mt-1 text-xs text-slate-500">
          Operation details are Matrix room state, not encrypted messages.
        </p>

        <div className="mt-4 flex flex-col gap-3">
          <Input
            label="Name"
            placeholder="Operation Alpha, Exercise Bravo…"
            value={name}
            onChange={(e) => setName(e.target.value)}
            error={getFieldError(/name/i)}
            autoFocus
            required
          />

          <Input
            label={`Scheduled start (optional) · ${Intl.DateTimeFormat().resolvedOptions().timeZone}`}
            className="min-w-0 [color-scheme:dark]"
            type="datetime-local"
            value={scheduledStart}
            onChange={(e) => setScheduledStart(e.target.value)}
            error={getFieldError(/scheduled|date|start|future|past/i)}
          />

          {startInstant(scheduledStart) && <OperationStart start={startInstant(scheduledStart)?.toISOString()} />}

          <label className="flex flex-col gap-1 text-sm">
            <span className="text-slate-300">Description</span>
            <textarea
              placeholder="Objectives, area of operations, notes…"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              rows={4}
              className="rounded border border-slate-700 bg-slate-800 px-3 py-2 text-sm text-slate-100 placeholder:text-slate-500 focus:border-brand-500 focus:outline-none resize-none"
            />
            {getFieldError(/description/i) && (
              <span className="text-xs text-rose-400">{getFieldError(/description/i)}</span>
            )}
          </label>

          <label className="flex items-center gap-2 text-sm text-slate-200">
            <input type="checkbox" disabled={busy} checked={attendance} onChange={e => setAttendance(e.target.checked)} />
            Enable crew RSVP and check-in
          </label>
          <p className="text-xs text-slate-400">Lets members publish attendance in this new Space as unencrypted Matrix state. Does not grant radio access.</p>

          <label className="flex items-center gap-2 text-sm text-slate-200">
            <input type="checkbox" disabled={busy} checked={leadSetup} onChange={e => setLeadSetup(e.target.checked)} />
            Enable ship and squad leads
          </label>
          <p className="text-xs text-slate-400">Let designated leads set up their own crew. Assignments, replies and room IDs are unencrypted operation state. No fleet admin or orders access.</p>

          {serviceError && (
            <p className="text-xs text-rose-400">{serviceError}</p>
          )}
        </div>

        <div className="mt-6 flex gap-3">
          <Button type="submit" disabled={!name.trim() || !description.trim() || busy}>
            {busy ? "Creating…" : "Create operation"}
          </Button>
          <Button type="button" variant="ghost" onClick={handleClose} disabled={busy}>
            Cancel
          </Button>
        </div>
        </>}
      </form>
    </div>
  );
}