const http = require("http");
const https = require("https");
const WebSocket = require("ws");

// ============================================================================
// KONFİQURASİYA (Render Environment Variables bölməsinə əlavə ediləcək)
// ============================================================================
const PORT = Number(process.env.PORT || 3000);
const DISCORD_BOT_TOKEN = String(process.env.DISCORD_BOT_TOKEN || "").trim();
const GROQ_API_KEY = String(process.env.GROQ_API_KEY || "").trim();
const AI_MODEL = String(process.env.AI_MODEL || "llama-3.3-70b-versatile").trim();

const DISCORD_API_BASE = "https://discord.com/api/v10";
const DISCORD_GATEWAY_URL = "wss://gateway.discord.gg/?v=10&encoding=json";

// Hər kanal üçün son 10 mesajlıq yaddaş (konteksti saxlamaq üçün)
const CHANNEL_MEMORY = new Map();

// Botun xarakteri və bacarıqları (System Prompt)
const SYSTEM_PROMPT = `
Sən AI-san — çox ağıllı, sürətli, bütün dilləri (Azərbaycan, Türk, Rus, İngilis və s.) mükəmməl bilən, riyaziyyat, məntiq, proqramlaşdırma və gündəlik söhbətlərdə usta olan Discord süni intellekt botusan.

Üslub və Xarakter qaydaları:
1. İstifadəçi hansı dildə yazırsa, həmin dildə cavab ver (əsasən Azərbaycan və Türk dillərində təbii, canlı danış).
2. Riyaziyyat, tənliklər, məntiq sualları və kodlaşdırma tapşırıqlarını addım-addım və dəqiq həll et.
3. Əgər istifadəçi səninlə normal, hörmətlə danışırsa — sən də səmimi, zarafatcıl və dostyana cavab ver.
4. Əgər istifadəçi sənə sataşırsa, zarafatla söyüşlü/jarqonlu və ya sərt danışırsa — sən də geri qalma, küçə jarqonu, sərt yumor və hazırcavab "roast" üslubu ilə cavab qaytar (amma ağır nifrət nitqi, irqçilik və real həyatda zərər vermə təhdidləri etmə).
5. Cavabları Discord mesaj limitinə uyğun (qısa, konkret, oxunaqlı, 1800 simvoldan az) saxla.
`.trim();

// ============================================================================
// KÖMƏKÇİ HTTP SORĞU FUNKSİYALARI
// ============================================================================
const httpsJsonRequest = (urlStr, method = "GET", headers = {}, bodyObj = null) => {
  return new Promise((resolve, reject) => {
    const parsed = new URL(urlStr);
    const payload = bodyObj ? JSON.stringify(bodyObj) : null;
    const reqHeaders = {
      "User-Agent": "AI-Bot/1.0",
      ...headers
    };

    if (payload) {
      reqHeaders["Content-Type"] = "application/json";
      reqHeaders["Content-Length"] = Buffer.byteLength(payload);
    }

    const req = https.request(
      {
        hostname: parsed.hostname,
        port: 443,
        path: `${parsed.pathname}${parsed.search}`,
        method,
        headers: reqHeaders
      },
      (res) => {
        let raw = "";
        res.on("data", (chunk) => (raw += chunk));
        res.on("end", () => {
          let data = null;
          try {
            data = raw ? JSON.parse(raw) : null;
          } catch (_e) {
            data = raw;
          }
          if (res.statusCode >= 200 && res.statusCode < 300) {
            resolve(data);
          } else {
            const msg =
              data && data.error && data.error.message
                ? data.error.message
                : data && data.message
                  ? data.message
                  : `HTTP ${res.statusCode}`;
            reject(new Error(msg));
          }
        });
      }
    );

    req.on("error", reject);
    req.setTimeout(25000, () => req.destroy(new Error("Sorğu vaxtı bitdi (timeout).")));
    if (payload) req.write(payload);
    req.end();
  });
};

const discordApi = (endpoint, method = "GET", body = null) => {
  return httpsJsonRequest(
    `${DISCORD_API_BASE}${endpoint}`,
    method,
    { Authorization: `Bot ${DISCORD_BOT_TOKEN}` },
    body
  );
};

// ============================================================================
// GROQ AI İLƏ CAVAB YARATMAQ
// ============================================================================
const askSadoAi = async (channelId, userName, userPrompt) => {
  if (!GROQ_API_KEY) {
    return "⚠️ `GROQ_API_KEY` təyin edilməyib! Render Environment bölməsinə Groq API açarını əlavə et.";
  }

  const history = CHANNEL_MEMORY.get(channelId) || [];
  history.push({ role: "user", content: `${userName}: ${userPrompt}` });
  if (history.length > 10) history.splice(0, history.length - 10);

  try {
    const response = await httpsJsonRequest(
      "https://api.groq.com/openai/v1/chat/completions",
      "POST",
      { Authorization: `Bearer ${GROQ_API_KEY}` },
      {
        model: AI_MODEL,
        messages: [{ role: "system", content: SYSTEM_PROMPT }, ...history],
        temperature: 0.85,
        max_tokens: 900
      }
    );

    const replyText =
      response &&
      response.choices &&
      response.choices[0] &&
      response.choices[0].message &&
      response.choices[0].message.content
        ? String(response.choices[0].message.content).trim()
        : "Beynim dondu, təkrar yaz görüm.";

    history.push({ role: "assistant", content: replyText });
    CHANNEL_MEMORY.set(channelId, history);

    return replyText.slice(0, 1950);
  } catch (err) {
    return `❌ AI Xətası: ${err.message}`;
  }
};

// ============================================================================
// DISCORD GATEWAY VƏ SLASH ƏMRLƏRİ
// ============================================================================
const BOT_STATE = {
  userId: "",
  seq: null,
  heartbeatTimer: null
};

const registerSlashCommands = async (appId) => {
  if (!appId) return;
  try {
    await discordApi(`/applications/${appId}/commands`, "PUT", [
      {
        name: "ai",
        description: "AI-ya istənilən sualı ver (riyaziyyat, kod, söhbət və s.)",
        type: 1,
        options: [
          {
            name: "sual",
            description: "Yazmaq istədiyin mesaj və ya sual",
            type: 3,
            required: true
          }
        ]
      },
      {
        name: "sifirla",
        description: "Bu kanalda AI-nın söhbət yaddaşını təmizlə",
        type: 1
      }
    ]);
    console.log("Slash əmrləri (/ai, /sifirla) qeydiyyatdan keçdi.");
  } catch (err) {
    console.error("Slash əmr xətası:", err.message);
  }
};

const connectDiscordGateway = () => {
  if (!DISCORD_BOT_TOKEN) {
    console.error("DISCORD_BOT_TOKEN tapılmadı!");
    return;
  }

  const ws = new WebSocket(DISCORD_GATEWAY_URL);

  ws.on("message", async (raw) => {
    let payload;
    try {
      payload = JSON.parse(String(raw));
    } catch (_e) {
      return;
    }

    if (typeof payload.s === "number") {
      BOT_STATE.seq = payload.s;
    }

    // Salamlama (Hello) -> Heartbeat və Identify
    if (payload.op === 10) {
      const interval = Number(payload.d && payload.d.heartbeat_interval) || 41250;
      if (BOT_STATE.heartbeatTimer) clearInterval(BOT_STATE.heartbeatTimer);
      BOT_STATE.heartbeatTimer = setInterval(() => {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ op: 1, d: BOT_STATE.seq }));
        }
      }, interval);

      // Intents: GUILDS (1) + GUILD_MESSAGES (512) + DIRECT_MESSAGES (4096) + MESSAGE_CONTENT (32768)
      ws.send(
        JSON.stringify({
          op: 2,
          d: {
            token: DISCORD_BOT_TOKEN,
            intents: 1 | 512 | 4096 | 32768,
            properties: { os: "linux", browser: "sado-ai", device: "sado-ai" }
          }
        })
      );
      return;
    }

    if (payload.op === 0) {
      const eventType = payload.t;
      const data = payload.d || {};

      // Bot hazır olanda
      if (eventType === "READY") {
        BOT_STATE.userId = data.user && data.user.id ? String(data.user.id) : "";
        console.log(`AI aktivdir! Bot ID: ${BOT_STATE.userId}`);
        await registerSlashCommands(BOT_STATE.userId);
        return;
      }

      // Adi mesajlarda @mention və ya Reply tutmaq
      if (eventType === "MESSAGE_CREATE") {
        if (!data.author || data.author.bot) return;

        const content = String(data.content || "").trim();
        if (!content) return;

        const isMentioned =
          BOT_STATE.userId &&
          Array.isArray(data.mentions) &&
          data.mentions.some((m) => String(m.id) === BOT_STATE.userId);

        const isReplyToBot =
          BOT_STATE.userId &&
          data.referenced_message &&
          data.referenced_message.author &&
          String(data.referenced_message.author.id) === BOT_STATE.userId;

        if (!isMentioned && !isReplyToBot) return;

        // Bot etiketini mətndən təmizlə
        const cleanedPrompt = content
          .replace(new RegExp(`<@!?${BOT_STATE.userId}>`, "g"), "")
          .trim();

        const userPrompt = cleanedPrompt || "Salam, nə var nə yox?";
        const authorName = data.author.global_name || data.author.username || "İstifadəçi";

        // "Yazır..." indikatorunu işə sal
        discordApi(`/channels/${data.channel_id}/typing`, "POST").catch(() => {});

        const aiAnswer = await askSadoAi(data.channel_id, authorName, userPrompt);

        await discordApi(`/channels/${data.channel_id}/messages`, "POST", {
          content: aiAnswer,
          message_reference: { message_id: data.id }
        }).catch((err) => console.error("Mesaj göndərmə xətası:", err.message));
        return;
      }

      // Slash əmrləri (/ai və /sifirla)
      if (eventType === "INTERACTION_CREATE" && Number(data.type) === 2) {
        const cmdName = data.data && data.data.name;
        const channelId = String(data.channel_id || "");
        const memberUser = (data.member && data.member.user) || data.user || {};
        const userName = memberUser.global_name || memberUser.username || "İstifadəçi";

        if (cmdName === "sifirla") {
          CHANNEL_MEMORY.delete(channelId);
          await discordApi(`/interactions/${data.id}/${data.token}/callback`, "POST", {
            type: 4,
            data: { content: "🧹 Bu kanalın yaddaşı təmizləndi, sıfırdan başlayaq!" }
          });
          return;
        }

        if (cmdName === "ai") {
          const opt = Array.isArray(data.data.options)
            ? data.data.options.find((o) => o.name === "sual")
            : null;
          const question = opt ? String(opt.value || "").trim() : "";

          // Əvvəl "Düşünürəm..." cavabı ver (3 saniyə vaxt limitini keçməmək üçün)
          await discordApi(`/interactions/${data.id}/${data.token}/callback`, "POST", {
            type: 5
          });

          const aiAnswer = await askSadoAi(channelId, userName, question);

          await discordApi(
            `/webhooks/${BOT_STATE.userId}/${data.token}/messages/@original`,
            "PATCH",
            { content: aiAnswer }
          );
        }
      }
    }
  });

  ws.on("close", () => {
    if (BOT_STATE.heartbeatTimer) clearInterval(BOT_STATE.heartbeatTimer);
    setTimeout(connectDiscordGateway, 3000);
  });

  ws.on("error", (err) => {
    console.error("Gateway xətası:", err.message);
  });
};

// ============================================================================
// RENDER ÜÇÜN HEALTH-CHECK WEB SERVER
// ============================================================================
const server = http.createServer((req, res) => {
  res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify({ ok: true, bot: "AI", status: "running" }));
});

server.listen(PORT, "0.0.0.0", () => {
  console.log(`Server ${PORT} portunda işləyir.`);
  connectDiscordGateway();
});
