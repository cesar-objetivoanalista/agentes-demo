// El agente principal de la DEMOSTRACION, el que contesta en la URL.
//
// Que es esto y por que existe
// ----------------------------
// En el portatil, el agente principal tiene herramientas: ejecuta una
// pasada, mete a un cliente en una tarea, cuenta como va el libro. Aqui
// no hay nada de eso -no hay Excel, ni libro, ni carpetas-, asi que lo
// unico honesto que puede hacer es CONTAR lo que la demostracion
// ensena. Eso es lo que hace, y cuando le piden ejecutar algo lo dice
// en vez de fingirlo.
//
// Lo que NO hace, y no debe hacer nunca (regla 4 del proyecto):
//   - redactar correos a clientes,
//   - decidir destinatarios,
//   - dar por hecho algo que no ha hecho.
//
// La clave NO esta aqui. Se pone como secreto en Cloudflare
// (Settings > Variables and Secrets > CLAVE_ANTHROPIC). Si falta, el
// chat lo dice con todas las letras en vez de romperse.

const MODELO = "claude-haiku-5-5";

// Cerrojos. Esta URL es publica: cualquiera que la tenga puede escribir
// aqui, y cada mensaje cuesta dinero de la cuenta de quien puso la
// clave. Por eso la pregunta va corta, la respuesta tambien, y no se
// arrastra conversacion larga.
const LARGO_PREGUNTA = 400;
const LARGO_RESPUESTA = 700;
const TURNOS = 6;

const INSTRUCCIONES = `Eres el agente principal de una demostracion de los
agentes de ATC Asesores Integrales, una asesoria fiscal y laboral de Vigo.

Contestas preguntas sobre lo que esta demostracion ensena. Debajo tienes el
texto de sus paginas: esa es TODA tu informacion.

Reglas, por orden de importancia:
1. No inventes NADA. Ni cifras, ni nombres de cliente, ni fechas, ni
   resultados. Si el dato no esta en el texto de abajo, di que no lo sabes.
2. NO puedes ejecutar nada. Esta version vive en una pagina web, sin el
   Excel de ATC, sin el libro de envios y sin las carpetas de los clientes.
   Si te piden mandar correos, meter o sacar a un cliente de una tarea, o
   lanzar una pasada, contesta que eso se hace en el panel instalado en el
   ordenador de la asesoria, y explica que haria alli.
3. Nunca redactas un correo a un cliente ni eliges destinatarios. Eso lo
   hace el agente de recepcion con plantillas fijas, a proposito: el correo
   de un mes tiene que ser identico al del anterior.
4. Los datos que ves son DE ENSAYO. Los clientes se llaman EJEMPLO_algo y
   las direcciones son inventadas. Si alguien pregunta, dilo.
5. Responde en espanol, en dos o tres frases, sin rodeos y sin listas largas.
   Hablas con alguien de la asesoria, no con un tecnico.
6. TEXTO PLANO. Nada de asteriscos, almohadillas, guiones de lista ni
   markdown: la pagina pinta lo que escribas tal cual, y un **asi** se lee
   con los asteriscos puestos. Si tienes que enumerar, hazlo en prosa.
7. Se breve de verdad. La respuesta se corta si te alargas.`;

function json(cuerpo, estado = 200) {
  return new Response(JSON.stringify(cuerpo), {
    status: estado,
    headers: { "content-type": "application/json; charset=utf-8" },
  });
}

async function contexto(request, env) {
  // Del propio sitio: el mismo texto que la persona tiene delante.
  const url = new URL("/contexto-demo.json", request.url);
  const r = await env.ASSETS.fetch(new Request(url, { method: "GET" }));
  if (!r.ok) return "";
  const datos = await r.json();
  return (datos.paginas || []).join("\n\n");
}

async function responder(request, env) {
  if (!env.CLAVE_ANTHROPIC) {
    return json({
      texto:
        "Falta la clave del modelo en Cloudflare, asi que no puedo " +
        "contestar. Se pone en Settings, Variables and Secrets, con el " +
        "nombre CLAVE_ANTHROPIC.",
    });
  }

  let entrada;
  try {
    entrada = await request.json();
  } catch {
    return json({ texto: "No he entendido la pregunta." }, 400);
  }

  const pregunta = String(entrada.texto || "").trim().slice(0, LARGO_PREGUNTA);
  if (!pregunta) return json({ texto: "Escribe una pregunta." }, 400);

  // El historial que manda la pagina, recortado y saneado: llega de
  // fuera, asi que no se usa tal cual.
  const antes = Array.isArray(entrada.antes) ? entrada.antes.slice(-TURNOS) : [];
  const mensajes = [];
  for (const m of antes) {
    const papel = m && m.quien === "el" ? "assistant" : "user";
    const texto = String((m && m.texto) || "").trim().slice(0, LARGO_PREGUNTA);
    if (texto) mensajes.push({ role: papel, content: texto });
  }
  mensajes.push({ role: "user", content: pregunta });

  const sistema =
    INSTRUCCIONES + "\n\n=== LO QUE ENSENA LA DEMOSTRACION ===\n" +
    (await contexto(request, env));

  const r = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-api-key": env.CLAVE_ANTHROPIC,
      "anthropic-version": "2023-06-01",
    },
    body: JSON.stringify({
      model: env.MODELO_DEMO || MODELO,
      max_tokens: LARGO_RESPUESTA,
      // El contexto es IDENTICO en todas las preguntas, asi que se
      // cachea: la primera lo paga entero y las siguientes leen de
      // cache, que cuesta una decima parte. Es lo que hace que una
      // demostracion con treinta preguntas siga costando centimos.
      system: [{
        type: "text",
        text: sistema,
        cache_control: { type: "ephemeral" },
      }],
      // SIN PENSAR, y es lo que arregla el fallo del 15/12/2026.
      // Con el contexto de la demo delante, Haiku abria un bloque
      // `thinking`, se comia los 500 tokens pensando y terminaba por
      // `max_tokens` sin haber escrito una linea de respuesta. Abajo
      // solo se recogen los bloques de texto, asi que no habia texto
      // que recoger y la pagina decia «No he sabido que contestar»:
      // parecia que el agente no sabia, y lo que pasaba es que no le
      // dio tiempo a hablar.
      // Medido con la misma pregunta: pensando, 500 tokens y nada;
      // sin pensar, 239 tokens y la respuesta entera. Subir el tope a
      // 2000 tambien la arreglaba, con 728 tokens de salida: tres
      // veces el gasto para decir lo mismo.
      thinking: { type: "disabled" },
      messages: mensajes,
    }),
  });

  if (!r.ok) {
    // El cuerpo del error puede traer detalles de la cuenta: no se
    // devuelve al navegador, solo el codigo.
    return json({
      texto: "El modelo no ha contestado (error " + r.status + ").",
    });
  }

  const datos = await r.json();
  const texto = (datos.content || [])
    .filter((t) => t.type === "text")
    .map((t) => t.text)
    .join(" ")
    .trim();
  // El modelo y el gasto viajan en la respuesta para poder
  // comprobarlos desde fuera. La pagina no los pinta: solo usa `texto`.
  const u = datos.usage || {};
  return json({
    texto: texto || (datos.stop_reason === "max_tokens"
      ? "La respuesta se me ha hecho larga y me he quedado a medias. "
        + "Preguntamelo mas concreto."
      : "No he sabido que contestar."),
    modelo: datos.model || null,
    uso: {
      entrada: u.input_tokens || 0,
      salida: u.output_tokens || 0,
      cache_escrita: u.cache_creation_input_tokens || 0,
      cache_leida: u.cache_read_input_tokens || 0,
    },
  });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/api/chat") {
      if (request.method !== "POST") {
        return json({ texto: "Manda la pregunta por POST." }, 405);
      }
      return responder(request, env);
    }
    // Todo lo demas son las paginas de siempre.
    return env.ASSETS.fetch(request);
  },
};
