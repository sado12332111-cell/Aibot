const http = require("http");
const https = require("https");
const WebSocket = require("ws");

// ============================================================================
// KONFİQURASİYA (Render Environment Variables bölməsinə əlavə ediləcək)
// ============================================================================
const PORT = Number(process.env.PORT || 3000);
const DISCORD_BOT_TOKEN = String(process.env.DISCORD_BOT_TOKEN || "").trim();

// İstənilən birini əlavə etmək kifayətdir (Gemini, OpenRouter və ya Groq):
const GEMINI_API_KEY = String(process.env.GEMINI_API_KEY || "").trim();
const OPENROUTER_API_KEY = String(process.env.OPENROUTER_API_KEY || "").trim();
const GROQ_API_KEY = String(process.env.GROQ_API_KEY || "").trim();

const DISCORD_API_BASE = "https://discord.com/api/v10";
const DISCORD_GATEWAY_URL = "wss://gateway.discord.gg/?v=10&encoding=json";

// Hər kanal üçün son 10 mesajlıq yaddaş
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
// AI PROVAYDERLƏRİ (GEMINI / OPENROUTER / GROQ)
// ============================================================================
const askAiBrain = async (channelId, userName, userPrompt) => {
  if (!GEMINI_API_KEY && !OPENROUTER_API_KEY && !GROQ_API_KEY) {
    return "⚠️ AI açarı əlavə edilməyib! Render Environment bölməsinə `GEMINI_API_KEY` (və ya `OPENROUTER_API_KEY`) əlavə et.";
  }

  const history = CHANNEL_MEMORY.get(channelId) || [];
  history.push({ role: "user", content: `${userName}: ${userPrompt}` });
  if (history.length > 10) history.splice(0, history.length - 10);

  try {
    let replyText = "";
      const candidateModels = [
        "gemini-3.5-flash-lite",
        "gemini-3.5-flash",
        "gemini-3.8-flash"
      ];
      let res = null;
      let lastGeminiErr = null;

      for (const modelName of candidateModels) {
        for (let attempt = 1; attempt <= 2; attempt++) {
          try {
            res = await httpsJsonRequest(
              `https://generativelanguage.googleapis.com/v1beta/models/${modelName}:generateContent?key=${encodeURIComponent(GEMINI_API_KEY)}`,
              "POST",
              {},
              {
                systemInstruction: { parts: [{ text: SYSTEM_PROMPT }] },
                contents: geminiContents,
                generationConfig: { temperature: 0.85, maxOutputTokens: 900 }
              }
            );
            if (res) break;
          } catch (err) {
            lastGeminiErr = err;
            await new Promise((r) => setTimeout(r, 800));
          }
        }
        if (res) break;
      }

      if (!res && lastGeminiErr) throw lastGeminiErr;

      replyText =
        res &&
        res.candidates &&
        res.candidates[0] &&
        res.candidates[0].content &&
        res.candidates[0].content.parts &&
        res.candidates[0].content.parts[0]
          ? String(res.candidates[0].content.parts[0].text || "").trim()
          : "";
    } else if (OPENROUTER_API_KEY) {
      // OpenRouter (Pulsuz modellər)
      const res = await httpsJsonRequest(
        "https://openrouter.ai/api/v1/chat/completions",
        "POST",
        {
          Authorization: `Bearer ${OPENROUTER_API_KEY}`,
          "HTTP-Referer": "https://discord.com",
          "X-Title": "AI Discord Bot"
        },
        {
          model: "meta-llama/llama-3.3-70b-instruct:free",
          messages: [{ role: "system", content: SYSTEM_PROMPT }, ...history],
          temperature: 0.85,
          max_tokens: 900
        }
      );

      replyText =
        res && res.choices && res.choices[0] && res.choices[0].message
          ? String(res.choices[0].message.content || "").trim()
          : "";
    } else if (GROQ_API_KEY) {
      // Groq
      const res = await httpsJsonRequest(
        "https://api.groq.com/openai/v1/chat/completions",
        "POST",
        { Authorization: `Bearer ${GROQ_API_KEY}` },
        {
          model: "llama-3.3-70b-versatile",
          messages: [{ role: "system", content: SYSTEM_PROMPT }, ...history],
          temperature: 0.85,
          max_tokens: 900
        }
      );

      replyText =
        res && res.choices && res.choices[0] && res.choices[0].message
          ? String(res.choices[0].message.content || "").trim()
          : "";
    }

    if (!replyText) {
      replyText = "Beynim dondu, təkrar yaz görüm.";
    }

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

    if (payload.op === 10) {
      const interval = Number(payload.d && payload.d.heartbeat_interval) || 41250;
      if (BOT_STATE.heartbeatTimer) clearInterval(BOT_STATE.heartbeatTimer);
      BOT_STATE.heartbeatTimer = setInterval(() => {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ op: 1, d: BOT_STATE.seq }));
        }
      }, interval);

      ws.send(
        JSON.stringify({
          op: 2,
          d: {
            token: DISCORD_BOT_TOKEN,
            intents: 1 | 512 | 4096 | 32768,
            properties: { os: "linux", browser: "ai-bot", device: "ai-bot" }
          }
        })
      );
      return;
    }

    if (payload.op === 0) {
      const eventType = payload.t;
      const data = payload.d || {};

      if (eventType === "READY") {
        BOT_STATE.userId = data.user && data.user.id ? String(data.user.id) : "";
        console.log(`AI aktivdir! Bot ID: ${BOT_STATE.userId}`);
        await registerSlashCommands(BOT_STATE.userId);
        return;
      }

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

        const hasAiTriggerWord = /(?:^|\s)ai(?:$|\s|[,.!?])/i.test(content);

        if (!isMentioned && !isReplyToBot && !hasAiTriggerWord) return;

        const cleanedPrompt = content
          .replace(new RegExp(`<@!?${BOT_STATE.userId}>`, "g"), "")
          .replace(/(?:^|\s)ai(?:$|\s|[,.!?])/gi, " ")
          .trim();

        const userPrompt = cleanedPrompt || "Salam, nə var nə yox?";
        const authorName = data.author.global_name || data.author.username || "İstifadəçi";

        discordApi(`/channels/${data.channel_id}/typing`, "POST").catch(() => {});

        const aiAnswer = await askAiBrain(data.channel_id, authorName, userPrompt);

        await discordApi(`/channels/${data.channel_id}/messages`, "POST", {
          content: aiAnswer,
          message_reference: { message_id: data.id }
        }).catch((err) => console.error("Mesaj göndərmə xətası:", err.message));
        return;
      }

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
          const appId = String(data.application_id || BOT_STATE.userId || "");

          await discordApi(`/interactions/${data.id}/${data.token}/callback`, "POST", {
            type: 5
          });

          const aiAnswer = await askAiBrain(channelId, userName, question);

          await discordApi(
            `/webhooks/${appId}/${data.token}/messages/@original`,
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
// RENDER ÜÇÜN HEALTH-CHECK VƏ KEEP-ALIVE WEB SERVER
// ============================================================================
const server = http.createServer((req, res) => {
  res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify({ ok: true, bot: "AI", status: "running" }));
});

server.listen(PORT, "0.0.0.0", () => {
  console.log(`Server ${PORT} portunda işləyir.`);
  connectDiscordGateway();

  // Render pulsuz planda yuxuya getməsin deyə hər 4 dəqiqədən bir özünə ping atır
  const selfUrl = String(process.env.RENDER_EXTERNAL_URL || "https://aibot-5ur8.onrender.com").replace(/\/$/, "");
  setInterval(() => {
    https.get(selfUrl, (r) => r.resume()).on("error", () => {});
  }, 4 * 60 * 1000);
});
