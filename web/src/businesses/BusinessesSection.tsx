import { useState } from "react";
import { loadBranches, useBranches, type Branch, type Business } from "../branches/store";
import { reloadLinks } from "../links/reload";
import { api } from "../api";
import { spanishShortDate } from "../format";

/**
 * THE BUSINESSES SECTION (dashboard-react T5): businesses and branches.
 *
 * A business ("local") groups one or more branches ("sucursales"), and each
 * link belongs to a branch. Operator-only: the businesses never see this.
 * Every comment and rating is then traceable to business, branch and link
 * (odd/tasks/business-branches.md).
 *
 * The lists live in the branches store (../branches), which the Links
 * pickers and the Comments filter read too. Every successful action reloads
 * the store and the Links table, because both show business and branch
 * names. The card is drawn from scratch after each load (keyed on the store's
 * version), as the legacy innerHTML was: a reload empties the add-branch
 * fields and resets the move pickers.
 *
 * Names are typed by a person, so they are JSX text, never markup.
 */

type Message = { kind: "" | "error" | "success"; text: string };

/** Reloads everything that shows a business or branch name. */
function refreshOwnership() {
  void loadBranches();
  void reloadLinks();
}

/**
 * The server's message from a refused write: a non-ok answer's `error`, or
 * the message the real API helper (../api) throws with (it throws on any non-ok
 * status, carrying that same `error`).
 */
async function refusal(res: Response | null, err: unknown): Promise<string> {
  if (res) {
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    return body.error || "";
  }
  return err instanceof Error ? err.message : "";
}

export function BusinessesSection() {
  const { status, branches, businesses, version } = useBranches();
  const [name, setName] = useState("");
  const [msg, setMsg] = useState<Message>({ kind: "", text: "" });

  const fail = (text: string) => setMsg({ kind: "error", text });
  const succeed = () => {
    setMsg({ kind: "", text: "" });
    refreshOwnership();
  };

  /**
   * One write. `onRefused` gets the server's message ("" when it has none);
   * a write the server agreed to clears the message and refreshes.
   */
  async function write(method: string, path: string, body: unknown, onRefused: (server: string) => void): Promise<boolean> {
    let res: Response;
    try {
      res = await api(method, path, body);
    } catch (err) {
      onRefused(await refusal(null, err));
      return false;
    }
    if (!res.ok) {
      onRefused(await refusal(res, null));
      return false;
    }
    succeed();
    return true;
  }

  async function addBusiness() {
    const trimmed = name.trim();
    if (!trimmed) return;
    const ok = await write("POST", "/api/businesses", { name: trimmed }, (server) => fail(server || "No se pudo agregar el local."));
    if (ok) setName("");
  }

  const actions: CardActions = {
    addBranch: (businessId, branchName) => {
      const trimmed = branchName.trim();
      if (!trimmed) return;
      void write("POST", "/api/locations", { name: trimmed, business_id: businessId }, (server) => fail(server || "No se pudo agregar la sucursal."));
    },
    moveBranch: (locationId, value) => {
      if (value === "") return;
      // "none" takes the branch out of its business.
      void write("PATCH", "/api/locations/" + encodeURIComponent(locationId), { business_id: value === "none" ? null : value }, () =>
        fail("No se pudo mover la sucursal."),
      );
    },
    setBusinessActive: (businessId, isActive) => {
      void write("PATCH", "/api/businesses/" + encodeURIComponent(businessId), { is_active: isActive }, () =>
        fail("No se pudo actualizar el local."),
      );
    },
    setBranchActive: (locationId, isActive) => {
      void write("PATCH", "/api/locations/" + encodeURIComponent(locationId), { is_active: isActive }, () =>
        fail("No se pudo actualizar la sucursal."),
      );
    },
    createReportLink: (businessId) => {
      void write("POST", "/api/businesses/" + encodeURIComponent(businessId) + "/report-link", {}, (server) =>
        fail(server || "No se pudo crear el link del informe."),
      );
    },
    rotateReportLink: (businessId) => {
      void write(
        "POST",
        "/api/businesses/" + encodeURIComponent(businessId) + "/report-link",
        { rotate: true },
        (server) => fail(server || "No se pudo rotar el link del informe."),
      );
    },
    removeReportLink: (businessId) => {
      void write(
        "DELETE",
        "/api/businesses/" + encodeURIComponent(businessId) + "/report-link",
        undefined,
        (server) => fail(server || "No se pudo quitar el link del informe."),
      );
    },
    saveReviewTotal: (businessId, raw) => {
      const trimmed = raw.trim();
      const total = Number(trimmed);
      if (trimmed === "" || !Number.isInteger(total) || total < 0) {
        fail("Ingresa un total de reseñas válido.");
        return;
      }
      void write(
        "POST",
        "/api/businesses/" + encodeURIComponent(businessId) + "/review-counts",
        { total },
        (server) => fail(server || "No se pudo guardar el total de reseñas."),
      );
    },
    copyReportLink: (url) => {
      void (async () => {
        try {
          if (!navigator.clipboard?.writeText) throw new Error("clipboard unavailable");
          await navigator.clipboard.writeText(url);
          setMsg({ kind: "success", text: "Link copiado." });
        } catch {
          fail("No se pudo copiar el link.");
        }
      })();
    },
  };

  return (
    <div className="card" id="businesses-card">
      <h3>Locales y sucursales</h3>
      <label htmlFor="new-business-name">Nuevo local</label>
      <div className="field-row">
        <input
          type="text"
          id="new-business-name"
          maxLength={120}
          placeholder="p. ej. Café Central"
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
        <button type="button" id="add-business" className="btn-sm btn-primary" onClick={() => void addBusiness()}>
          Agregar
        </button>
      </div>
      <div id="businesses-msg" className={"message" + (msg.kind ? " " + msg.kind : "")}>
        {msg.text}
      </div>
      <div id="businesses-body" className="gap-top">
        {status === "loading" && <div className="loading">Cargando…</div>}
        {status === "error" && <p className="gate-empty">No se pudieron cargar los locales.</p>}
        {status === "ready" && <Groups key={version} businesses={businesses} branches={branches} actions={actions} />}
      </div>
    </div>
  );
}

type CardActions = {
  addBranch: (businessId: string, name: string) => void;
  moveBranch: (locationId: string, value: string) => void;
  setBusinessActive: (businessId: string, isActive: boolean) => void;
  setBranchActive: (locationId: string, isActive: boolean) => void;
  createReportLink: (businessId: string) => void;
  rotateReportLink: (businessId: string) => void;
  removeReportLink: (businessId: string) => void;
  saveReviewTotal: (businessId: string, raw: string) => void;
  copyReportLink: (url: string) => void;
};

const InactiveNote = () => <span className="field-note">Inactivo</span>;

/** Activate on an inactive record, Deactivate on an active one: the button asks for the opposite. */
function Toggle({ isActive, onToggle }: { isActive: boolean; onToggle: (next: boolean) => void }) {
  return (
    <button type="button" className="btn-sm btn-outline" onClick={() => onToggle(!isActive)}>
      {isActive ? "Desactivar" : "Activar"}
    </button>
  );
}

/**
 * Each business with its branches, then the branches that belong to none.
 * Every business is listed, switched off or not, so an inactive one can be
 * switched back on.
 */
function Groups({ businesses, branches, actions }: { businesses: Business[]; branches: Branch[]; actions: CardActions }) {
  const active = businesses.filter((b) => b.is_active !== false);
  const loose = branches.filter((l) => !l.business_id);

  if (businesses.length === 0 && loose.length === 0) {
    return <p className="field-note">Aún no hay locales. Agrega el primero arriba.</p>;
  }

  return (
    <>
      {businesses.map((b) => (
        <BusinessGroup key={b.id} business={b} own={branches.filter((l) => l.business_id === b.id)} active={active} actions={actions} />
      ))}
      {loose.length > 0 && (
        <div className="biz-group">
          <div className="biz-name">Sin local</div>
          <ul className="biz-branches">
            {loose.map((l) => (
              <BranchLine key={l.id} branch={l} active={active} actions={actions} />
            ))}
          </ul>
        </div>
      )}
    </>
  );
}

function BusinessGroup({ business: b, own, active, actions }: { business: Business; own: Branch[]; active: Business[]; actions: CardActions }) {
  const [branchName, setBranchName] = useState("");
  const isActive = b.is_active !== false;
  return (
    <div className="biz-group">
      <div className="biz-name">
        {b.name} {isActive ? null : <InactiveNote />}
        <Toggle isActive={isActive} onToggle={(next) => actions.setBusinessActive(b.id, next)} />
      </div>
      <ul className="biz-branches">
        {own.length ? (
          own.map((l) => <BranchLine key={l.id} branch={l} active={active} actions={actions} />)
        ) : (
          <li className="field-note">Aún no hay sucursales.</li>
        )}
      </ul>
      <div className="field-row">
        <input
          type="text"
          id={`new-branch-${b.id}`}
          maxLength={120}
          placeholder="Nueva sucursal, p. ej. Providencia"
          value={branchName}
          onChange={(e) => setBranchName(e.target.value)}
        />
        <button type="button" className="btn-sm btn-outline" onClick={() => actions.addBranch(b.id, branchName)}>
          Agregar
        </button>
      </div>
      <ReportControls business={b} actions={actions} />
    </div>
  );
}

/**
 * The client-facing report link and the monthly Google review reading, per
 * local.
 *
 * The link URL is built from `window.location.origin` so the operator copies
 * the live host (local dev or production), never a baked-in domain. The review
 * field starts empty on purpose: the last reading is shown beside it, and the
 * operator types the total Google Maps shows today.
 */
function ReportControls({ business: b, actions }: { business: Business; actions: CardActions }) {
  const [reviewTotal, setReviewTotal] = useState("");
  const token = b.report_token ?? null;
  const url = token ? `${window.location.origin}/informe/${encodeURIComponent(token)}` : null;
  const hasReading =
    typeof b.review_total === "number" &&
    typeof b.review_total_date === "string" &&
    b.review_total_date !== "";

  return (
    <div className="biz-report">
      <div>
        <span className="biz-report-label">Informe para el cliente</span>
        {token && url ? (
          <div className="field-row">
            <input
              type="text"
              readOnly
              id={`report-url-${b.id}`}
              value={url}
              onFocus={(e) => e.target.select()}
            />
            <button type="button" className="btn-sm btn-outline" onClick={() => actions.copyReportLink(url)}>
              Copiar
            </button>
            <a className="btn-sm btn-outline" href={url} target="_blank" rel="noopener noreferrer">
              Abrir
            </a>
            <button type="button" className="btn-sm btn-outline" onClick={() => actions.rotateReportLink(b.id)}>
              Rotar
            </button>
            <button type="button" className="btn-sm btn-danger" onClick={() => actions.removeReportLink(b.id)}>
              Quitar
            </button>
          </div>
        ) : (
          <button type="button" className="btn-sm btn-outline" onClick={() => actions.createReportLink(b.id)}>
            Crear link
          </button>
        )}
      </div>
      <div>
        <label htmlFor={`review-total-${b.id}`}>Reseñas en Google</label>
        <div className="field-row">
          <input
            type="number"
            id={`review-total-${b.id}`}
            min={0}
            step={1}
            placeholder="Total que muestra Google Maps"
            value={reviewTotal}
            onChange={(e) => setReviewTotal(e.target.value)}
          />
          <button
            type="button"
            className="btn-sm btn-outline"
            onClick={() => actions.saveReviewTotal(b.id, reviewTotal)}
          >
            Guardar
          </button>
        </div>
        <div className="field-note">
          {hasReading
            ? `Última lectura: ${b.review_total} al ${spanishShortDate(b.review_total_date!)}.`
            : "Aún no hay una lectura registrada."}
        </div>
      </div>
    </div>
  );
}

/** One branch. Every branch can move: to another active business, or out of its own. */
function BranchLine({ branch: l, active, actions }: { branch: Branch; active: Business[]; actions: CardActions }) {
  const [target, setTarget] = useState("");
  const isActive = l.is_active !== false;
  return (
    <li className="biz-branch">
      <span>
        {l.name} <span className="field-note">{l.link_count ?? ""} enlaces</span> {isActive ? null : <InactiveNote />}
      </span>
      <span className="field-row">
        <select id={`move-${l.id}`} value={target} onChange={(e) => setTarget(e.target.value)}>
          <option value="">Mover a…</option>
          {active
            .filter((b) => b.id !== l.business_id)
            .map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}
              </option>
            ))}
          {l.business_id ? <option value="none">Sin local</option> : null}
        </select>
        <button type="button" className="btn-sm btn-outline" onClick={() => actions.moveBranch(l.id, target)}>
          Mover
        </button>
        <Toggle isActive={isActive} onToggle={(next) => actions.setBranchActive(l.id, next)} />
      </span>
    </li>
  );
}
