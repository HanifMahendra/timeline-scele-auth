import crypto from 'node:crypto';
import express from 'express';

const WIB_OFFSET_MS = 7 * 60 * 60 * 1000;
const ANCIENT_OVERDUE_MS = 14 * 24 * 60 * 60 * 1000;
const LINK_CODE_TTL_MS = 10 * 60 * 1000;
const LINK_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const EPHEMERAL_FLAG = 64;

const BULAN_ID = [
  'Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun',
  'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des',
];

export const DISCORD_SLASH_COMMANDS = [
  { name: 'today', description: 'Lihat tugas SCELE yang jatuh tempo hari ini' },
  { name: 'upcoming', description: 'Lihat tugas SCELE yang akan datang' },
  { name: 'overdue', description: 'Lihat tugas SCELE yang terlambat dan belum selesai' },
  { name: 'summary', description: 'Ringkasan lengkap deadline SCELE kamu' },
  {
    name: 'link',
    description: 'Hubungkan akun Discord ini dengan Scheduler menggunakan kode dari dashboard',
    options: [
      {
        name: 'code',
        description: 'Kode 6 karakter dari Pengaturan Profil di dashboard Scheduler',
        type: 3, // STRING
        required: true,
      },
    ],
  },
  {
    name: 'setchannel',
    description: 'Atur tujuan pengingat harian: channel server ini atau DM pribadi',
    options: [
      {
        name: 'target',
        description: 'Pilih tujuan pengingat harian',
        type: 3, // STRING
        required: true,
        choices: [
          { name: 'Channel ini', value: 'here' },
          { name: 'DM pribadi (default)', value: 'dm' },
        ],
      },
    ],
  },
];

// DER prefix for a raw 32-byte Ed25519 SubjectPublicKeyInfo key.
const ED25519_SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');

export function verifyDiscordSignature({ publicKeyHex, signatureHex, timestamp, rawBody }) {
  if (!publicKeyHex || !signatureHex || !timestamp || !rawBody) return false;
  if (!/^[a-f0-9]{64}$/i.test(publicKeyHex) || !/^[a-f0-9]{128}$/i.test(signatureHex)) {
    return false;
  }
  try {
    const publicKeyDer = Buffer.concat([ED25519_SPKI_PREFIX, Buffer.from(publicKeyHex, 'hex')]);
    const keyObject = crypto.createPublicKey({ key: publicKeyDer, format: 'der', type: 'spki' });
    const message = Buffer.concat([
      Buffer.from(String(timestamp), 'utf8'),
      Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(String(rawBody), 'utf8'),
    ]);
    return crypto.verify(null, message, keyObject, Buffer.from(signatureHex, 'hex'));
  } catch {
    return false;
  }
}

export function generateLinkCode(length = 6) {
  const bytes = crypto.randomBytes(length);
  let code = '';
  for (let i = 0; i < length; i += 1) {
    code += LINK_CODE_ALPHABET[bytes[i] % LINK_CODE_ALPHABET.length];
  }
  return code;
}

function timingSafeBearerMatch(headerValue, expectedSecret) {
  if (!expectedSecret || typeof headerValue !== 'string') return false;
  const match = headerValue.match(/^Bearer\s+(.+)$/i);
  if (!match) return false;
  const provided = Buffer.from(match[1].trim(), 'utf8');
  const expected = Buffer.from(expectedSecret, 'utf8');
  if (provided.length !== expected.length) return false;
  return crypto.timingSafeEqual(provided, expected);
}

function taskKeys(task) {
  const keys = [];
  if (task?.activityId) keys.push(String(task.activityId));
  if (task?.url) keys.push(String(task.url));
  else if (task?.title) keys.push(String(task.title));
  return keys;
}

function isCompletedTask(task, completedSet) {
  if (task?.submissionStatus === 'submitted') return true;
  return taskKeys(task).some((key) => completedSet.has(key));
}

function formatWibDeadline(deadlineISO) {
  if (!deadlineISO) return 'Tanpa deadline';
  const ms = Date.parse(deadlineISO);
  if (!Number.isFinite(ms)) return 'Tanpa deadline';
  const wib = new Date(ms + WIB_OFFSET_MS);
  const day = wib.getUTCDate();
  const month = BULAN_ID[wib.getUTCMonth()];
  const time = wib.toISOString().slice(11, 16);
  return `${day} ${month}, ${time} WIB`;
}

export function classifyTimelineTasks(timelineDoc, completedIds = [], nowMs = Date.now()) {
  const completedSet = new Set(Array.isArray(completedIds) ? completedIds : []);
  const raw = [
    ...(Array.isArray(timelineDoc?.today) ? timelineDoc.today : []),
    ...(Array.isArray(timelineDoc?.upcoming) ? timelineDoc.upcoming : []),
    ...(Array.isArray(timelineDoc?.overdue) ? timelineDoc.overdue : []),
  ];

  // Deduplicate by primary key so tasks never appear twice.
  const unique = [];
  const seen = new Set();
  for (const task of raw) {
    if (!task || task.lifecycleState === 'missing') continue;
    const key = task.activityId || task.url || task.title;
    if (!key || seen.has(key)) continue;
    seen.add(key);
    unique.push(task);
  }

  const todayStr = new Date(nowMs + WIB_OFFSET_MS).toISOString().slice(0, 10);
  const today = [];
  const upcoming = [];
  const overdue = [];

  for (const task of unique) {
    if (isCompletedTask(task, completedSet)) continue;
    if (!task.deadlineISO) continue;
    const dlMs = Date.parse(task.deadlineISO);
    if (!Number.isFinite(dlMs)) continue;

    if (dlMs < nowMs) {
      if (nowMs - dlMs <= ANCIENT_OVERDUE_MS) overdue.push(task);
      continue;
    }

    const dlDateStr = new Date(dlMs + WIB_OFFSET_MS).toISOString().slice(0, 10);
    if (dlDateStr === todayStr) today.push(task);
    else upcoming.push(task);
  }

  const byDeadline = (a, b) => String(a.deadlineISO).localeCompare(String(b.deadlineISO));
  today.sort(byDeadline);
  upcoming.sort(byDeadline);
  overdue.sort(byDeadline);

  return { today, upcoming, overdue };
}

function formatTaskLine(task) {
  const title = String(task.title || 'Tugas').slice(0, 90);
  const course = String(task.course || '').slice(0, 45);
  const deadline = formatWibDeadline(task.deadlineISO);
  const label = task.url ? `[${title}](<${task.url}>)` : `**${title}**`;
  const draftTag = task.submissionStatus === 'draft' ? ' *(Draft)*' : '';
  return `• ${label}${draftTag} — ${course} (${deadline})`;
}

export function formatDiscordCommandReply(command, timelineDoc, completedIds = [], nowMs = Date.now()) {
  if (!timelineDoc) {
    return 'Belum ada data timeline tersimpan. Buka dashboard Scheduler dan klik **Sinkronkan** terlebih dahulu.';
  }

  const { today, upcoming, overdue } = classifyTimelineTasks(timelineDoc, completedIds, nowMs);

  if (command === 'today') {
    if (today.length === 0) return '✅ **Hari ini aman!** Tidak ada tugas yang jatuh tempo hari ini.';
    const lines = today.slice(0, 12).map(formatTaskLine);
    return `📌 **Deadline Hari Ini (${today.length})**\n${lines.join('\n')}`.slice(0, 1950);
  }

  if (command === 'overdue') {
    if (overdue.length === 0) return '✅ **Tidak ada tugas terlambat** dalam 14 hari terakhir.';
    const lines = overdue.slice(0, 12).map(formatTaskLine);
    return `⚠️ **Tugas Terlambat (${overdue.length})**\n${lines.join('\n')}`.slice(0, 1950);
  }

  if (command === 'upcoming') {
    if (upcoming.length === 0) return '📭 Tidak ada tugas mendatang yang tercatat di SCELE.';
    const lines = upcoming.slice(0, 12).map(formatTaskLine);
    const more = upcoming.length > 12 ? `\n…dan ${upcoming.length - 12} tugas lainnya di dashboard.` : '';
    return `🗓️ **Tugas Mendatang (${upcoming.length})**\n${lines.join('\n')}${more}`.slice(0, 1950);
  }

  // Default: 'summary' / daily digest
  const sections = [];
  sections.push(
    `📊 **Ringkasan Timeline SCELE** — Hari ini: **${today.length}** · Mendatang: **${upcoming.length}** · Terlambat: **${overdue.length}**`
  );

  if (today.length > 0) {
    sections.push(`📌 **Hari Ini**\n${today.slice(0, 6).map(formatTaskLine).join('\n')}`);
  }
  if (overdue.length > 0) {
    sections.push(`⚠️ **Terlambat (belum selesai)**\n${overdue.slice(0, 5).map(formatTaskLine).join('\n')}`);
  }
  if (upcoming.length > 0) {
    sections.push(`🗓️ **Mendatang Terdekat**\n${upcoming.slice(0, 5).map(formatTaskLine).join('\n')}`);
  }
  if (today.length === 0 && overdue.length === 0 && upcoming.length === 0) {
    sections.push('✅ Semua tugas aktif sudah beres!');
  }

  return sections.join('\n\n').slice(0, 1950);
}

async function sendDiscordChannelMessage(botToken, channelId, content, fetchImpl = fetch) {
  const msgRes = await fetchImpl(`https://discord.com/api/v10/channels/${encodeURIComponent(String(channelId))}/messages`, {
    method: 'POST',
    headers: {
      Authorization: `Bot ${botToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ content }),
  });
  return msgRes.ok;
}

async function sendDiscordDm(botToken, discordUserId, content, fetchImpl = fetch) {
  const dmRes = await fetchImpl('https://discord.com/api/v10/users/@me/channels', {
    method: 'POST',
    headers: {
      Authorization: `Bot ${botToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ recipient_id: String(discordUserId) }),
  });
  if (!dmRes.ok) return false;
  const channel = await dmRes.json();
  if (!channel?.id) return false;

  return sendDiscordChannelMessage(botToken, channel.id, content, fetchImpl);
}

export function createDiscordRouter({
  db,
  requireFirebaseUser,
  env = process.env,
  fetchImpl = fetch,
  now = () => Date.now(),
  logger = {},
}) {
  const router = express.Router();

  const appId = String(env.DISCORD_APP_ID || '').trim();
  const publicKey = String(env.DISCORD_PUBLIC_KEY || '').trim();
  const botToken = String(env.DISCORD_BOT_TOKEN || '').trim();
  const digestSecret = String(env.DISCORD_DIGEST_SECRET || '').trim();
  const inviteUrl = appId
    ? `https://discord.com/oauth2/authorize?client_id=${encodeURIComponent(appId)}&scope=bot%20applications.commands&permissions=2048`
    : null;

  async function loadUserTimelineAndCompleted(uid) {
    const [timelineSnap, stateSnap] = await Promise.all([
      db.collection('userTimelines').doc(uid).get(),
      db.collection('taskStates').doc(uid).get(),
    ]);
    const timelineDoc = timelineSnap.exists ? timelineSnap.data() : null;
    const completedIds = stateSnap.exists && Array.isArray(stateSnap.data()?.completedIds)
      ? stateSnap.data().completedIds
      : [];
    return { timelineDoc, completedIds };
  }

  // Dashboard-authenticated endpoints for pairing a Discord account.
  router.get('/status', requireFirebaseUser, async (req, res, next) => {
    try {
      const uid = req.user.uid;
      const snap = await db.collection('discordLinks').where('uid', '==', uid).limit(1).get();
      const linked = !snap.empty;
      const doc = linked ? snap.docs[0] : null;
      const data = doc ? doc.data() : null;
      const reminderHourWib = Number.isInteger(data?.reminderHourWib) && data.reminderHourWib >= 0 && data.reminderHourWib <= 23
        ? data.reminderHourWib
        : 7;
      const reminderEnabled = data?.reminderEnabled !== false;
      res.json({
        configured: Boolean(publicKey),
        inviteUrl,
        linked,
        ...(doc ? {
          discordUserId: doc.id,
          linkedAt: data?.linkedAt || null,
          deliveryTarget: data?.channelId ? 'channel' : 'dm',
          reminderHourWib,
          reminderEnabled,
        } : {}),
      });
    } catch (error) {
      next(error);
    }
  });

  router.patch('/preferences', requireFirebaseUser, async (req, res, next) => {
    try {
      const uid = req.user.uid;
      const snap = await db.collection('discordLinks').where('uid', '==', uid).limit(1).get();
      if (snap.empty) {
        res.status(404).json({ error: 'DISCORD_NOT_LINKED', message: 'Hubungkan akun Discord terlebih dahulu.' });
        return;
      }

      const body = req.body || {};
      const patch = {};
      if (body.reminderHourWib !== undefined) {
        const hour = Number(body.reminderHourWib);
        if (!Number.isInteger(hour) || hour < 0 || hour > 23) {
          res.status(400).json({ error: 'INVALID_REMINDER_HOUR', message: 'Jam pengingat harus antara 0 dan 23 (WIB).' });
          return;
        }
        patch.reminderHourWib = hour;
      }
      if (body.reminderEnabled !== undefined) {
        if (typeof body.reminderEnabled !== 'boolean') {
          res.status(400).json({ error: 'INVALID_REMINDER_ENABLED', message: 'Status pengingat harus berupa boolean.' });
          return;
        }
        patch.reminderEnabled = body.reminderEnabled;
      }

      const doc = snap.docs[0];
      const existing = doc.data() || {};
      const updated = {
        ...existing,
        ...patch,
        updatedAt: new Date(now()).toISOString(),
      };
      await db.collection('discordLinks').doc(doc.id).set(updated);

      const reminderHourWib = Number.isInteger(updated.reminderHourWib) ? updated.reminderHourWib : 7;
      const reminderEnabled = updated.reminderEnabled !== false;
      res.json({ linked: true, reminderHourWib, reminderEnabled });
    } catch (error) {
      next(error);
    }
  });

  router.post('/link-code', requireFirebaseUser, async (req, res, next) => {
    try {
      const uid = req.user.uid;
      const code = generateLinkCode(6);
      const expiresAtMs = now() + LINK_CODE_TTL_MS;
      await db.collection('discordLinkCodes').doc(code).set({
        uid,
        expiresAtMs,
        createdAt: new Date(now()).toISOString(),
      });
      res.status(201).json({
        code,
        expiresAt: new Date(expiresAtMs).toISOString(),
      });
    } catch (error) {
      next(error);
    }
  });

  router.delete('/link', requireFirebaseUser, async (req, res, next) => {
    try {
      const uid = req.user.uid;
      const snap = await db.collection('discordLinks').where('uid', '==', uid).get();
      await Promise.all(snap.docs.map((doc) => doc.ref.delete()));
      res.json({ linked: false });
    } catch (error) {
      next(error);
    }
  });

  // Discord HTTP Interactions endpoint (Ed25519 verified, no Firebase auth).
  router.post('/interactions', async (req, res, next) => {
    try {
      if (!publicKey) {
        res.status(503).json({ error: 'DISCORD_NOT_CONFIGURED', message: 'Discord bot belum dikonfigurasi di server.' });
        return;
      }

      const signature = req.get('X-Signature-Ed25519');
      const timestamp = req.get('X-Signature-Timestamp');
      const rawBody = req.rawBody || Buffer.from(JSON.stringify(req.body || {}), 'utf8');
      if (!verifyDiscordSignature({ publicKeyHex: publicKey, signatureHex: signature, timestamp, rawBody })) {
        res.status(401).send('Invalid request signature');
        return;
      }

      const interaction = req.body || {};
      // Type 1: PING
      if (interaction.type === 1) {
        res.json({ type: 1 });
        return;
      }

      // Type 2: APPLICATION_COMMAND
      if (interaction.type !== 2) {
        res.status(400).json({ error: 'UNSUPPORTED_INTERACTION' });
        return;
      }

      const command = String(interaction.data?.name || '').toLowerCase();
      const discordUserId = String(interaction.member?.user?.id || interaction.user?.id || '').trim();
      const reply = (content) => res.json({
        type: 4, // CHANNEL_MESSAGE_WITH_SOURCE
        data: { content, flags: EPHEMERAL_FLAG },
      });

      if (!discordUserId) {
        reply('Tidak dapat mengenali akun Discord kamu.');
        return;
      }

      if (command === 'link') {
        const rawCode = interaction.data?.options?.find((opt) => opt.name === 'code')?.value;
        const code = String(rawCode || '').trim().toUpperCase();
        if (!/^[A-Z0-9]{6}$/.test(code)) {
          reply('Format kode tidak valid. Ambil kode 6 karakter dari **Pengaturan Profil → Bot Discord** di dashboard Scheduler.');
          return;
        }
        const codeRef = db.collection('discordLinkCodes').doc(code);
        const codeSnap = await codeRef.get();
        if (!codeSnap.exists) {
          reply('Kode tidak ditemukan atau sudah dipakai. Buat kode baru dari dashboard Scheduler.');
          return;
        }
        const codeData = codeSnap.data();
        if (!codeData?.uid || Number(codeData.expiresAtMs) < now()) {
          await codeRef.delete().catch(() => undefined);
          reply('Kode sudah kedaluwarsa (berlaku 10 menit). Buat kode baru dari dashboard Scheduler.');
          return;
        }

        await db.collection('discordLinks').doc(discordUserId).set({
          uid: codeData.uid,
          linkedAt: new Date(now()).toISOString(),
        });
        await codeRef.delete().catch(() => undefined);
        reply('✅ **Berhasil terhubung!** Sekarang kamu bisa memakai `/today`, `/upcoming`, `/overdue`, dan `/summary` kapan saja.');
        return;
      }

      if (command === 'setchannel') {
        const linkRef = db.collection('discordLinks').doc(discordUserId);
        const linkSnap = await linkRef.get();
        if (!linkSnap.exists || !linkSnap.data()?.uid) {
          reply('Hubungkan akun dulu dengan `/link code:XXXXXX` sebelum mengatur tujuan pengingat harian.');
          return;
        }
        const target = String(interaction.data?.options?.find((opt) => opt.name === 'target')?.value || 'dm');
        if (target === 'here' && interaction.channel_id) {
          await linkRef.set({ ...linkSnap.data(), channelId: String(interaction.channel_id) });
          reply('✅ Pengingat harian akan dikirim ke **channel ini** setiap jam 07:00 WIB.');
          return;
        }
        const nextData = { ...linkSnap.data() };
        delete nextData.channelId;
        await linkRef.set(nextData);
        reply('✅ Pengingat harian akan dikirim ke **DM pribadi** kamu setiap jam 07:00 WIB.');
        return;
      }

      if (!['today', 'upcoming', 'overdue', 'summary'].includes(command)) {
        reply('Perintah tidak dikenali. Gunakan `/today`, `/upcoming`, `/overdue`, `/summary`, `/setchannel`, atau `/link`.');
        return;
      }

      const linkSnap = await db.collection('discordLinks').doc(discordUserId).get();
      if (!linkSnap.exists || !linkSnap.data()?.uid) {
        reply('Akun Discord ini belum terhubung ke Scheduler. Buka **Pengaturan Profil → Bot Discord** di dashboard untuk membuat kode, lalu jalankan `/link code:XXXXXX`.');
        return;
      }

      const { timelineDoc, completedIds } = await loadUserTimelineAndCompleted(linkSnap.data().uid);
      reply(formatDiscordCommandReply(command, timelineDoc, completedIds, now()));
    } catch (error) {
      next(error);
    }
  });

  // Daily digest trigger endpoint (called by GitHub Actions cron with Bearer secret).
  router.post('/daily-digest', async (req, res, next) => {
    try {
      if (!digestSecret) {
        res.status(503).json({ error: 'DIGEST_NOT_CONFIGURED', message: 'DISCORD_DIGEST_SECRET belum diatur.' });
        return;
      }
      if (!timingSafeBearerMatch(req.get('Authorization'), digestSecret)) {
        res.status(401).json({ error: 'UNAUTHORIZED', message: 'Token digest tidak valid.' });
        return;
      }

      const linksSnap = await db.collection('discordLinks').get();
      const nowMs = now();
      const wibNow = new Date(nowMs + WIB_OFFSET_MS);
      const currentHourWib = wibNow.getUTCHours();
      const todayWib = wibNow.toISOString().slice(0, 10);
      const force = Boolean(req.body?.force);

      let sent = 0;
      let skipped = 0;
      let failed = 0;

      for (const linkDoc of linksSnap.docs) {
        const discordUserId = linkDoc.id;
        const linkData = linkDoc.data();
        const uid = linkData?.uid;
        if (!uid || !botToken) continue;

        const reminderEnabled = linkData.reminderEnabled !== false;
        const reminderHourWib = Number.isInteger(linkData.reminderHourWib) && linkData.reminderHourWib >= 0 && linkData.reminderHourWib <= 23
          ? linkData.reminderHourWib
          : 7;

        if (!force) {
          if (!reminderEnabled || reminderHourWib !== currentHourWib || linkData.lastDigestDateWib === todayWib) {
            skipped += 1;
            continue;
          }
        }

        const { timelineDoc, completedIds } = await loadUserTimelineAndCompleted(uid);
        if (!timelineDoc) {
          skipped += 1;
          continue;
        }

        const message = `☀️ **Update Harian Scheduler**\n\n${formatDiscordCommandReply('summary', timelineDoc, completedIds, nowMs)}`;
        let delivered = false;

        if (linkData.channelId) {
          delivered = await sendDiscordChannelMessage(botToken, linkData.channelId, message, fetchImpl).catch(() => false);
        }
        if (!delivered) {
          delivered = await sendDiscordDm(botToken, discordUserId, message, fetchImpl).catch(() => false);
        }

        if (delivered) {
          sent += 1;
          await db.collection('discordLinks').doc(discordUserId).set({
            ...linkData,
            lastDigestDateWib: todayWib,
          }).catch(() => undefined);
        } else {
          failed += 1;
        }
      }

      logger.info?.('discord_daily_digest_completed', { linkedCount: linksSnap.docs.length, currentHourWib, sent, skipped, failed });
      res.json({ status: 'ok', linkedCount: linksSnap.docs.length, currentHourWib, sent, skipped, failed });
    } catch (error) {
      next(error);
    }
  });

  return router;
}
