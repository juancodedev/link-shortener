import type { Handler } from "hono";
import type { AppEnv } from "../types/env";
import { SUPABASE_JS_SCRIPT } from "./supabase-cdn";
import { renderReviewCard } from "../cards/render";
import { BRAND_ICONS, socialMeta } from "./brand-head";
import { escapeHtml } from "./action-screen";
import { safeContactHref } from "./redirect";

/**
 * Serves the landing page at `GET /`: what the review cards are, for the owner
 * of a local business who has never seen them.
 *
 * - The hero is a real card, drawn by the same renderer the print sheet uses
 *   (src/cards/render.ts); its QR opens /signup on this host.
 * - "Lo que ve tu cliente" repeats the action screen's labels verbatim
 *   (src/handlers/action-screen.ts), so the page never promises a screen the
 *   diner will not see.
 * - The compliance section is the product's real position: every diner sees
 *   the Google button, whatever they rated. Do not rewrite it into "protect
 *   your rating": routing unhappy diners away from Google is review gating,
 *   which Google prohibits, and the product deliberately does not do it.
 * - Inline CSS and system fonts only: no external stylesheet. The one external
 *   script is the Supabase client, which swaps the guest view for the
 *   signed-in one.
 */
const TITLE = "Tarjetas de reseñas con QR para tu local — Más Reseñas";
const DESCRIPTION =
  "Una tarjeta con QR en cada mesa. Tu cliente califica su visita y elige: publicar su reseña en Google o escribirte directo.";

export const landingHandler: Handler<{ Bindings: AppEnv }> = (c) => {
  const signupUrl = originOf(c.req?.url) + "/signup";
  const card = renderReviewCard({ shortUrl: signupUrl, design: "official", variant: "qr" });
  const contactCta = renderContactCta(c.env);

  const html = `<!DOCTYPE html>
<html lang="es">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${TITLE}</title>
  <meta name="description" content="${DESCRIPTION}">
  ${BRAND_ICONS}
  ${socialMeta({ origin: originOf(c.req?.url), path: "/", title: TITLE, description: DESCRIPTION })}
  <style>
    :root {
      --pizarra: #1f3b34;
      --pizarra-alta: #2b4d44;
      --papel: #fbfaf6;
      --tinta: #1c2421;
      --gris: #55615c;
      --linea: #dde2dc;
      --estrella: #f2b01e;
      --sobre-pizarra: #e9efe9;
      --serif: "Iowan Old Style", "Palatino Linotype", "Book Antiqua", Palatino, Georgia, serif;
      --sans: system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
    }

    *, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }

    body {
      font-family: var(--sans);
      font-size: 1.0625rem;
      line-height: 1.6;
      color: var(--tinta);
      background: var(--papel);
      -webkit-font-smoothing: antialiased;
    }

    h1, h2, h3 { font-family: var(--serif); font-weight: 600; line-height: 1.15; }
    h2 { font-size: clamp(1.75rem, 3.5vw, 2.4rem); margin-bottom: 1rem; }
    h3 { font-size: 1.25rem; margin-bottom: 0.35rem; }
    p { max-width: 62ch; }

    a { color: inherit; }
    :focus-visible { outline: 3px solid var(--estrella); outline-offset: 3px; border-radius: 4px; }

    .wrap { max-width: 1120px; margin: 0 auto; padding: 0 1.25rem; }

    /* ---- Buttons ---- */
    .btn {
      display: inline-block;
      padding: 0.8rem 1.4rem;
      border-radius: 999px;
      font: 600 1rem/1.2 var(--sans);
      text-decoration: none;
      border: 2px solid transparent;
      cursor: pointer;
    }
    .btn-primary { background: var(--estrella); color: var(--tinta); }
    .btn-primary:hover { background: #ffc43d; }
    .btn-ghost { border-color: currentColor; background: transparent; color: inherit; }
    .btn-ghost:hover { background: rgba(255, 255, 255, 0.08); }
    .btn-dark { background: var(--pizarra); color: var(--papel); }
    .btn-dark:hover { background: var(--pizarra-alta); }
    .actions { display: flex; flex-wrap: wrap; gap: 0.75rem; margin-top: 1.75rem; }

    /* ---- Hero: the card on the table ---- */
    .hero { background: var(--pizarra); color: var(--sobre-pizarra); }
    .topline { display: flex; justify-content: space-between; align-items: center; padding: 1.25rem 0; }
    .brand { font-family: var(--serif); font-size: 1.2rem; font-weight: 600; color: var(--papel); text-decoration: none; }
    .topline a.login { font-weight: 600; text-decoration: none; }
    .topline a.login:hover { text-decoration: underline; }
    .hero-grid {
      display: grid;
      grid-template-columns: minmax(0, 1.1fr) minmax(0, 0.9fr);
      gap: 3rem;
      align-items: center;
      padding: 3.5rem 0 5rem;
    }
    .hero h1 { font-size: clamp(2.4rem, 6vw, 4.2rem); color: var(--papel); max-width: 14ch; }
    .hero .lead { font-size: 1.2rem; margin-top: 1.25rem; max-width: 46ch; }
    .hero .note { margin-top: 1rem; font-size: 0.95rem; opacity: 0.85; }
    .table-card { justify-self: center; width: min(340px, 80vw); }
    .table-card .paper {
      aspect-ratio: 1;
      background: #fff;
      border-radius: 6px;
      overflow: hidden;
      box-shadow: 0 1px 0 rgba(0, 0, 0, 0.2), 0 24px 40px -12px rgba(0, 0, 0, 0.55);
      transform: rotate(-3deg);
      animation: settle 700ms cubic-bezier(0.2, 0.8, 0.2, 1) both;
    }
    .table-card svg { width: 100%; height: 100%; }
    .table-card figcaption { margin-top: 1.4rem; text-align: center; font-size: 0.9rem; color: var(--sobre-pizarra); }
    @keyframes settle {
      from { transform: translateY(-24px) rotate(-9deg); opacity: 0; }
      to { transform: rotate(-3deg); opacity: 1; }
    }

    /* ---- Sections ---- */
    section.band { padding: 4.5rem 0; }
    section.band + section.band { border-top: 1px solid var(--linea); }
    .intro { color: var(--gris); margin-bottom: 2.25rem; }

    .steps { list-style: none; display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 2rem; counter-reset: paso; }
    .steps li { counter-increment: paso; }
    .steps li::before {
      content: counter(paso);
      display: grid;
      place-items: center;
      width: 2.4rem;
      height: 2.4rem;
      margin-bottom: 0.9rem;
      border-radius: 50%;
      background: var(--pizarra);
      color: var(--papel);
      font: 600 1.1rem/1 var(--serif);
    }
    .steps p { color: var(--gris); }

    /* ---- What the diner sees ---- */
    .diner { display: grid; grid-template-columns: minmax(0, 0.8fr) minmax(0, 1.2fr); gap: 3rem; align-items: center; }
    .phone {
      justify-self: center;
      width: min(300px, 100%);
      border: 10px solid var(--tinta);
      border-radius: 32px;
      background: #fff;
      padding: 1.75rem 1.25rem 1.5rem;
      text-align: center;
      font-family: var(--sans);
    }
    .phone .place { font-weight: 700; font-size: 1.15rem; }
    .phone .ask { color: var(--gris); font-size: 0.95rem; margin: 0.25rem auto 0.75rem; }
    .phone .stars { color: var(--estrella); font-size: 1.9rem; letter-spacing: 0.15rem; }
    .phone .fake-btn { display: block; margin-top: 0.75rem; padding: 0.7rem; border-radius: 10px; font-weight: 600; font-size: 0.95rem; }
    .phone .google { background: #1a73e8; color: #fff; }
    .phone .private { border: 1px solid var(--linea); color: var(--tinta); }
    .phone .small { font-size: 0.8rem; color: var(--gris); margin: 0.9rem auto 0; }

    /* ---- The honest part ---- */
    .fair { background: #f1f4ef; }
    .fair .rule { font-family: var(--serif); font-size: clamp(1.3rem, 2.4vw, 1.65rem); line-height: 1.35; max-width: 34ch; margin-bottom: 1.25rem; }
    .fair p + p { margin-top: 0.9rem; }

    /* ---- Dashboard ---- */
    .features { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 1.75rem 3rem; }
    .features dt { font-weight: 700; }
    .features dd { color: var(--gris); }

    /* ---- Pricing ---- */
    .plans {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 1.5rem;
      align-items: start;
    }
    .plan {
      background: #fff;
      border: 1px solid var(--linea);
      border-radius: 10px;
      padding: 1.75rem;
    }
    .plan-featured { border: 2px solid var(--pizarra); }
    .plan h3 { font-size: 1.5rem; margin-bottom: 0.25rem; }
    .plan-price {
      font-family: var(--serif);
      font-size: clamp(1.9rem, 3vw, 2.3rem);
      font-weight: 600;
      line-height: 1.15;
      color: var(--pizarra);
    }
    .plan-price span {
      font-family: var(--sans);
      font-size: 1rem;
      font-weight: 400;
      color: var(--gris);
    }
    .plan-founder {
      margin-top: 0.75rem;
      display: inline-block;
      padding: 0.35rem 0.65rem;
      border-radius: 6px;
      background: #f1f4ef;
      border: 1px solid var(--linea);
      font-size: 0.92rem;
      font-weight: 600;
      color: var(--pizarra);
    }
    .plan-list {
      list-style: none;
      margin-top: 1.25rem;
      display: grid;
      gap: 0.65rem;
    }
    .plan-list li {
      position: relative;
      padding-left: 1.25rem;
      color: var(--tinta);
    }
    .plan-list li::before {
      content: "•";
      position: absolute;
      left: 0;
      color: var(--pizarra);
      font-weight: 700;
    }
    .plan-guarantee {
      margin-top: 1.25rem;
      padding: 0.9rem 1rem;
      border-left: 4px solid var(--estrella);
      background: #f1f4ef;
      border-radius: 0 6px 6px 0;
      font-size: 0.95rem;
      color: var(--tinta);
    }
    .plans-note {
      margin-top: 1.25rem;
      color: var(--gris);
      font-size: 0.98rem;
    }
    .plans-note a { font-weight: 600; color: var(--pizarra); }

    /* ---- Closing ---- */
    .closing { text-align: left; }
    .closing p { color: var(--gris); }

    footer { padding: 2rem 0 2.5rem; font-size: 0.9rem; color: var(--gris); border-top: 1px solid var(--linea); }

    @media (max-width: 860px) {
      .hero-grid, .diner { grid-template-columns: minmax(0, 1fr); gap: 2.5rem; }
      .hero-grid { padding: 2rem 0 3.5rem; }
      .diner > div:last-child { order: -1; }
      .steps, .features, .plans { grid-template-columns: minmax(0, 1fr); }
      section.band { padding: 3.25rem 0; }
    }

    @media (prefers-reduced-motion: reduce) {
      .table-card .paper { animation: none; }
    }
  </style>
</head>
<body>
  <header class="hero">
    <div class="wrap">
      <div class="topline">
        <a class="brand" href="/">Más Reseñas</a>
        <a class="login" href="/login">Iniciar sesión</a>
      </div>
      <div class="hero-grid">
        <div>
          <h1>Las reseñas se piden en la mesa.</h1>
          <p class="lead">Una tarjeta con QR en cada mesa o mostrador. Tu cliente la escanea, califica su visita y elige: publicar su reseña en Google o escribirte directo a ti.</p>

          <!-- Logged-out state -->
          <div id="guest-view">
            <div class="actions">
              <a href="/signup" class="btn btn-primary">Crear cuenta</a>
              <a href="/login" class="btn btn-ghost">Iniciar sesión</a>
            </div>
          </div>

          <!-- Logged-in state (hidden by default, shown by JS) -->
          <div id="user-view" style="display:none;">
            <p class="note" id="user-greeting"></p>
            <div class="actions">
              <a href="/dashboard" class="btn btn-primary">Ir al panel</a>
              <button id="logout-btn" class="btn btn-ghost">Cerrar sesión</button>
            </div>
          </div>
        </div>

        <figure class="table-card">
          <div class="paper">${card}</div>
          <figcaption>Así se ve impresa, a 10 × 10 cm. Su QR abre el registro.</figcaption>
        </figure>
      </div>
    </div>
  </header>

  <main>
    <section class="band" aria-labelledby="como">
      <div class="wrap">
        <h2 id="como">Cómo funciona</h2>
        <p class="intro">Tres pasos, y el segundo lo da tu cliente.</p>
        <ol class="steps">
          <li>
            <h3>Imprimes tus tarjetas</h3>
            <p>Eliges el diseño y la hoja, y las imprimes tú mismo a 10 × 10 cm, con guías para recortar.</p>
          </li>
          <li>
            <h3>Tu cliente escanea</h3>
            <p>Ve el nombre de tu local, cinco estrellas y dos botones. No descarga nada ni crea una cuenta.</p>
          </li>
          <li>
            <h3>Tú ves qué pasó</h3>
            <p>Cada escaneo, calificación y comentario llega a tu panel, separado por local y sucursal.</p>
          </li>
        </ol>
      </div>
    </section>

    <section class="band" aria-labelledby="cliente">
      <div class="wrap diner">
        <div class="phone" aria-hidden="true">
          <p class="place">Café del Puerto</p>
          <p class="ask">¿Cómo fue tu experiencia hoy?</p>
          <p class="stars">★★★★★</p>
          <span class="fake-btn google">Publicar reseña en Google</span>
          <span class="fake-btn private">Enviar comentario privado</span>
          <p class="small">Tus comentarios los recibe directamente el local.</p>
        </div>
        <div>
          <h2 id="cliente">Lo que ve tu cliente</h2>
          <p>Una sola pantalla, en su celular, con el nombre de tu local. Las estrellas son opcionales y quedan registradas para ti.</p>
          <p style="margin-top:0.9rem">Si elige Google, llega directo a escribir su reseña en tu perfil. Si prefiere hablarte a ti, te deja un mensaje y, si quiere, su teléfono o correo para que lo contactes.</p>
        </div>
      </div>
    </section>

    <section class="band fair" aria-labelledby="justo">
      <div class="wrap">
        <h2 id="justo">Todos ven el botón de Google</h2>
        <p class="rule">Con una estrella o con cinco, cada cliente ve las mismas dos opciones, en el mismo orden.</p>
        <p>Hay sistemas que muestran Google solo a quien quedó contento y esconden el resto. Google lo llama filtrado de reseñas y lo prohíbe: un perfil que lo hace puede perder sus reseñas.</p>
        <p>Aquí no se filtra a nadie. El comentario privado existe porque hay clientes que prefieren contarte un problema a ti antes que publicarlo, y tú prefieres enterarte.</p>
      </div>
    </section>

    <section class="band" aria-labelledby="panel">
      <div class="wrap">
        <h2 id="panel">Lo que tienes en tu panel</h2>
        <p class="intro">Para decidir con datos de tu propio local, no con intuición.</p>
        <dl class="features">
          <div>
            <dt>Satisfacción</dt>
            <dd>El promedio de estrellas de quienes calificaron, y cuántos lo hicieron.</dd>
          </div>
          <div>
            <dt>Horas de más movimiento</dt>
            <dd>Los escaneos por hora del día, para saber cuándo pasa tu gente.</dd>
          </div>
          <div>
            <dt>Comentarios privados</dt>
            <dd>Cada mensaje con su contacto, filtrable por local y sucursal, y exportable a CSV.</dd>
          </div>
          <div>
            <dt>Locales y sucursales</dt>
            <dd>Cada tarjeta pertenece a una sucursal, así sabes de dónde viene cada opinión.</dd>
          </div>
          <div>
            <dt>Cambios sin reimprimir</dt>
            <dd>El QR apunta a tu enlace, no a Google directo: si cambia tu perfil, cambias el destino y la tarjeta impresa sigue sirviendo.</dd>
          </div>
        </dl>
      </div>
    </section>

    <section class="band" aria-labelledby="planes">
      <div class="wrap">
        <h2 id="planes">Planes para tu local</h2>
        <p class="intro">Con el plan mensual o el kit completo, las tarjetas llegan listas para usar en tu local. No tienes que imprimir nada.</p>
        <div class="plans">
          <article class="plan plan-featured">
            <h3>Plan mensual</h3>
            <p class="plan-price">$24.900 <span>al mes</span></p>
            <p class="plan-founder">Precio de fundador: $19.900 al mes para los primeros 3 locales.</p>
            <ul class="plan-list">
              <li>2 tarjetas NFC personalizadas con el nombre de tu local y una placa para el mostrador</li>
              <li>Configuración del enlace directo para dejar la reseña en tu ficha de Google</li>
              <li>Reporte mensual: toques, reseñas nuevas y promedio de estrellas</li>
              <li>Reposición de tarjetas si se pierden</li>
              <li>Sin contrato ni permanencia</li>
            </ul>
            <p class="plan-guarantee"><strong>Primer mes sin riesgo:</strong> el primer mes se cobra al día 30 solo si tu local recibió más reseñas en Google que el mes anterior. Si no, no pagas nada y retiramos las tarjetas. Desde el segundo mes se paga al inicio de cada mes.</p>
          </article>

          <article class="plan">
            <h3>Kit completo</h3>
            <p class="plan-price">$34.900 <span>pago único</span></p>
            <ul class="plan-list">
              <li>2 tarjetas NFC personalizadas con el nombre de tu local y una placa para el mostrador</li>
              <li>Configuración del enlace directo a tu ficha de Google</li>
              <li>Reporte de los primeros 30 días</li>
              <li>Reporte mensual opcional: $9.900 al mes</li>
            </ul>
          </article>
        </div>
        ${contactCta ? `<div class="actions">${contactCta}</div>` : ""}
        <p class="plans-note">¿Prefieres imprimirlas tú? <a href="/signup">Crea tu cuenta e imprime tus propias tarjetas.</a></p>
      </div>
    </section>

    <section class="band closing" aria-labelledby="empezar">
      <div class="wrap">
        <h2 id="empezar">Empieza con tu primera hoja de tarjetas</h2>
        <p>Creas tu cuenta e imprimes tus tarjetas. Al dejar cada una en su mesa, le asignas el enlace de reseñas de Google de tu local, y puedes cambiarlo cuando quieras.</p>
        <div class="actions">
          <a href="/signup" class="btn btn-dark">Crear cuenta</a>
        </div>
      </div>
    </section>
  </main>

  <footer>
    <div class="wrap">Más Reseñas. Desarrollado por <a href="https://www.juancode.dev">juancode.dev</a>.</div>
  </footer>

  ${SUPABASE_JS_SCRIPT}
  <script>
    (async () => {
      if (!window.supabase) return;
      var sb = window.supabase.createClient("${c.env.SUPABASE_URL}", "${c.env.SUPABASE_ANON_KEY}");

      const { data: { session } } = await sb.auth.getSession();
      const guestView = document.getElementById("guest-view");
      const userView = document.getElementById("user-view");
      const greeting = document.getElementById("user-greeting");

      if (session?.user) {
        guestView.style.display = "none";
        userView.style.display = "";
        greeting.textContent = "Sesión iniciada como " + (session.user.email || "tu cuenta") + ".";

        document.getElementById("logout-btn").addEventListener("click", async () => {
          await sb.auth.signOut();
          window.location.reload();
        });
      }

      // Listen for auth changes (login from other tab, etc.)
      sb.auth.onAuthStateChange((event, session) => {
        if (event === "SIGNED_IN" && session) {
          window.location.reload();
        } else if (event === "SIGNED_OUT") {
          window.location.reload();
        }
      });
    })();
  </script>
</body>
</html>`;

  return new Response(html, {
    status: 200,
    headers: { "Content-Type": "text/html; charset=utf-8" },
  });
};

/** The page's own origin, so the hero card's QR opens /signup on this host; empty if the URL is unknown. */
function originOf(url: string | undefined): string {
  try {
    return url ? new URL(url).origin : "";
  } catch {
    return "";
  }
}

const WHATSAPP_PREFILL = "Hola, quiero las tarjetas de reseñas para mi local";

/** Renders the WhatsApp CTA when `WHATSAPP_VENTAS` is a valid E.164 digit string, or falls back to a validated `BILLING_CONTACT` link. */
function renderContactCta(env: Partial<AppEnv> | undefined): string {
  const whatsapp = env?.WHATSAPP_VENTAS?.trim() ?? "";
  if (/^\d{8,15}$/.test(whatsapp)) {
    const href = `https://wa.me/${whatsapp}?text=${encodeURIComponent(WHATSAPP_PREFILL)}`;
    return `<a href="${href}" class="btn btn-primary" target="_blank" rel="noopener noreferrer">Pedir por WhatsApp</a>`;
  }

  const fallback = safeContactHref(env?.BILLING_CONTACT);
  if (!fallback) return "";

  const isMailto = fallback.toLowerCase().startsWith("mailto:");
  const attrs = isMailto ? "" : ' target="_blank" rel="noopener noreferrer"';
  const label = isMailto ? "Escribir por correo" : "Contactar";
  return `<a href="${escapeHtml(fallback)}" class="btn btn-primary"${attrs}>${label}</a>`;
}
