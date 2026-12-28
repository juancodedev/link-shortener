import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadBranches, resetBranches, type Business } from "../../src/branches/store";
import { BusinessesSection } from "../../src/businesses/BusinessesSection";
import { provideLinksLoad } from "../../src/links/reload";
import { count, installApi, installClipboard, settle, type Call } from "../links/harness";
import { stubApiReady } from "../api-stub";

const TOKEN = "AbCdEfGhIjKlMnOpQrStUvWxYz012345";
const URL_HERE = `${window.location.origin}/informe/${TOKEN}`;
let stopLinks = () => {};
let errors: ReturnType<typeof vi.spyOn>;

async function mount() {
  render(<BusinessesSection />);
  await act(async () => { await loadBranches(); });
  await settle();
}
async function click(button: HTMLButtonElement) {
  await act(async () => { fireEvent.click(button); });
  await settle();
}
const group = (name: string) =>
  [...document.querySelectorAll<HTMLElement>(".biz-group")].find((g) => g.querySelector(".biz-name")!.textContent!.startsWith(name))!;
const buttonIn = (root: Element, text: string) => {
  const found = [...root.querySelectorAll("button")].find((b) => b.textContent === text);
  if (!found) throw new Error(`no button ${text}`);
  return found;
};
const el = (id: string) => document.getElementById(id) as HTMLInputElement;
const writes = (calls: Call[]) => calls.filter((c) => c.method !== "GET");
function apiFor(businesses: Business[], write: (m: string, p: string, b?: unknown) => unknown = () => ({ ok: true })) {
  const lists = { branches: [] as unknown[], businesses };
  return {
    lists,
    calls: installApi((method, path, body) => {
      if (method === "GET" && path === "/api/locations") return { locations: lists.branches };
      if (method === "GET" && path === "/api/businesses") return { businesses: lists.businesses };
      if (method === "GET") throw new Error(`unexpected GET ${path}`);
      return write(method, path, body);
    }),
  };
}

beforeEach(() => {
  resetBranches();
  stubApiReady(Promise.resolve());
  stopLinks = provideLinksLoad(vi.fn(async () => {}));
  errors = vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  cleanup();
  stopLinks();
  errors.mockRestore();
});

// S1/S4 — report controls on the business card
describe("S1/S4 report controls", () => {
  it("creates, copies, opens, rotates and removes the link", async () => {
    const written = installClipboard();
    const list: Business[] = [{ id: "biz-1", name: "Café Central", is_active: true, report_token: null }];
    const { calls } = apiFor(list, (method, path) => {
      if (method === "POST" && path === "/api/businesses/biz-1/report-link") {
        list[0] = { ...list[0]!, report_token: TOKEN };
        return { report_token: TOKEN };
      }
      if (method === "DELETE" && path === "/api/businesses/biz-1/report-link") {
        list[0] = { ...list[0]!, report_token: null };
        return { ok: true };
      }
      return { ok: true };
    });
    await mount();
    await click(buttonIn(group("Café Central"), "Crear link"));
    expect(writes(calls)).toEqual([{ method: "POST", path: "/api/businesses/biz-1/report-link", body: {} }]);

    let current = group("Café Central");
    expect(el("report-url-biz-1").value).toBe(URL_HERE);
    expect(el("report-url-biz-1").readOnly).toBe(true);
    const open = [...current.querySelectorAll("a")].find((a) => a.textContent === "Abrir")!;
    expect(open.getAttribute("href")).toBe(URL_HERE);
    expect(open.getAttribute("target")).toBe("_blank");
    expect(open.getAttribute("rel")).toBe("noopener noreferrer");

    await click(buttonIn(current, "Copiar"));
    expect(written).toEqual([URL_HERE]);
    expect(document.getElementById("businesses-msg")!.textContent).toBe("Link copiado.");

    await click(buttonIn(group("Café Central"), "Rotar"));
    await click(buttonIn(group("Café Central"), "Quitar"));
    expect(writes(calls).slice(1)).toEqual([
      { method: "POST", path: "/api/businesses/biz-1/report-link", body: { rotate: true } },
      { method: "DELETE", path: "/api/businesses/biz-1/report-link" },
    ]);
    current = group("Café Central");
    expect(current.querySelector("#report-url-biz-1")).toBeNull();
    expect(buttonIn(current, "Crear link")).toBeDefined();
  });

  it("shows a zero reading, tolerates missing new fields, and reports clipboard unavailability", async () => {
    const list: Business[] = [
      { id: "biz-zero", name: "Cero", is_active: true, report_token: TOKEN, review_total: 0, review_total_date: "2026-01-05" },
      { id: "biz-old", name: "Viejo", is_active: true },
    ];
    apiFor(list);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: undefined });
    await mount();
    expect(group("Cero").textContent).toContain("Última lectura: 0 al 5 ene 2026.");
    expect(el("report-url-biz-zero").value).toBe(URL_HERE);
    expect(group("Viejo").textContent).toContain("Aún no hay una lectura registrada.");
    expect(buttonIn(group("Viejo"), "Crear link")).toBeDefined();
    await click(buttonIn(group("Cero"), "Copiar"));
    expect(document.getElementById("businesses-msg")!.textContent).toBe("No se pudo copiar el link.");
  });
});

// S3/S4 — review total input
describe("S3/S4 review total input", () => {
  it("accepts zero and integer totals, shows the reloaded reading, and rejects invalid client-side", async () => {
    const { lists, calls } = apiFor(
      [{ id: "biz-1", name: "Café Central", is_active: true, report_token: null, review_total: null, review_total_date: null }],
      (method, path, body) => {
        if (method === "POST" && path === "/api/businesses/biz-1/review-counts") {
          const total = (body as { total: number }).total;
          lists.businesses = [{ ...lists.businesses[0]!, review_total: total, review_total_date: "2026-12-27" }];
          return { captured_on: "2026-12-27", total_reviews: total };
        }
        return { ok: true };
      },
    );
    await mount();
    expect(el("review-total-biz-1").type).toBe("number");
    expect(el("review-total-biz-1").min).toBe("0");
    fireEvent.change(el("review-total-biz-1"), { target: { value: "0" } });
    await click(buttonIn(group("Café Central"), "Guardar"));
    expect(writes(calls)).toEqual([{ method: "POST", path: "/api/businesses/biz-1/review-counts", body: { total: 0 } }]);
    expect(group("Café Central").textContent).toContain("Última lectura: 0 al 27 dic 2026.");
    expect(el("review-total-biz-1").value).toBe("");

    fireEvent.change(el("review-total-biz-1"), { target: { value: "147" } });
    await click(buttonIn(group("Café Central"), "Guardar"));
    expect(writes(calls)).toHaveLength(2);
    expect(writes(calls)[1]).toEqual({ method: "POST", path: "/api/businesses/biz-1/review-counts", body: { total: 147 } });

    for (const value of ["1.5", "-2", "   "]) {
      fireEvent.change(el("review-total-biz-1"), { target: { value } });
      await click(buttonIn(group("Café Central"), "Guardar"));
      expect(writes(calls)).toHaveLength(2);
      expect(document.getElementById("businesses-msg")!.textContent).toBe("Ingresa un total de reseñas válido.");
    }
  });

  it("shows a fallback error and does not reload when the server refuses", async () => {
    const { calls } = apiFor(
      [{ id: "biz-1", name: "Café Central", is_active: true }],
      () => new Response("{}", { status: 500 }),
    );
    await mount();
    fireEvent.change(el("review-total-biz-1"), { target: { value: "10" } });
    await click(buttonIn(group("Café Central"), "Guardar"));
    expect(count(calls, "GET", "/api/businesses")).toBe(1);
    expect(document.getElementById("businesses-msg")!.textContent).toBe("No se pudo guardar el total de reseñas.");
    expect(document.getElementById("businesses-msg")!.className).toBe("message error");
  });
});
