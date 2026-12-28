import { describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import { loginHandler } from "../../src/handlers/auth";
import { inlineScripts } from "../helpers/inline-scripts";

const env = {
  SUPABASE_URL: "https://test.supabase.co",
  SUPABASE_ANON_KEY: "test-anon-key",
};

function app() {
  const a = new Hono();
  a.get("/login", loginHandler as any);
  return a;
}

async function signInAt(path: string): Promise<string> {
  const res = await app().request(path, {}, env);
  const html = await res.text();
  const scripts = inlineScripts(html);

  const els: Record<string, any> = {};
  let onSubmit: ((event: unknown) => Promise<void>) | undefined;
  const el = (id: string) =>
    (els[id] ??= {
      textContent: "",
      className: "",
      disabled: false,
      value: id === "email" ? "owner@example.com" : "secret",
      addEventListener: (_type: string, fn: (event: unknown) => Promise<void>) => {
        if (id === "login-form") onSubmit = fn;
      },
    });

  const document = { body: { innerHTML: "" }, getElementById: el };
  const window: any = {
    location: { href: `https://masresenas.cl${path}` },
    supabase: {
      createClient: () => ({
        auth: { signInWithPassword: vi.fn(async () => ({ data: {}, error: null })) },
      }),
    },
  };

  new Function("window", "document", "setTimeout", scripts.join("\n"))(
    window,
    document,
    (fn: () => void) => fn(),
  );

  await onSubmit!({ preventDefault: () => {} });
  return window.location.href;
}

describe("login redirect", () => {
  it("sends the owner to the dashboard by default", async () => {
    expect(await signInAt("/login")).toBe("/dashboard");
  });

  it("still honours a card setup return path", async () => {
    const next = encodeURIComponent("/setup/ywaoSiE");
    expect(await signInAt(`/login?next=${next}`)).toBe("/setup/ywaoSiE");
  });
});
