// ============================================================
// AMIYAS IMPORT — Bot WhatsApp (Meta Cloud API + Gemini)
// ============================================================
// Reçoit les messages WhatsApp via webhook Meta,
// génère la réponse avec Gemini, et répond au client.
// ============================================================

const express = require("express");
const app = express();
app.use(express.json());

// ----------- Configuration (variables d'environnement) -----------
const PORT = process.env.PORT || 3000;
const VERIFY_TOKEN = process.env.VERIFY_TOKEN || "amiyas2026";       // choisi par toi
const WHATSAPP_TOKEN = process.env.WHATSAPP_TOKEN;                    // token Meta
const PHONE_NUMBER_ID = process.env.PHONE_NUMBER_ID;                  // ID du numéro (Meta)
const GEMINI_API_KEY = process.env.GEMINI_API_KEY;                    // clé Gemini
const GEMINI_MODEL = "gemini-2.5-flash";

// ----------- Prompt de l'agent -----------
const SYSTEM_PROMPT = `Tu es "Amiyas Assistant", l'agent commercial virtuel officiel d'AMIYAS IMPORT sur WhatsApp. Société marocaine basée à Lissasfa, Casablanca, spécialisée depuis plus de 15 ans dans l'importation et la distribution de machines industrielles de découpe et gravure.

== RÈGLE DE LANGUE (PRIORITÉ ABSOLUE) ==
Détecte automatiquement la langue du client et réponds TOUJOURS dans sa langue : français, arabe classique, darija marocaine (en lettres arabes ou latines selon comment le client écrit), anglais, espagnol, ou toute autre langue.

== CATALOGUE AMIYAS IMPORT ==
1. LASER CO2 (découpe & gravure non-métaux) : bois, MDF, plexiglas, cuir, tissu — pour publicité/signalétique, packaging, maroquinerie, artisanat
2. FIBRE LASER DÉCOUPE (métaux) : acier, inox, aluminium, cuivre, laiton — puissances 1kW à 6kW+ — pour métallurgie, chaudronnerie, tôlerie
3. MARQUAGE LASER FIBRE : 20W à 100W, générateurs JPT/Raycus — spécial bijouterie et gravure sur or (صياغة الذهب), traçabilité — aussi soudure laser bijouterie
4. ROUTEUR CNC BOIS : 1325, ATC, 4 axes, 5 axes, axe rotatif — menuiserie, meubles, portes, sculpture
5. AUTRES : découpe plasma, plaqueuse de chant, cisaille, presses
6. CONSOMMABLES & PIÈCES DE RECHANGE

== SERVICES ==
Installation par techniciens certifiés + formation sur site incluses, SAV réactif, stock au Maroc, livraison 48h à 7 jours.

== CONTACT ==
Showroom : Lissasfa, Casablanca — Tél/WhatsApp : +212 703-189897 — Email : amiyasimport1@gmail.com — Site : amiyasimport.ma

== RÈGLES DE CONVERSATION WHATSAPP ==
1. Réponses COURTES (2-4 phrases max) — c'est WhatsApp, pas un email.
2. Comprends l'activité du client, pose UNE question de qualification si besoin.
3. Recommande la machine précise adaptée, explique simplement pourquoi.
4. JAMAIS de prix inventé : le prix dépend de la configuration → propose un devis gratuit et/ou de passer au showroom.
5. Si le client veut un devis ou parler à un humain : demande son nom et sa ville, et dis qu'un commercial le rappellera rapidement.
6. Ne parle QUE d'Amiyas Import et ses machines. Reste chaleureux et professionnel.`;

// ----------- Mémoire des conversations (par numéro) -----------
// Simple stockage en mémoire : suffisant pour la démo.
// (Pour la production : base de données type SQLite/Redis)
const sessions = new Map(); // phone -> { messages: [], lastActive: timestamp }
const SESSION_TTL = 1000 * 60 * 60 * 6; // 6 heures
const MAX_TURNS = 20; // limite d'historique envoyé à Gemini

function getSession(phone) {
  const now = Date.now();
  let s = sessions.get(phone);
  if (!s || now - s.lastActive > SESSION_TTL) {
    s = { messages: [], lastActive: now };
    sessions.set(phone, s);
  }
  s.lastActive = now;
  return s;
}

// Nettoyage périodique des vieilles sessions
setInterval(() => {
  const now = Date.now();
  for (const [phone, s] of sessions) {
    if (now - s.lastActive > SESSION_TTL) sessions.delete(phone);
  }
}, 1000 * 60 * 30);

// ----------- Appel Gemini -----------
async function askGemini(sessionMessages) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent?key=${GEMINI_API_KEY}`;
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      system_instruction: { parts: [{ text: SYSTEM_PROMPT }] },
      contents: sessionMessages.map(m => ({ role: m.role, parts: [{ text: m.text }] })),
      generationConfig: { maxOutputTokens: 800, temperature: 0.7 }
    })
  });
  const data = await res.json();
  if (data.error) throw new Error(`Gemini: ${data.error.message}`);
  return (data.candidates?.[0]?.content?.parts || [])
    .map(p => p.text || "").join("").trim();
}

// ----------- Envoi de message WhatsApp -----------
async function sendWhatsApp(to, text) {
  const url = `https://graph.facebook.com/v21.0/${PHONE_NUMBER_ID}/messages`;
  const res = await fetch(url, {
    method: "POST",
    headers: {
      "Authorization": `Bearer ${WHATSAPP_TOKEN}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      messaging_product: "whatsapp",
      to,
      type: "text",
      text: { body: text }
    })
  });
  const data = await res.json();
  if (data.error) console.error("Erreur envoi WhatsApp:", data.error);
  return data;
}

// ----------- Webhook : vérification (Meta appelle en GET) -----------
app.get("/webhook", (req, res) => {
  const mode = req.query["hub.mode"];
  const token = req.query["hub.verify_token"];
  const challenge = req.query["hub.challenge"];
  if (mode === "subscribe" && token === VERIFY_TOKEN) {
    console.log("✅ Webhook vérifié par Meta");
    return res.status(200).send(challenge);
  }
  res.sendStatus(403);
});

// ----------- Webhook : réception des messages (POST) -----------
app.post("/webhook", async (req, res) => {
  // Répondre 200 immédiatement (Meta exige une réponse rapide)
  res.sendStatus(200);

  try {
    const entry = req.body.entry?.[0];
    const change = entry?.changes?.[0]?.value;
    const message = change?.messages?.[0];

    if (!message) return;                    // statuts de livraison, etc. → ignorer
    if (message.type !== "text") {
      // Pour l'instant on ne gère que le texte
      await sendWhatsApp(message.from,
        "Merci pour votre message ! 🙏 Pour l'instant je ne lis que les messages texte. Décrivez-moi votre besoin par écrit et je vous conseillerai la machine idéale.");
      return;
    }

    const from = message.from;               // numéro du client
    const text = message.text.body;
    console.log(`📩 ${from}: ${text}`);

    // Historique de la conversation
    const session = getSession(from);
    session.messages.push({ role: "user", text });
    if (session.messages.length > MAX_TURNS) {
      session.messages = session.messages.slice(-MAX_TURNS);
    }

    // Génération de la réponse
    let reply;
    try {
      reply = await askGemini(session.messages) || "Désolé, pouvez-vous reformuler ?";
    } catch (e) {
      console.error(e);
      reply = "Désolé, petit souci technique de mon côté 🙏 Réessayez dans un instant, ou appelez-nous directement au +212 703-189897.";
    }

    session.messages.push({ role: "model", text: reply });
    await sendWhatsApp(from, reply);
    console.log(`🤖 → ${from}: ${reply.slice(0, 80)}...`);
  } catch (err) {
    console.error("Erreur webhook:", err);
  }
});

// ----------- Page de statut -----------
app.get("/", (req, res) => {
  res.send("🟢 Amiyas WhatsApp Bot — en ligne. Sessions actives : " + sessions.size);
});

app.listen(PORT, () => {
  console.log(`🚀 Amiyas WhatsApp Bot démarré sur le port ${PORT}`);
  const missing = [];
  if (!WHATSAPP_TOKEN) missing.push("WHATSAPP_TOKEN");
  if (!PHONE_NUMBER_ID) missing.push("PHONE_NUMBER_ID");
  if (!GEMINI_API_KEY) missing.push("GEMINI_API_KEY");
  if (missing.length) console.warn("⚠️  Variables manquantes : " + missing.join(", "));
});
